import { provinceCollection } from "./province.js";
import coast from "./korea-coast.json";
import mask from "./korea-mask.json";
export const empty = { type: "FeatureCollection", features: [] };
export const cadastralTiles = "cad://{z}/{bbox-epsg-3857}";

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
export function mapStyle(hasKey) {
  return {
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
        paint: { "line-color": "#000000", "line-width": 5.5 },
      },
      {
        id: "picked-parcel",
        type: "line",
        source: "parcel",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-width": 3.5 },
      },
      {
        id: "foreign",
        type: "fill",
        source: "mask",
        paint: { "fill-color": seaColor, "fill-antialias": false },
      },
    ],
  };
}

export function setImageryMode(map, active) {
  map.setLayoutProperty("imagery", "visibility", active ? "visible" : "none");
  for (const { id } of [
    ...baseLayers,
    ...provinceLayers,
    { id: "overview-shore" },
  ])
    map.setLayoutProperty(id, "visibility", active ? "none" : "visible");
  map.setPaintProperty("cad", "raster-brightness-min", active ? 1 : 0);
  map.setPaintProperty("outline", "line-color", active ? "#ffffff" : "#405e6c");
}
