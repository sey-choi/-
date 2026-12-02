import booleanIntersects from "@turf/boolean-intersects";
import provinces from "./korea-provinces.json";

export const provinceCollection = {
  type: "FeatureCollection",
  features: provinces,
};

export function provinceAt(coordinates) {
  const [lng, lat] = coordinates;
  const point = { type: "Point", coordinates };
  return provinces.find((province) => {
    const [west, south, east, north] = province.bbox;
    return (
      lng >= west &&
      lng <= east &&
      lat >= south &&
      lat <= north &&
      booleanIntersects(point, province.geometry)
    );
  });
}
