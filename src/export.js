import proj4 from "proj4";
import intersects from "@turf/boolean-intersects";
import writeShape from "@mapbox/shp-write/src/write.js";
import { zipSync, strToU8 } from "fflate";
import { json, bitmap } from "./api.js";
import { prj5179, prj3857 } from "./projection.js";

const korea =
  "+proj=tmerc +lat_0=38 +lon_0=127.5 +k=0.9996 +x_0=1000000 +y_0=2000000 +ellps=GRS80 +units=m +no_defs";
const forward = (point) => proj4("EPSG:4326", korea, point);
const inverse = (point) => proj4(korea, "EPSG:4326", point);
function disk(center, radius) {
  const ring = Array.from({ length: 180 }, (_, i) => {
    const angle = (i * Math.PI) / 90;
    return [
      center[0] + radius * Math.cos(angle),
      center[1] + radius * Math.sin(angle),
    ];
  });
  return { type: "Polygon", coordinates: [[...ring, ring[0]]] };
}
export function selectionGeometry(point, radius) {
  return {
    type: "Polygon",
    coordinates: [disk(forward(point), radius).coordinates[0].map(inverse)],
  };
}
async function eachLimited(items, fn) {
  let cursor = 0,
    failed = false;
  async function worker() {
    while (!failed && cursor < items.length) {
      const i = cursor++;
      try {
        await fn(items[i], i);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 3 }, worker));
  const error = results.find((r) => r.status === "rejected");
  if (error) throw error.reason;
}
async function parcels(center, radius, progress) {
  const [x, y] = center,
    cells = [],
    selected = new Map(),
    circle = disk(center, radius);
  for (let l = x - radius; l < x + radius; l += 200)
    for (let b = y - radius; b < y + radius; b += 200)
      cells.push([
        l,
        b,
        Math.min(l + 200, x + radius),
        Math.min(b + 200, y + radius),
      ]);
  let done = 0;
  async function read(box, depth = 0) {
    const data = await json("wfs", {
      service: "WFS",
      request: "GetFeature",
      version: "2.0.0",
      typeName: "lp_pa_cbnd_bubun",
      outputFormat: "application/json",
      srsName: "EPSG:5179",
      bbox: box.join(","),
      maxFeatures: 1000,
    });
    if (!Array.isArray(data.features))
      throw Error("필지 데이터를 읽을 수 없습니다.");
    if (
      data.features.length >= 1000 ||
      Number(data.totalFeatures) > data.features.length
    ) {
      if (depth >= 5)
        throw Error("필지 수가 너무 많습니다. 반경을 줄여 주세요.");
      const [l, b, r, t] = box,
        m = (l + r) / 2,
        n = (b + t) / 2;
      for (const part of [
        [l, b, m, n],
        [m, b, r, n],
        [l, n, m, t],
        [m, n, r, t],
      ])
        await read(part, depth + 1);
      return;
    }
    for (const f of data.features) {
      if (!["Polygon", "MultiPolygon"].includes(f.geometry?.type)) continue;
      const id =
        f.properties?.pnu || f.id || JSON.stringify(f.geometry.coordinates);
      if (!selected.has(id) && intersects(f.geometry, circle))
        selected.set(id, f);
    }
  }
  await eachLimited(cells, async (box) => {
    await read(box);
    progress("필지 경계 수집 · " + ++done + " / " + cells.length);
  });
  if (!selected.size) throw Error("선택한 반경에 필지가 없습니다.");
  return [...selected.values()];
}
// DBF character fields store bytes. Encode before passing them to the byte-oriented writer.
function dbfString(value) {
  const encoder = new TextEncoder(),
    bytes = new Uint8Array(254);
  const { written } = encoder.encodeInto(String(value ?? ""), bytes);
  return String.fromCharCode(...bytes.subarray(0, written));
}
export function vectorFiles(features) {
  const rows = [],
    shapes = [],
    dxf = [
      "0",
      "SECTION",
      "2",
      "HEADER",
      "9",
      "$ACADVER",
      "1",
      "AC1009",
      "0",
      "ENDSEC",
      "0",
      "SECTION",
      "2",
      "ENTITIES",
    ];
  for (const { properties: p = {}, geometry: g } of features) {
    rows.push({
      PNU: dbfString(p.pnu),
      JIBUN: dbfString(p.jibun),
      ADDR: dbfString(p.addr),
    });
    const rings = [];
    for (const poly of g.type === "Polygon" ? [g.coordinates] : g.coordinates) {
      poly.forEach((ring, index) => {
        // Shapefile outer rings run clockwise and inner rings counterclockwise.
        const area = ring
          .slice(1)
          .reduce((sum, [x, y], i) => sum + ring[i][0] * y - x * ring[i][1], 0);
        rings.push((index === 0) === area > 0 ? [...ring].reverse() : ring);
        dxf.push(
          "0",
          "POLYLINE",
          "8",
          "PARCEL",
          "66",
          "1",
          "10",
          "0",
          "20",
          "0",
          "30",
          "0",
          "70",
          "1",
        );
        for (const [x, y] of ring.slice(0, -1))
          dxf.push(
            "0",
            "VERTEX",
            "8",
            "PARCEL",
            "10",
            String(x),
            "20",
            String(y),
            "30",
            "0",
          );
        dxf.push("0", "SEQEND", "8", "PARCEL");
      });
    }
    shapes.push(rings);
  }
  dxf.push("0", "ENDSEC", "0", "EOF", "");
  const files = {
    "DXF자료/지적도.dxf": strToU8(dxf.join("\r\n")),
    "SHP자료/지적도.prj": strToU8(prj5179),
    "SHP자료/지적도.cpg": strToU8("UTF-8"),
  };
  writeShape(rows, "POLYGON", shapes, (error, result) => {
    if (error) throw error;
    for (const ext of ["shp", "shx", "dbf"])
      files["SHP자료/지적도." + ext] = new Uint8Array(result[ext].buffer);
  });
  return files;
}
async function aerial(point, radius, progress) {
  const ring = selectionGeometry(point, radius).coordinates[0].map((p) =>
    proj4("EPSG:4326", "EPSG:3857", p),
  );
  const xs = ring.map((p) => p[0]),
    ys = ring.map((p) => p[1]);
  const left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.max(...ys),
    bottom = Math.min(...ys);
  const origin = Math.PI * 6378137;
  let zoom = 18,
    res = (2 * origin) / (256 * 2 ** zoom);
  while (Math.max(right - left, top - bottom) / res > 2400) {
    zoom--;
    res *= 2;
  }
  const px = (left + origin) / res,
    py = (origin - top) / res;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((right - left) / res);
  canvas.height = Math.ceil((top - bottom) / res);
  const ctx = canvas.getContext("2d"),
    tiles = [];
  for (
    let y = Math.floor(py / 256);
    y < Math.ceil((py + canvas.height) / 256);
    y++
  )
    for (
      let x = Math.floor(px / 256);
      x < Math.ceil((px + canvas.width) / 256);
      x++
    )
      tiles.push([x, y]);
  let done = 0;
  await eachLimited(tiles, async ([x, y]) => {
    const img = await bitmap("satellite", { x, y, z: zoom });
    ctx.drawImage(
      img,
      x * 256 - Math.floor(px),
      y * 256 - Math.floor(py),
      256,
      256,
    );
    img.close();
    progress("항공사진 수집 · " + ++done + " / " + tiles.length);
  });
  const jpg = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.94),
  );
  if (!jpg) throw Error("항공사진을 JPG로 만들 수 없습니다.");
  const world = [
    res,
    0,
    0,
    -res,
    (Math.floor(px) + 0.5) * res - origin,
    origin - (Math.floor(py) + 0.5) * res,
  ];
  return {
    "JPG자료/항공사진.jpg": new Uint8Array(await jpg.arrayBuffer()),
    "JPG자료/항공사진.jgw": strToU8(world.join("\r\n")),
    "JPG자료/항공사진.prj": strToU8(prj3857),
  };
}
export async function makeZip(point, radius, progress) {
  const features = await parcels(forward(point), radius, progress);
  const files = vectorFiles(features);
  Object.assign(files, await aerial(point, radius, progress));
  progress("ZIP 파일 생성 중");
  return zipSync(files, { level: 2 });
}
