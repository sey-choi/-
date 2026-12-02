import "./style.css";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  Map as LibreMap,
  LngLat,
  MercatorCoordinate,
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
import { provinceAt, provinceCollection } from "./province.js";
import coast from "./korea-coast.json";
import mask from "./korea-mask.json";
import { addresses, reverse, bitmap } from "./api.js";
import { makeZip, parcelAt, selectionGeometry } from "./export.js";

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
  if (!text) $("savedActions").hidden = true;
  $("notice").textContent = text;
  $("notice").hidden = !text;
};
function showDownloadProgress(stage, title, done, total, unit) {
  $("exportProgress").hidden = false;
  $("progressTitle").textContent = stage + "/4 · " + title;
  const bar = $("progressBar");
  if (total) {
    bar.max = total;
    bar.value = done;
    $("progressCount").textContent =
      done +
      "/" +
      total +
      " " +
      unit +
      " · " +
      Math.round((100 * done) / total) +
      "%";
  } else {
    bar.removeAttribute("value");
    $("progressCount").textContent = "";
  }
}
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
let highlightedParcel = null;
let parcelError = "";
let mapReady = false,
  layerError = "";
const bounds = [
  [124.45, 32.95],
  [132.02, 38.65],
];
const empty = { type: "FeatureCollection", features: [] };
const cadastralTiles = "cad://{z}/{bbox-epsg-3857}";
addProtocol("cad", async ({ url }, abort) => {
  const [zoom, encodedBox] = url
    .slice("cad://".length)
    .split("?")[0]
    .split("/");
  const bbox = decodeURIComponent(encodedBox);
  // VWorld cadastral styles are visible only within their supported map scales.
  const pixels = Number(zoom) === 16 ? 512 : 256;
  try {
    const img = await bitmap("wms", {
      service: "WMS",
      request: "GetMap",
      version: "1.3.0",
      layers: "lp_pa_cbnd_bonbun,lp_pa_cbnd_bubun",
      styles: "lp_pa_cbnd_bonbun_line,lp_pa_cbnd_bubun_line",
      exceptions: "XML",
      crs: "EPSG:3857",
      bbox,
      width: pixels,
      height: pixels,
      format: "image/png",
      transparent: "true",
    });
    if (abort.signal.aborted) {
      img.close();
      throw new DOMException("Aborted", "AbortError");
    }
    if (layerError) {
      layerError = "";
      updateLegend();
    }
    const surface = new OffscreenCanvas(img.width, img.height);
    const context = surface.getContext("2d");
    context.drawImage(img, 0, 0);
    img.close();
    context.globalCompositeOperation = "source-in";
    context.fillStyle = "#000000";
    context.fillRect(0, 0, surface.width, surface.height);
    return { data: surface.transferToImageBitmap() };
  } catch (e) {
    if (!abort.signal.aborted) {
      layerError = String(e.message || e);
      updateLegend();
    }
    throw e;
  }
});
// Draw only geographic shapes. Names, transit stops and POIs live in separate
// vector layers and are intentionally absent from the basemap style.
const baseLayers = [
  {
    id: "neighborhoods",
    type: "fill",
    "source-layer": "landuse",
    minzoom: 8,
    filter: [
      "in",
      "class",
      "residential",
      "commercial",
      "retail",
      "industrial",
    ],
    paint: {
      "fill-color": [
        "match",
        ["get", "class"],
        "residential",
        "#ffe5cf",
        "commercial",
        "#ffe0df",
        "retail",
        "#ffe0df",
        "#f2e6f9",
      ],
    },
  },
  {
    id: "greenery",
    type: "fill",
    "source-layer": "landcover",
    minzoom: 7,
    filter: ["in", "class", "wood", "grass", "farmland"],
    paint: {
      "fill-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0, 9, 1],
      "fill-color": [
        "match",
        ["get", "class"],
        "farmland",
        "#faefbd",
        "grass",
        "#dbf2c5",
        "#bde8ce",
      ],
    },
  },
  {
    id: "parks",
    type: "fill",
    "source-layer": "park",
    minzoom: 10,
    paint: { "fill-color": "#c2efce" },
  },
  {
    id: "water",
    type: "fill",
    "source-layer": "water",
    minzoom: 8,
    paint: { "fill-color": "#bde1f5" },
  },
  {
    id: "rivers",
    type: "line",
    "source-layer": "waterway",
    minzoom: 10,
    paint: {
      "line-color": "#a7d6f0",
      "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 17, 3],
    },
  },
  {
    id: "buildings",
    type: "fill",
    "source-layer": "building",
    minzoom: 14,
    paint: { "fill-color": "#e3d5f4", "fill-outline-color": "#cdb8e2" },
  },
  {
    id: "roads",
    type: "line",
    "source-layer": "transportation",
    minzoom: 10,
    filter: [
      "in",
      "class",
      "motorway",
      "trunk",
      "primary",
      "secondary",
      "tertiary",
      "minor",
      "service",
    ],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#fffdf5",
      "line-width": [
        "interpolate",
        ["exponential", 1.6],
        ["zoom"],
        10,
        0.7,
        15,
        2.5,
        19,
        14,
      ],
    },
  },
].map((layer) => ({ ...layer, source: "base" }));
const seaColor = [
  "interpolate",
  ["linear"],
  ["zoom"],
  6,
  "#dbeff3",
  10,
  "#bde1f5",
];
const overviewFade = ["interpolate", ["linear"], ["zoom"], 7, 1, 9, 0];
const provinceLayers = [
  {
    id: "province-colors",
    type: "fill",
    paint: {
      "fill-color": [
        "match",
        ["get", "name"],
        ["경기도", "전남광주통합특별시"],
        "#bfe2d4",
        ["강원특별자치도", "전북특별자치도"],
        "#dae7bd",
        ["충청남도", "경상북도"],
        "#f5dcbb",
        ["충청북도", "부산광역시"],
        "#ddd5eb",
        ["경상남도", "서울특별시"],
        "#efc7bd",
        ["대구광역시", "세종특별자치시", "제주특별자치도"],
        "#b9dbd6",
        ["인천광역시", "울산광역시", "대전광역시"],
        "#e6d4bb",
        "#d5e5d0",
      ],
      "fill-opacity": overviewFade,
    },
  },
  {
    id: "province-borders",
    type: "line",
    layout: { "line-join": "round" },
    paint: {
      "line-color": "#fffdf6",
      "line-opacity": overviewFade,
      "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.7, 8, 1.45],
    },
  },
].map((layer) => ({ ...layer, source: "provinces", maxzoom: 9 }));
const overviewPadding = { left: 25, right: 25, top: 76, bottom: 32 };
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
  doubleClickZoom: false,
  maxPitch: 0,
  style: {
    version: 8,
    sources: {
      base: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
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
        tiles: [cadastralTiles],
        tileSize: 256,
        minzoom: 16,
        maxzoom: 18,
        attribution: "국토교통부 · 브이월드",
      },
      provinces: { type: "geojson", data: provinceCollection, maxzoom: 8 },
      land: {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: coast },
      },
      mask: {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: mask },
        tolerance: 0,
      },
      parcel: { type: "geojson", data: empty, tolerance: 0 },
      selected: { type: "geojson", data: empty },
    },
    layers: [
      {
        id: "sea",
        type: "background",
        paint: { "background-color": seaColor },
      },
      {
        id: "overview-shore",
        type: "line",
        source: "land",
        maxzoom: 8,
        layout: { "line-join": "round" },
        paint: {
          "line-color": "#9fc8c9",
          "line-width": 3,
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.7, 8, 0],
        },
      },
      {
        id: "land",
        type: "fill",
        source: "land",
        paint: {
          "fill-color": [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            "#dcf4d2",
            10,
            "#fff1da",
          ],
          "fill-outline-color": "#8bbdac",
        },
      },
      ...provinceLayers,
      ...baseLayers,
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
        paint: { "raster-fade-duration": 0 },
        minzoom: 15,
        layout: { visibility: hasKey ? "visible" : "none" },
      },
      {
        id: "outline",
        type: "line",
        source: "selected",
        paint: { "line-color": "#405e6c", "line-width": 2 },
      },
      {
        id: "picked-parcel-casing",
        type: "line",
        source: "parcel",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-width": 6 },
      },
      {
        id: "picked-parcel",
        type: "line",
        source: "parcel",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#000000", "line-width": 3.5 },
      },
      {
        id: "foreign",
        type: "fill",
        source: "mask",
        paint: { "fill-color": seaColor, "fill-antialias": false },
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
      : layerError || parcelError
        ? layerError || parcelError
        : "경계선 표시";
  $("layerStatus").title = layerError || parcelError;
}
$("imageryToggle").onclick = () => {
  const active = $("imageryToggle").getAttribute("aria-pressed") !== "true";
  map.setLayoutProperty("imagery", "visibility", active ? "visible" : "none");
  for (const { id } of [
    ...baseLayers,
    ...provinceLayers,
    { id: "overview-shore" },
  ])
    map.setLayoutProperty(id, "visibility", active ? "none" : "visible");
  map.setPaintProperty("cad", "raster-brightness-min", active ? 1 : 0);
  map.setPaintProperty(
    "picked-parcel",
    "line-color",
    active ? "#ffffff" : "#000000",
  );
  map.setPaintProperty(
    "picked-parcel-casing",
    "line-color",
    active ? "#000000" : "#ffffff",
  );
  map.setPaintProperty("outline", "line-color", active ? "#ffffff" : "#405e6c");
  $("imageryToggle").setAttribute("aria-pressed", String(active));
};
let startupCameraAvailable = true;
const keepUserView = () => {
  startupCameraAvailable = false;
};
for (const event of ["pointerdown", "wheel", "keydown"])
  $("map").addEventListener(event, keepUserView, {
    capture: true,
    passive: true,
  });
$("query").addEventListener("input", keepUserView);
map.once("load", () => {
  if (!startupCameraAvailable) return;
  navigator.geolocation?.getCurrentPosition(
    ({ coords }) => {
      if (!startupCameraAvailable) return;
      const point = [coords.longitude, coords.latitude];
      const province = provinceAt(point);
      if (province) {
        const [west, south, east, north] = province.bbox;
        map.fitBounds(
          [
            [west, south],
            [east, north],
          ],
          {
            padding: overviewPadding,
            duration: 1000,
            maxZoom: 12,
          },
        );
      }
    },
    () => {},
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
});
map.on("style.load", () => {
  $("imageryToggle").disabled = false;
  mapReady = true;
  updateLegend();
  draw();
  drawParcel();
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
function drawParcel() {
  if (mapReady) map.getSource("parcel").setData(highlightedParcel ?? empty);
}
function clearParcel() {
  highlightedParcel = null;
  parcelError = "";
  drawParcel();
  updateLegend();
}
async function highlightParcel(point, id) {
  clearParcel();
  if (!hasKey) return;
  try {
    const parcel = await parcelAt(point);
    if (id !== pickId) return;
    highlightedParcel = parcel;
    drawParcel();
  } catch (e) {
    if (id !== pickId) return;
    parcelError = "선택 필지 조회 실패";
    updateLegend();
  }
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
  keepUserView();
  ++searchId;
  ++pickId;
  closeResults();
  notice("");
  selection = item;
  highlightParcel(item.point, pickId);
  $("query").value = item.label;
  $("clear").hidden = false;
  $("actions").hidden = false;
  if (!marker) {
    const el = document.createElement("div");
    el.className = "marker";
    marker = new Marker({ element: el });
  }
  marker.setLngLat(item.point).addTo(map);
  draw();
  followingSelection = true;
  fitRadius(true);
}
const dock = document.querySelector(".dock");
let followingSelection = false;
let radiusFitId = 0;
let activeFit = null;
function visibleRadiusPixels() {
  const rect = $("map").getBoundingClientRect();
  const availableAbove =
    rect.top + rect.height / 2 - dock.getBoundingClientRect().bottom;
  return Math.max(
    8,
    Math.min(rect.width / 2 - 22, rect.height / 2 - 56, availableAbove - 12),
  );
}
function fitRadius(followSelection = false) {
  if (!selection || !$("radius").validity.valid) return;
  const item = selection;
  const center = MercatorCoordinate.fromLngLat(item.point);
  const ring = selectionGeometry(item.point, radius()).coordinates[0];
  let span = 0;
  for (const coordinate of ring) {
    const edge = MercatorCoordinate.fromLngLat(coordinate);
    span = Math.max(
      span,
      Math.abs(edge.x - center.x),
      Math.abs(edge.y - center.y),
    );
  }
  const zoom = Math.max(
    map.getMinZoom(),
    Math.min(map.getMaxZoom(), Math.log2(visibleRadiusPixels() / (512 * span))),
  );
  // A dock resize often follows selection in the very next frame.
  if (
    !followSelection &&
    activeFit?.item === item &&
    Math.abs(activeFit.zoom - zoom) < 0.001
  )
    return;
  const follow =
    followSelection || (activeFit?.follow && activeFit.item === item);
  const id = ++radiusFitId;
  activeFit = { item, zoom, follow };
  const distance = map.getCenter().distanceTo(LngLat.convert(item.point));
  const reducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const duration = reducedMotion
    ? follow
      ? 800
      : 380
    : Math.min(
        2400,
        (follow ? 1300 : 420) +
          110 * Math.abs(zoom - map.getZoom()) +
          120 * Math.log1p(distance / 1000),
      );
  const camera = {
    center: item.point,
    padding: { left: 0, right: 0, top: 0, bottom: 0 },
    zoom,
    duration,
    essential: true,
    easing: (t) => t * t * (3 - 2 * t),
  };
  const eventData = { radiusFit: id };
  if (follow && !reducedMotion) map.flyTo({ ...camera, curve: 1.6 }, eventData);
  else map.easeTo(camera, eventData);
}
const refitSelection = () => {
  if (followingSelection) fitRadius();
};
new ResizeObserver(refitSelection).observe(dock);
map.on("resize", refitSelection);
map.on("moveend", (event) => {
  if (event.radiusFit === radiusFitId) activeFit = null;
});
function exploreMap() {
  followingSelection = false;
  if (activeFit) {
    ++radiusFitId;
    activeFit = null;
    map.stop();
  }
}
for (const event of ["pointerdown", "wheel", "keydown"])
  $("map").addEventListener(event, exploreMap, {
    capture: true,
    passive: true,
  });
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
$("radius").oninput = () => {
  followingSelection = true;
  draw();
  fitRadius();
};
function resetPick() {
  ++pickId;
  selection = null;
  ++radiusFitId;
  activeFit = null;
  map.stop();
  followingSelection = false;
  clearParcel();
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
            if (tag === "span") {
              const kind = document.createElement("b");
              kind.className = "address-kind";
              kind.textContent = item.type === "road" ? "도로명" : "지번";
              el.append(kind, value);
            } else el.textContent = value;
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
  $("key").placeholder = hasKey ? "••••••••  저장된 키" : "발급받은 키 입력";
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
    map.getSource("cad").setTiles([cadastralTiles + "?v=" + Date.now()]);
    updateLegend();
    notice("API 설정을 저장했습니다.");
  } catch (e) {
    $("configStatus").textContent = String(e);
  }
};
for (const [id, folder] of [
  ["openZip", false],
  ["openFolder", true],
]) {
  $(id).onclick = async () => {
    try {
      await invoke("open_saved", { folder });
    } catch (e) {
      notice(e.message || String(e));
    }
  };
}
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
    notice("");
    showDownloadProgress(1, "필지 경계 수집");
    const { zip, failed } = await makeZip(point, r, showDownloadProgress);
    showDownloadProgress(4, "파일 저장 중");
    await invoke("save_zip", zip);
    $("savedActions").hidden = false;
    notice(
      failed.length
        ? "ZIP 저장 완료 · 추가 자료 수집 실패: " + failed.join(", ")
        : "ZIP 파일을 저장했습니다.",
    );
  } catch (e) {
    notice(e.message || String(e));
  } finally {
    $("exportProgress").hidden = true;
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
