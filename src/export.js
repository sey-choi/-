import proj4 from "proj4";
import intersects from "@turf/boolean-intersects";
import dbf from "dbf";
import { polygonFiles } from "./polygon-files.js";
import { zip as compressZip, strToU8 } from "fflate";
import { json, bitmap } from "./api.js";
import { prj5179, prj3857 } from "./projection.js";

const korea =
  "+proj=tmerc +lat_0=38 +lon_0=127.5 +k=0.9996 +x_0=1000000 +y_0=2000000 +ellps=GRS80 +units=m +no_defs";
const projection = proj4("EPSG:4326", korea);
const forward = (point) => projection.forward(point);
const inverse = (point) => projection.inverse(point);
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
async function parcelBox(box, maxFeatures) {
  const data = await json("wfs", {
    service: "WFS",
    request: "GetFeature",
    version: "2.0.0",
    typeName: "lp_pa_cbnd_bubun",
    outputFormat: "application/json",
    srsName: "EPSG:5179",
    bbox: box.join(","),
    maxFeatures,
  });
  if (!Array.isArray(data.features))
    throw Error("필지 데이터를 읽을 수 없습니다.");
  return data;
}
export async function parcelAt(point) {
  const [x, y] = forward(point);
  const { features } = await parcelBox(
    [x - 0.1, y - 0.1, x + 0.1, y + 0.1],
    1000,
  );
  const hit = features.find(
    ({ geometry }) =>
      ["Polygon", "MultiPolygon"].includes(geometry?.type) &&
      intersects(geometry, { type: "Point", coordinates: [x, y] }),
  );
  if (!hit) return null;
  const { type, coordinates } = hit.geometry;
  const polygon = (rings) => rings.map((ring) => ring.map(inverse));
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type,
      coordinates:
        type === "Polygon" ? polygon(coordinates) : coordinates.map(polygon),
    },
  };
}
async function parcels(center, radius, progress) {
  const [x, y] = center,
    cells = [],
    selected = new Map(),
    circle = disk(center, radius);
  // Dense cells are subdivided below when the WFS result reaches its limit.
  const cellSize = 500;
  for (let left = x - radius; left < x + radius; left += cellSize) {
    for (let bottom = y - radius; bottom < y + radius; bottom += cellSize) {
      const right = Math.min(left + cellSize, x + radius);
      const top = Math.min(bottom + cellSize, y + radius);
      const dx = Math.max(left - x, 0, x - right);
      const dy = Math.max(bottom - y, 0, y - top);
      if (dx * dx + dy * dy <= radius * radius)
        cells.push([left, bottom, right, top]);
    }
  }
  let done = 0;
  progress(1, "필지 경계 수집", 0, cells.length, "구역");
  async function read(box, depth = 0) {
    const data = await parcelBox(box, 1000);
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
    progress(1, "필지 경계 수집", ++done, cells.length, "구역");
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
const parcelLayer = {
  name: "지적도",
  cadLayer: "PARCEL",
  fields: { PNU: "pnu", JIBUN: "jibun", ADDR: "addr" },
};
const zoningFields = {
  ZONE_NAME: "uname",
  ZONE_CODE: "ucode",
  MNUM: "mnum",
  AREA: "area",
};
const extraLayers = [
  {
    name: "건물통합정보",
    id: "LT_C_BLDGINFO",
    fields: {
      NAME: "bld_nm",
      PNU: "pnu",
      USE: "usability",
      FLOORS: "grnd_flr",
      HEIGHT: "height",
    },
  },
  ...["도시지역", "관리지역", "농림지역", "자연환경보전지역"].map(
    (name, i) => ({
      name,
      id: "LT_C_UQ11" + (i + 1),
      fields: zoningFields,
    }),
  ),
];
export function vectorFiles(features, layer = parcelLayer) {
  const { name, cadLayer = layer.id, fields } = layer;
  const rows = [],
    shapes = [],
    chunks = [],
    dxf = [];
  for (const { properties: p = {}, geometry: g } of features) {
    rows.push(
      Object.fromEntries(
        Object.entries(fields).map(([field, key]) => [
          field,
          dbfString(p?.[key]),
        ]),
      ),
    );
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
          cadLayer,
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
            cadLayer,
            "10",
            String(x),
            "20",
            String(y),
            "30",
            "0",
          );
        dxf.push("0", "SEQEND", "8", cadLayer);
      });
    }
    chunks.push(dxf.join("\r\n"));
    dxf.length = 0;
    shapes.push(rings);
  }
  const files = {
    ["SHP자료/" + name + ".prj"]: strToU8(prj5179),
    ["SHP자료/" + name + ".cpg"]: strToU8("UTF-8"),
  };
  const columns = Object.keys(fields).map((key) => ({
    name: key,
    type: "C",
    size: rows.reduce((max, row) => Math.max(max, row[key].length), 1),
  }));
  const parts = polygonFiles(shapes);
  parts.dbf = new Uint8Array(dbf.structure(rows, columns).buffer);
  for (const [ext, data] of Object.entries(parts))
    files["SHP자료/" + name + "." + ext] = data;
  return {
    files,
    cad: {
      name: cadLayer,
      entities: strToU8(chunks.join("\r\n") + (chunks.length ? "\r\n" : "")),
    },
  };
}
function mergedDrawing(layers) {
  const header = [
    0,
    "SECTION",
    2,
    "HEADER",
    9,
    "$ACADVER",
    1,
    "AC1009",
    0,
    "ENDSEC",
    0,
    "SECTION",
    2,
    "TABLES",
    0,
    "TABLE",
    2,
    "LAYER",
    70,
    layers.length + 1,
  ];
  for (const name of ["0", ...layers.map((layer) => layer.name)])
    header.push(0, "LAYER", 2, name, 70, 0, 62, 7, 6, "CONTINUOUS");
  header.push(0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  const parts = [
    strToU8(header.join("\r\n") + "\r\n"),
    ...layers.map((layer) => layer.entities),
    strToU8("0\r\nENDSEC\r\n0\r\nEOF\r\n"),
  ];
  const drawing = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    drawing.set(part, offset);
    offset += part.length;
  }
  return drawing;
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
  progress(2, "항공사진 수집", 0, tiles.length, "타일");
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
    progress(2, "항공사진 수집", ++done, tiles.length, "타일");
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
// VWorld's data API accepts WGS84 search boxes. Keep adjacent box overlaps
// from duplicating a feature and retain the full source attributes in GeoJSON.
async function extraFeatures(layer, circle, onBox) {
  const ring = circle.coordinates[0];
  const xs = ring.map((p) => p[0]),
    ys = ring.map((p) => p[1]);
  const west = Math.min(...xs),
    east = Math.max(...xs);
  const south = Math.min(...ys),
    north = Math.max(...ys);
  const boxes = [];
  for (let x = west; x < east; x += 0.01) {
    for (let y = south; y < north; y += 0.01) {
      boxes.push([x, y, Math.min(x + 0.01, east), Math.min(y + 0.01, north)]);
    }
  }
  const selected = new Map();
  let done = 0;
  onBox(0, boxes.length);
  await eachLimited(boxes, async (box) => {
    let pages = 1;
    for (let page = 1; page <= pages; page++) {
      const response = await json("data", {
        service: "data",
        request: "GetFeature",
        version: "2.0",
        data: layer.id,
        format: "json",
        crs: "EPSG:4326",
        size: 1000,
        page,
        geometry: true,
        attribute: true,
        geomFilter: "BOX(" + box.join(",") + ")",
      });
      if (response.status === "NOT_FOUND") break;
      const features = response.result?.featureCollection?.features;
      if (response.status !== "OK" || !Array.isArray(features))
        throw Error("자료 응답 형식 오류");
      pages = Number(response.page?.total ?? 1);
      if (!Number.isSafeInteger(pages) || pages < 0)
        throw Error("페이지 정보 오류");
      for (const feature of features) {
        const g = feature.geometry;
        if (!g) continue;
        if (!["Polygon", "MultiPolygon"].includes(g.type))
          throw Error("예상하지 않은 도형 형식");
        const id = feature.id ?? JSON.stringify([g, feature.properties]);
        if (!selected.has(id) && intersects(g, circle))
          selected.set(id, feature);
      }
    }
    onBox(++done, boxes.length);
  });
  return [...selected.values()];
}
function projectedFeatures(features) {
  return features.map(({ geometry, properties }) => {
    const projectPolygon = (poly) =>
      poly.map((ring) => ring.map((point) => forward(point.slice(0, 2))));
    const coordinates =
      geometry.type === "Polygon"
        ? projectPolygon(geometry.coordinates)
        : geometry.coordinates.map(projectPolygon);
    return { properties, geometry: { type: geometry.type, coordinates } };
  });
}
export async function makeZip(point, radius, progress) {
  const features = await parcels(forward(point), radius, progress);
  const { files, cad } = vectorFiles(features);
  const layers = [cad];
  Object.assign(files, await aerial(point, radius, progress));
  const circle = selectionGeometry(point, radius);
  const report = [],
    failed = [];
  for (const [i, layer] of extraLayers.entries()) {
    try {
      const items = await extraFeatures(layer, circle, (done, total) =>
        progress(
          3,
          layer.name + " 수집 (" + (i + 1) + "/" + extraLayers.length + "종)",
          done,
          total,
          "구역",
        ),
      );
      if (items.length) {
        const vectors = vectorFiles(projectedFeatures(items), layer);
        files["추가자료/" + layer.name + ".geojson"] = strToU8(
          JSON.stringify({ type: "FeatureCollection", features: items }),
        );
        Object.assign(files, vectors.files);
        layers.push(vectors.cad);
      }
      report.push(
        layer.name +
          " (" +
          layer.id +
          ") · " +
          (items.length ? items.length + "건" : "반경 내 자료 없음"),
      );
    } catch (error) {
      failed.push(layer.name);
      report.push(
        layer.name +
          " (" +
          layer.id +
          ") · 수집 실패 · " +
          (error.message || String(error)),
      );
    }
  }
  files["추가자료/수집결과.txt"] = strToU8(report.join("\r\n"));
  files["DXF자료/통합지적도.dxf"] = mergedDrawing(layers);
  progress(4, "ZIP 압축 중");
  const zip = await new Promise((resolve, reject) =>
    compressZip(files, { level: 2 }, (err, data) =>
      err ? reject(err) : resolve(data),
    ),
  );
  return { zip, failed };
}
