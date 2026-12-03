import template from "./drawing-template.dxf?raw";
import polylabel from "polylabel";
import { strToU8 } from "fflate";

// The R2010 template contains the IMAGE/IMAGEDEF reference, layer table and model space (handle 17).
export function createDrawing() {
  let nextHandle = 0x1000;
  const outlines = [],
    labels = [];
  function entity(type, layer) {
    return [
      0,
      type,
      5,
      (nextHandle++).toString(16),
      330,
      "17",
      100,
      "AcDbEntity",
      8,
      layer,
    ];
  }
  return {
    polygons(features, layer, includeAddresses = false) {
      const lines = [],
        text = [];
      // Encode batches to avoid retaining an entire large drawing as JS strings.
      function flush(buffer, parts) {
        if (buffer.length) parts.push(strToU8(buffer.join("\n") + "\n"));
        buffer.length = 0;
      }
      for (const { geometry, properties } of features) {
        const polygons =
          geometry.type === "Polygon"
            ? [geometry.coordinates]
            : geometry.coordinates;
        for (const polygon of polygons) {
          for (const ring of polygon) {
            lines.push(
              ...entity("LWPOLYLINE", layer),
              100,
              "AcDbPolyline",
              90,
              ring.length - 1,
              70,
              1,
            );
            for (let i = 0; i < ring.length - 1; i++)
              lines.push(10, ring[i][0], 20, ring[i][1]);
            if (lines.length > 32000) flush(lines, outlines);
          }
          if (!includeAddresses) continue;
          const name = parcelAddress(properties);
          if (!name) continue;
          let anchor = polylabel(polygon, 0.25);
          for (
            let precision = 0.025;
            anchor.distance <= 0 && precision >= 0.000025;
            precision /= 10
          )
            anchor = polylabel(polygon, precision);
          if (anchor.distance <= 0) continue;
          const [x, y] = anchor;
          const height = Math.min(
            3,
            (anchor.distance * 1.5) / (name.length + 1),
          );
          text.push(
            ...entity("TEXT", "주소(ADDRESS)"),
            100,
            "AcDbText",
            10,
            x,
            20,
            y,
            30,
            0,
            40,
            height,
            1,
            name,
            7,
            "ADDRESS_KR",
            72,
            1,
            11,
            x,
            21,
            y,
            31,
            0,
            100,
            "AcDbText",
            73,
            2,
          );
          if (text.length > 32000) flush(text, labels);
        }
      }
      flush(lines, outlines);
      flush(text, labels);
    },
    finish([x, y], radius, pixels) {
      const values = {
        seed: nextHandle.toString(16),
        x,
        y,
        radius,
        pixels,
        pixelEdge: pixels - 0.5,
        west: x - radius,
        south: y - radius,
        resolution: (2 * radius) / pixels,
        viewHeight: radius * 2.4,
      };
      const [before, after] = template
        .split("{{entities}}")
        .map((section) =>
          strToU8(section.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key])),
        );
      const parts = [before, ...outlines, ...labels, after];
      const bytes = new Uint8Array(
        parts.reduce((size, part) => size + part.length, 0),
      );
      let offset = 0;
      for (const part of parts) {
        bytes.set(part, offset);
        offset += part.length;
      }
      return bytes;
    },
  };
}
function parcelAddress(properties = {}) {
  const clean = (value) =>
    String(value ?? "")
      .replace(/[\r\n\x00-\x1f]/g, " ")
      .trim();
  const address = clean(properties.addr);
  const lot = clean(properties.jibun).replace(/(\d)[가-힣]+$/u, "$1");
  if (!lot || address.endsWith(lot)) return address || lot;
  return [address, lot].filter(Boolean).join(" ");
}
