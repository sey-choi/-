import "./style.css";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  Map as LibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  addProtocol,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import mask from "./korea-mask.json";
import { addresses, reverse, bitmap } from "./api.js";
import { makeZip, selectionGeometry } from "./export.js";

const $ = (id) => document.getElementById(id);
setWorkerUrl(new URL(workerUrl, location.href).href);
const notice = (text) => {
  $("notice").textContent = text;
  $("notice").hidden = !text;
};
let [hasKey, domain] = await invoke("settings");
$("version").textContent = "v" + (await getVersion());
$("domain").value = domain || "http://localhost";
let selection,
  marker,
  searchTimer,
  searchId = 0,
  pickId = 0,
  busy = false,
  choices = [],
  active = -1;
let mapReady = false,
  layerError = "";
const bounds = [
  [124.45, 32.95],
  [132.02, 38.65],
];
const empty = { type: "FeatureCollection", features: [] };
addProtocol("cad", async ({ url }, abort) => {
  const bbox = decodeURIComponent(url.slice("cad://".length).split("?")[0]);
  try {
    const img = await bitmap("wms", {
      service: "WMS",
      request: "GetMap",
      version: "1.3.0",
      layers: "lp_pa_cbnd_bubun",
      styles: "lp_pa_cbnd_bubun",
      crs: "EPSG:3857",
      bbox,
      width: 256,
      height: 256,
      format: "image/png",
      transparent: "true",
    });
    if (abort.signal.aborted) {
      img.close();
      throw new DOMException("Aborted", "AbortError");
    }
    return { data: img };
  } catch (e) {
    if (!abort.signal.aborted) {
      layerError = String(e.message || e);
      updateLegend();
    }
    throw e;
  }
});
const overviewPadding = { left: 25, right: 25, top: 24, bottom: 118 };
const map = new LibreMap({
  container: "map",
  bounds,
  fitBoundsOptions: { padding: overviewPadding },
  maxBounds: [
    [111, 23],
    [146, 48],
  ],
  maxZoom: 19,
  renderWorldCopies: false,
  dragRotate: false,
  maxPitch: 0,
  style: {
    version: 8,
    sources: {
      base: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 19,
        attribution: "© OpenStreetMap contributors",
      },
      cad: {
        type: "raster",
        tiles: ["cad://{bbox-epsg-3857}"],
        tileSize: 256,
        minzoom: 15,
        maxzoom: 19,
        attribution: "국토교통부 · 브이월드",
      },
      mask: {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: mask },
        tolerance: 0,
      },
      selected: { type: "geojson", data: empty },
    },
    layers: [
      { id: "base", type: "raster", source: "base" },
      {
        id: "cad",
        type: "raster",
        source: "cad",
        minzoom: 15,
        layout: { visibility: hasKey ? "visible" : "none" },
      },
      {
        id: "area",
        type: "fill",
        source: "selected",
        paint: { "fill-color": "#303030", "fill-opacity": 0.16 },
      },
      {
        id: "outline",
        type: "line",
        source: "selected",
        paint: { "line-color": "#171717", "line-width": 2 },
      },
      {
        id: "foreign",
        type: "fill",
        source: "mask",
        paint: { "fill-color": "#ebebeb", "fill-antialias": false },
      },
    ],
  },
});
map.touchZoomRotate.disableRotation();
map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
function limitZoom() {
  const wasOverview = map.getZoom() <= map.getMinZoom() + 0.001;
  const overview = map.cameraForBounds(bounds, { padding: overviewPadding });
  map.setMinZoom(overview.zoom);
  if (wasOverview) map.jumpTo({ zoom: overview.zoom, center: overview.center });
}
map.setMinZoom(map.getZoom());
map.addControl(new NavigationControl({ showCompass: false }), "top-right");
function updateLegend() {
  $("layerStatus").textContent = !hasKey
    ? "키 등록 필요"
    : map.getZoom() < 15
      ? "확대 시 표시"
      : layerError
        ? "API 확인 필요"
        : "표시 중";
  $("layerStatus").title = layerError;
}
map.on("style.load", () => {
  mapReady = true;
  updateLegend();
  draw();
});
map.on("resize", limitZoom);
map.on("zoomend", updateLegend);
map.on("moveend", () => {
  const c = map.getCenter();
  const lng = Math.max(bounds[0][0], Math.min(bounds[1][0], c.lng)),
    lat = Math.max(bounds[0][1], Math.min(bounds[1][1], c.lat));
  if (Math.abs(c.lng - lng) + Math.abs(c.lat - lat) > 1e-6)
    map.setCenter([lng, lat]);
});
function radius() {
  return $("radius").valueAsNumber;
}
function draw() {
  if (!mapReady) return;
  const valid = $("radius").validity.valid && Number.isFinite(radius());
  map.getSource("selected").setData(
    selection && valid
      ? {
          type: "Feature",
          properties: {},
          geometry: selectionGeometry(selection.point, radius()),
        }
      : empty,
  );
}
function closeResults() {
  choices = [];
  active = -1;
  $("results").replaceChildren();
  $("results").hidden = true;
  $("query").setAttribute("aria-expanded", "false");
  $("query").removeAttribute("aria-activedescendant");
}
function choose(item) {
  ++searchId;
  ++pickId;
  closeResults();
  notice("");
  selection = item;
  $("query").value = item.label;
  $("clear").hidden = false;
  $("actions").hidden = false;
  if (!marker) {
    const el = document.createElement("div");
    el.className = "marker";
    marker = new Marker({ element: el });
  }
  marker.setLngLat(item.point).addTo(map);
  map.easeTo({
    center: item.point,
    zoom: Math.max(map.getZoom(), 16),
    duration: 450,
  });
  draw();
}
map.on("click", async (e) => {
  if (busy || !mapReady) return;
  if (map.queryRenderedFeatures(e.point, { layers: ["foreign"] }).length)
    return;
  const point = e.lngLat.toArray(),
    label = point.map((v) => v.toFixed(5)).join(", ");
  choose({ point, label });
  const id = pickId;
  try {
    const address = await reverse(point);
    if (id === pickId && address) {
      selection.label = address;
      $("query").value = address;
    }
    if (id === pickId && !address)
      notice("주소가 없는 위치입니다. 파일명에 좌표를 사용합니다.");
  } catch (e) {
    if (id === pickId) notice(e.message || String(e));
  }
});
$("radius").oninput = draw;
function resetPick() {
  ++pickId;
  selection = null;
  marker?.remove();
  $("actions").hidden = true;
  draw();
}
$("query").oninput = () => {
  const query = $("query").value.trim(),
    id = ++searchId;
  clearTimeout(searchTimer);
  closeResults();
  resetPick();
  notice("");
  $("clear").hidden = !query;
  if (query.length < 2) return;
  searchTimer = setTimeout(async () => {
    try {
      const items = await addresses(query);
      if (id !== searchId) return;
      choices = items;
      for (const [i, item] of items.entries()) {
        const button = document.createElement("button");
        button.id = "address-" + i;
        button.setAttribute("role", "option");
        for (const [tag, value] of [
          ["span", item.label],
          ["small", item.detail],
        ])
          if (value) {
            const el = document.createElement(tag);
            el.textContent = value;
            button.append(el);
          }
        button.onclick = () => choose(item);
        $("results").append(button);
      }
      $("results").hidden = !items.length;
      $("query").setAttribute("aria-expanded", String(!!items.length));
      if (!items.length) notice("검색 결과가 없습니다.");
    } catch (e) {
      if (id === searchId) notice(e.message || String(e));
    }
  }, 300);
};
$("query").onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    ++searchId;
    closeResults();
    return;
  }
  if (!choices.length) return;
  if (e.key === "Enter") {
    e.preventDefault();
    choose(choices[Math.max(0, active)]);
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  active =
    (active + (e.key === "ArrowDown" ? 1 : -1) + choices.length) %
    choices.length;
  [...$("results").children].forEach((el, i) => {
    el.classList.toggle("selected", i === active);
    el.setAttribute("aria-selected", String(i === active));
  });
  const el = $("results").children[active];
  el.scrollIntoView({ block: "nearest" });
  $("query").setAttribute("aria-activedescendant", el.id);
};
$("clear").onclick = () => {
  $("query").value = "";
  $("query").oninput();
  $("query").focus();
};
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".dock")) {
    ++searchId;
    closeResults();
  }
});
$("settingsTab").onclick = () => {
  $("key").placeholder = hasKey
    ? "저장된 키 유지 · 변경 시 입력"
    : "발급받은 인증키 입력";
  $("dialog").showModal();
  $("settingsTab").classList.add("active");
  $("mapTab").classList.remove("active");
};
$("close").onclick = () => $("dialog").close();
$("dialog").onclose = () => {
  $("settingsTab").classList.remove("active");
  $("mapTab").classList.add("active");
  $("key").value = "";
};
$("mapTab").onclick = () => $("query").focus();
$("configForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await invoke("configure", {
      key: $("key").value,
      domain: $("domain").value,
    });
    hasKey = true;
    layerError = "";
    $("configStatus").textContent = "";
    $("dialog").close();
    map.setLayoutProperty("cad", "visibility", "visible");
    map.getSource("cad").setTiles(["cad://{bbox-epsg-3857}?v=" + Date.now()]);
    updateLegend();
    notice("API 설정을 저장했습니다.");
  } catch (e) {
    $("configStatus").textContent = String(e);
  }
};
$("download").onclick = async () => {
  if (!selection || busy) return;
  if (!$("radius").reportValidity() || !Number.isFinite(radius())) return;
  const { point, label } = selection,
    r = radius();
  const date = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
  }).format(new Date());
  const name = date + "_" + label.replace(/[<>:"/\\|?*]/g, "_") + ".zip";
  busy = true;
  for (const id of ["download", "query", "radius", "clear", "settingsTab"])
    $(id).disabled = true;
  try {
    if (!(await invoke("choose_destination", { name }))) return;
    notice("필지 경계 수집 중");
    const zip = await makeZip(point, r, notice);
    await invoke("save_zip", zip);
    notice("ZIP 파일을 저장했습니다.");
  } catch (e) {
    notice(e.message || String(e));
  } finally {
    busy = false;
    for (const id of ["download", "query", "radius", "clear", "settingsTab"])
      $(id).disabled = false;
  }
};
if (!hasKey)
  notice("주소 검색과 다운로드를 사용하려면 API 설정에서 키를 입력하세요.");
async function update() {
  try {
    const next = await check({ timeout: 6000 });
    if (next && !busy) {
      await next.downloadAndInstall();
      if (!busy) await relaunch();
    }
  } catch {
    /* An unpublished release or offline startup does not interrupt map use. */
  }
}
update();
