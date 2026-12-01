import type { BuildingDef, FloorDef, Pt, RoomDef } from "./types";

export const FT = 0.3048; // metres per foot
/** Building centre in plan feet — world origin is placed here. */
export const CENTER_FT: Pt = [100, 46];

/** plan feet -> world metres (x east, z south (three.js), y up) */
export const toWorld = (x: number, y: number, zFt = 0): [number, number, number] => [
  (x - CENTER_FT[0]) * FT,
  zFt * FT,
  -(y - CENTER_FT[1]) * FT,
];

export const roomPoly = (r: RoomDef): Pt[] =>
  r.poly ?? (r.rect ? [[r.rect[0], r.rect[1]], [r.rect[2], r.rect[1]], [r.rect[2], r.rect[3]], [r.rect[0], r.rect[3]]] : []);

export function polyArea(p: Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}
export function polyCentroid(p: Pt[]): Pt {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length];
    const f = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
    a += f;
  }
  if (Math.abs(a) < 1e-9) return p[0] ?? [0, 0];
  return [cx / (3 * a), cy / (3 * a)];
}
export function polyBBox(p: Pt[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
export function pointInPoly(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export const roomArea = (r: RoomDef) => polyArea(roomPoly(r));
export const roomCenter = (r: RoomDef) => polyCentroid(roomPoly(r));

/** Feet-and-inches formatting, e.g. 27.5 -> 27'-6" */
export function ftIn(v: number): string {
  const ft = Math.floor(v + 1e-6);
  const inch = Math.round((v - ft) * 12);
  return inch === 12 ? `${ft + 1}'-0"` : `${ft}'-${inch}"`;
}

export function findRoom(b: BuildingDef, roomId: string): { floor: FloorDef | null; room: RoomDef } | null {
  for (const f of b.floors) {
    const r = f.rooms.find((x) => x.id === roomId);
    if (r) return { floor: f, room: r };
  }
  for (const sb of b.siteFeatures.buildings) {
    const r = sb.rooms?.find((x) => x.id === roomId);
    if (r) return { floor: null, room: r };
  }
  return null;
}

export const ZONES: { id: string; name: string; floor: "GF" | "FF" | "RF" | "SITE" }[] = [
  { id: "GF-W", name: "GF West — Lobby, OPD & Lab", floor: "GF" },
  { id: "GF-C", name: "GF Centre — Imaging & Pharmacy", floor: "GF" },
  { id: "GF-E", name: "GF East — Emergency", floor: "GF" },
  { id: "FF-W", name: "FF West — Dialysis Support", floor: "FF" },
  { id: "FF-C", name: "FF Centre — Dialysis Bays 1–4", floor: "FF" },
  { id: "FF-E", name: "FF East — Bays 5–6 & Isolation", floor: "FF" },
  { id: "RF", name: "Roof — Plant & Penthouse", floor: "RF" },
  { id: "SITE", name: "Site — Support Block & Yard", floor: "SITE" },
];
export const ZONE_BY_ID = Object.fromEntries(ZONES.map((z) => [z.id, z]));
