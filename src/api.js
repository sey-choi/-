import { invoke } from "@tauri-apps/api/core";

export async function request(service, params) {
  const args = {
    service,
    params: Object.fromEntries(
      Object.entries(params).map(([k, v]) => [k, String(v)]),
    ),
  };
  try {
    return await invoke("vworld", args);
  } catch (error) {
    // Bulk export spans many independent GETs; retry a transient connection failure once.
    if (
      !["wfs", "satellite", "data"].includes(service) ||
      !/연결할 수 없|응답 수신 실패|HTTP (429|5\d\d)|network failed/i.test(
        String(error),
      )
    )
      throw error;
    await new Promise((resolve) => setTimeout(resolve, 800));
    return invoke("vworld", args);
  }
}

function serviceError(data) {
  const text = new TextDecoder().decode(data).slice(0, 16000);
  if (/EXPIRE_KEY/i.test(text))
    return Error(
      "브이월드 인증키가 만료되었습니다. API 설정에서 새 키를 입력해 주세요.",
    );
  if (/INVALID_KEY|INCORRECT_KEY|인증키|SERVICE_DENIED/i.test(text))
    return Error(
      "브이월드 인증키와 해당 키의 서비스 사용 권한을 확인해 주세요.",
    );
  return Error(
    "브이월드가 자료를 반환하지 않았습니다. 키의 서비스 권한과 네트워크 연결을 확인해 주세요.",
  );
}
export async function json(service, params) {
  const bytes = await request(service, params);
  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw serviceError(bytes);
  }
  if (data.response?.status === "ERROR" || data.exceptions)
    throw serviceError(bytes);
  return data.response ?? data;
}
export async function bitmap(service, params) {
  const bytes = await request(service, params);
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2));
  if (head[0] !== 137 && head[0] !== 255) throw serviceError(bytes);
  return createImageBitmap(new Blob([bytes]));
}
export async function addresses(query) {
  const categories = ["road", "parcel"];
  const batches = await Promise.allSettled(
    categories.map((category) =>
      json("search", {
        request: "search",
        service: "search",
        version: "2.0",
        format: "json",
        type: "address",
        category,
        size: 20,
        query,
      }),
    ),
  );
  const compact = (text) => text.replace(/\s+/g, "").toLowerCase();
  const needle = compact(query);
  const candidates = [];
  for (const [index, batch] of batches.entries()) {
    if (batch.status !== "fulfilled") continue;
    for (const [rank, item] of (batch.value.result?.items ?? []).entries()) {
      if (!item.point?.x || !item.point?.y) continue;
      const point = [Number(item.point.x), Number(item.point.y)];
      if (!point.every(Number.isFinite)) continue;
      const address = item.address ?? {};
      const primary = categories[index];
      const alternate = primary === "road" ? "parcel" : "road";
      const type = address[primary]
        ? primary
        : address[alternate]
          ? alternate
          : primary;
      const label = address[type] || item.title;
      if (!label) continue;
      const detail = address[type === "road" ? "parcel" : "road"] || "";
      candidates.push({
        point,
        label,
        detail,
        type,
        rank,
        matches: compact(label).includes(needle),
      });
    }
  }
  candidates.sort(
    (a, b) => Number(b.matches) - Number(a.matches) || a.rank - b.rank,
  );
  const found = new Map();
  for (const item of candidates) {
    const id = JSON.stringify([
      item.point,
      ...[item.label, item.detail].sort(),
    ]);
    if (!found.has(id)) found.set(id, item);
  }
  if (!found.size) {
    const failed = batches.find((batch) => batch.status === "rejected");
    if (failed) throw failed.reason;
  }
  return [...found.values()];
}
export async function reverse(point) {
  const res = await json("address", {
    service: "address",
    request: "getAddress",
    version: "2.0",
    format: "json",
    crs: "EPSG:4326",
    point: point.join(","),
    type: "BOTH",
  });
  return (
    res.result?.find((i) => i.type === "parcel")?.text ||
    res.result?.[0]?.text ||
    ""
  );
}
