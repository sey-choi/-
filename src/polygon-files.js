// SHP polygon records and the SHX index share one bounding box and store
// lengths in 16-bit words. Allocate once, even for a city-scale selection.
export function polygonFiles(shapes) {
  const records = shapes.map((rings) => {
    const points = rings.reduce((count, ring) => count + ring.length, 0);
    return { rings, points, bytes: 44 + rings.length * 4 + points * 16 };
  });
  const shp = new DataView(
    new ArrayBuffer(records.reduce((n, r) => n + 8 + r.bytes, 100)),
  );
  const shx = new DataView(new ArrayBuffer(100 + records.length * 8));
  const extent = [Infinity, Infinity, -Infinity, -Infinity];
  let offset = 100;
  for (const [i, { rings, points, bytes }] of records.entries()) {
    shx.setInt32(100 + i * 8, offset / 2);
    shx.setInt32(104 + i * 8, bytes / 2);
    shp.setInt32(offset, i + 1);
    shp.setInt32(offset + 4, bytes / 2);
    const start = offset + 8;
    shp.setInt32(start, 5, true);
    shp.setInt32(start + 36, rings.length, true);
    shp.setInt32(start + 40, points, true);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    let point = 0;
    let cursor = start + 44 + 4 * rings.length;
    for (const [part, ring] of rings.entries()) {
      shp.setInt32(start + 44 + 4 * part, point, true);
      for (const [x, y] of ring) {
        shp.setFloat64(cursor, x, true);
        shp.setFloat64(cursor + 8, y, true);
        cursor += 16;
        point++;
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
    }
    box.forEach((v, j) => {
      shp.setFloat64(start + 4 + j * 8, v, true);
      extent[j] = j < 2 ? Math.min(extent[j], v) : Math.max(extent[j], v);
    });
    offset = cursor;
  }
  for (const view of [shp, shx]) {
    view.setInt32(0, 9994);
    view.setInt32(24, view.byteLength / 2);
    view.setInt32(28, 1000, true);
    view.setInt32(32, 5, true);
    extent.forEach((v, j) => view.setFloat64(36 + j * 8, v, true));
  }
  return { shp: new Uint8Array(shp.buffer), shx: new Uint8Array(shx.buffer) };
}
