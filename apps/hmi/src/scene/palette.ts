// 3D palette per theme. Clay model aesthetic (aircenter): one neutral material family,
// colour only for state (alarms), physical meaning (light, water) and selection.
// This file keeps the names; the values are the design tokens (src/styles/tokens.json → tokens.css): the scene-*
// colours for the clay model and the semantic ones for state, modes, light and water, so an alarm is the same colour
// in the 3D view and in the UI. Change a colour in tokens.json, never here.
export interface Palette3D {
  bg: string;
  fog: string;
  ground: string;
  road: string;
  roadLine: string;
  grass: string;
  slab: string;
  slabEdge: string;
  wall: string;
  wallCut: string;
  fixture: string;
  tile: string;
  tileAlt: string;
  brick: string;
  clad: string;
  glass: string;
  canopy: string;
  roof: string;
  tree: string;
  trunk: string;
  solar: string;
  equip: string;
  accent: string;
  hover: string;
  p1: string;
  p2: string;
  p3: string;
  p4: string;
  fault: string;
  cool: string;
  warm: string;
  /** AC modes (cool is the cooling colour): heating is rose, kept apart from the alarm red, orange and yellow */
  heat: string;
  dry: string;
  fanMode: string;
  water: string;
  light: string;
  ink: string;
  /** device models: body, recesses and grilles, and a state part that is off */
  dev: string;
  devDark: string;
  devOff: string;
  /** a lit luminaire's diffuser (warm white, kept apart from the amber fault colour) */
  lamp: string;
  /** the AHU 3D view's materials, markers and light (scene-ahu-*) */
  ahuCasing: string;
  ahuGlass: string;
  ahuFrame: string;
  ahuDuct: string;
  ahuFilter: string;
  ahuBag: string;
  ahuFin: string;
  ahuFin2: string;
  ahuRod: string;
  ahuBlade: string;
  ahuMetal: string;
  ahuZone: string;
  ahuCu: string;
  ahuFloor: string;
  ahuLed: string;
  ahuEdge: string;
  ahuEdge2: string;
  ahuReturn: string;
  ahuNeutral: string;
  ahuMarker: string;
  ahuMarkerOff: string;
  ahuSkyLight: string;
  ahuGroundLight: string;
  ahuCopper: string;
  /** room tints: fire devices disabled, the serving unit offline, the board without supply */
  roomDisabled: string;
  roomOffline: string;
  roomDead: string;
  /** HVAC plant in the floor view (scene-plant-*) */
  plantBody: string;
  plantBand: string;
  plantCoil: string;
  plantDuct: string;
  plantBlade: string;
  /** the floor and exterior views' hemisphere light, and the light theme's night sky */
  skyLight: string;
  groundLight: string;
  nightSky: string;
  /** energy and water pins: neutral, and off (open breaker, no load) */
  pinNeutral: string;
  pinOff: string;
  /** the smoke rising from a detector in fire alarm */
  smoke: string;
  /** device models: what an offline body greys toward */
  devOffline: string;
  /** the hospital name on the facade */
  sign: string;
  /** the cut-away pit around the underground tanks */
  soil: string;
}

export type Theme3D = "dark" | "light";

/** The token behind each palette entry. */
const TOKEN: Record<keyof Palette3D, string> = {
  bg: "scene-sky", fog: "scene-sky", ground: "scene-ground", road: "scene-road", roadLine: "scene-road-line", grass: "scene-grass",
  slab: "scene-slab", slabEdge: "scene-slab-edge", wall: "scene-wall", wallCut: "scene-wall-cut", fixture: "scene-fixture",
  tile: "scene-tile", tileAlt: "scene-tile-alt", brick: "scene-brick", clad: "scene-clad", glass: "scene-glass",
  canopy: "scene-canopy", roof: "scene-roof", tree: "scene-tree", trunk: "scene-trunk", solar: "scene-solar",
  equip: "scene-equip", accent: "accent", hover: "scene-hover",
  p1: "p1", p2: "p2", p3: "p3", p4: "p4", fault: "fault", cool: "cool", warm: "warm", water: "water", light: "light", ink: "ink",
  heat: "heat", dry: "dry", fanMode: "fanmode", dev: "scene-device", devDark: "scene-device-dark", devOff: "scene-device-off",
  lamp: "scene-lamp",
  ahuCasing: "scene-ahu-casing",
  ahuGlass: "scene-ahu-glass",
  ahuFrame: "scene-ahu-frame",
  ahuDuct: "scene-ahu-duct",
  ahuFilter: "scene-ahu-filter",
  ahuBag: "scene-ahu-bag",
  ahuFin: "scene-ahu-fin",
  ahuFin2: "scene-ahu-fin-2",
  ahuRod: "scene-ahu-rod",
  ahuBlade: "scene-ahu-blade",
  ahuMetal: "scene-ahu-metal",
  ahuZone: "scene-ahu-zone",
  ahuCu: "scene-ahu-cu",
  ahuFloor: "scene-ahu-floor",
  ahuLed: "scene-ahu-led",
  ahuEdge: "scene-ahu-edge",
  ahuEdge2: "scene-ahu-edge-2",
  ahuReturn: "scene-ahu-return",
  ahuNeutral: "scene-ahu-neutral",
  ahuMarker: "scene-ahu-marker",
  ahuMarkerOff: "scene-ahu-marker-off",
  ahuSkyLight: "scene-ahu-sky-light",
  ahuGroundLight: "scene-ahu-ground-light",
  ahuCopper: "scene-ahu-copper",
  roomDisabled: "scene-room-disabled",
  roomOffline: "scene-room-offline",
  roomDead: "scene-room-dead",
  plantBody: "scene-plant-body", plantBand: "scene-plant-band", plantCoil: "scene-plant-coil", plantDuct: "scene-plant-duct", plantBlade: "scene-plant-blade",
  skyLight: "scene-sky-light", groundLight: "scene-ground-light", nightSky: "scene-night-sky",
  pinNeutral: "scene-pin-neutral", pinOff: "scene-pin-off", smoke: "scene-smoke",
  devOffline: "scene-device-offline", sign: "scene-sign", soil: "scene-soil",
};

/** Reads one theme's palette from CSS. A hidden element carrying data-theme picks up that theme's values whatever theme
 *  the page shows: tokens.css declares each theme on [data-theme="…"] and re-declares the aliases there. */
function read(theme: Theme3D): Palette3D {
  if (typeof document === "undefined") throw new Error("The 3D palette comes from CSS and is only available in the browser");
  const probe = document.createElement("i");
  probe.dataset.theme = theme;
  probe.hidden = true;
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const pal = {} as Palette3D;
  for (const key of Object.keys(TOKEN) as (keyof Palette3D)[]) {
    const v = cs.getPropertyValue(`--${TOKEN[key]}`).trim();
    if (!v) throw new Error(`3D palette: --${TOKEN[key]} is not defined (run npm run gen:tokens)`);
    pal[key] = v;
  }
  probe.remove();
  return pal;
}

const cache: Partial<Record<Theme3D, Palette3D>> = {};

/** PALETTES.dark and PALETTES.light: read once per theme, then the same object every time (callers compare by identity). */
export const PALETTES: Readonly<Record<Theme3D, Palette3D>> = {
  get dark() {
    return (cache.dark ??= read("dark"));
  },
  get light() {
    return (cache.light ??= read("light"));
  },
};
