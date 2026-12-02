import "./style.css";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  Map as LibreMap,
  LngLat,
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
import coast from "./korea-coast.json";
import mask from "./korea-mask.json";
import { addresses, reverse, bitmap } from "./api.js";
import { makeZip, selectionGeometry } from "./export.js";

import { getCurrentWindow } from "@tauri-apps/api/window";

const $ = (id) => document.getElementById(id);
const appWindow = getCurrentWindow();
$("winMin").onclick = () => appWindow.minimize();
$("winMax").onclick = () => appWindow.toggleMaximize();
$("winClose").onclick = () => appWindow.close();
async function syncWindowState() {
  const maximized = await appWindow.isMaximized();
  const label = maximized ? "이전 크기로 복원" : "최대화";
  $("winMax").title = label;
  $("winMax").setAttribute("aria-label", label);
  $("maxIcon").setAttribute(
    "d",
    maximized ? "M5 5V2h9v9h-3 M2 5h9v9H2z" : "M3 3h10v10H3z",
  );
}
window.addEventListener("resize", syncWindowState);
syncWindowState();
setWorkerUrl(new URL(workerUrl, location.href).href);
const notice = (text) => {
  $("notice").textContent = text;
  $("notice").hidden = !text;
};
let hasKey = await invoke("settings");
$("version").textContent = "v" + (await getVersion());
$("repository").onclick = async (event) => {
  event.preventDefault();
  try {
    await invoke("open_repository");
  } catch {
    $("configStatus").textContent =
      "기본 브라우저에서 GitHub 링크를 열 수 없습니다.";
  }
};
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
      imagery: {
        type: "raster",
        tiles: [
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        ],
        tileSize: 256,
        maxzoom: 19,
        attribution:
          "Imagery © Esri, Vantor, Earthstar Geographics, and the GIS User Community",
      },
      cad: {
        type: "raster",
        tiles: ["cad://{bbox-epsg-3857}"],
        tileSize: 256,
        minzoom: 15,
        maxzoom: 19,
        attribution: "국토교통부 · 브이월드",
      },
      land: {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: coast },
      },
      mask: {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: mask },
        tolerance: 0,
      },
      selected: { type: "geojson", data: empty },
    },
    layers: [
      {
        id: "sea",
        type: "background",
        paint: { "background-color": "#cadde3" },
      },
      {
        id: "land",
        type: "fill",
        source: "land",
        paint: { "fill-color": "#ecf0e9", "fill-outline-color": "#99afa9" },
      },
      {
        id: "base",
        type: "raster",
        source: "base",
        minzoom: 8,
        paint: {
          "raster-saturation": -0.72,
          "raster-contrast": -0.1,
          "raster-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0, 9, 1],
        },
      },
      {
        id: "imagery",
        source: "imagery",
        type: "raster",
        layout: { visibility: "none" },
      },
      {
        id: "cad",
        type: "raster",
        source: "cad",
        paint: { "raster-saturation": -1 },
        minzoom: 15,
        layout: { visibility: hasKey ? "visible" : "none" },
      },
      {
        id: "area",
        type: "fill",
        source: "selected",
        paint: { "fill-color": "#597d8c", "fill-opacity": 0.18 },
      },
      {
        id: "outline",
        type: "line",
        source: "selected",
        paint: { "line-color": "#405e6c", "line-width": 2 },
      },
      {
        id: "foreign",
        type: "fill",
        source: "mask",
        paint: { "fill-color": "#cadde3", "fill-antialias": false },
      },
    ],
  },
});
// Use local labels at the national scale. Detailed raster labels take over at zoom 9.
for (const [name, lng, lat, water] of [
  ["서울", 126.978, 37.5665],
  ["강릉", 128.876, 37.751],
  ["대전", 127.385, 36.351],
  ["대구", 128.601, 35.871],
  ["광주", 126.852, 35.16],
  ["부산", 129.076, 35.18],
  ["제주", 126.531, 33.499],
  ["서해", 125.45, 36.0, true],
  ["남해", 128.08, 34.1, true],
  ["동해", 130.46, 37, true],
]) {
  const element = document.createElement("span");
  element.className = water ? "map-label sea-label" : "map-label city-label";
  element.textContent = name;
  new Marker({ element, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
}
function fadeOverviewLabels() {
  map
    .getContainer()
    .style.setProperty(
      "--overview-labels",
      Math.max(0, Math.min(1, 9 - map.getZoom())),
    );
}
map.on("zoom", fadeOverviewLabels);
fadeOverviewLabels();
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
$("imageryToggle").onclick = () => {
  const active = $("imageryToggle").getAttribute("aria-pressed") !== "true";
  map.setLayoutProperty("imagery", "visibility", active ? "visible" : "none");
  map.setLayoutProperty("base", "visibility", active ? "none" : "visible");
  map.setPaintProperty("outline", "line-color", active ? "#ffffff" : "#405e6c");
  $("map").classList.toggle("imagery-view", active);
  $("imageryToggle").setAttribute("aria-pressed", String(active));
};
map.on("style.load", () => {
  $("imageryToggle").disabled = false;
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
  const zoom = Math.max(map.getZoom(), 16);
  const distance = map.getCenter().distanceTo(LngLat.convert(item.point));
  const reducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const duration = reducedMotion
    ? 600
    : Math.min(
        1800,
        850 +
          90 * Math.abs(zoom - map.getZoom()) +
          90 * Math.log1p(distance / 1000),
      );
  map.stop();
  map.easeTo({
    center: item.point,
    zoom,
    duration,
    essential: true,
    easing: (t) => t * t * (3 - 2 * t),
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
    ? "••••••••  저장된 인증키"
    : "발급받은 인증키 입력";
  $("dialog").show();
  document.querySelector("main").inert = true;
  $("key").focus();
  $("settingsTab").classList.add("active");
};
$("close").onclick = () => $("dialog").close();
$("dialog").onclose = () => {
  $("settingsTab").classList.remove("active");
  document.querySelector("main").inert = false;
  $("settingsTab").focus();
  $("key").value = "";
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("dialog").open) $("dialog").close();
});
$("configForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await invoke("configure", {
      key: $("key").value,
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
    const { zip, failed } = await makeZip(point, r, notice);
    await invoke("save_zip", zip);
    notice(
      failed.length
        ? "ZIP 저장 완료 · 추가 자료 수집 실패: " + failed.join(", ")
        : "ZIP 파일을 저장했습니다.",
    );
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
