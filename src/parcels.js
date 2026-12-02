import intersects from "@turf/boolean-intersects";
import { json } from "./api.js";
import { forward, inverse } from "./projection.js";

export function disk(center, radius) {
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
export async function parcelBox(box, maxFeatures) {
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
