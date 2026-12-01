import type { BuildingDef, FloorDef, FloorId, Pt, RoomDef } from "@bms/shared";
import { polyArea, polyBBox, polyCentroid, roomPoly } from "@bms/shared";
import buildingJson from "@bms/shared/config/building.json";
import wallsJson from "@bms/shared/config/walls.json";

export const BUILDING = buildingJson as unknown as BuildingDef;
export const WALLS = wallsJson as unknown as Record<string, { walls: number[][]; fixtures: number[][] }>;

export interface RoomInfo {
  id: string;
  room: RoomDef;
  floor: FloorId;
  poly: Pt[];
  area: number;
  bb: [number, number, number, number];
  c: Pt;
  elevation: number;
  height: number;
}

export const ROOMS = new Map<string, RoomInfo>();
for (const f of BUILDING.floors)
  for (const r of f.rooms) {
    const poly = roomPoly(r);
    ROOMS.set(r.id, { id: r.id, room: r, floor: f.id, poly, area: polyArea(poly), bb: polyBBox(poly), c: polyCentroid(poly), elevation: f.elevation, height: f.height });
  }
for (const sb of BUILDING.siteFeatures.buildings)
  for (const r of sb.rooms ?? []) {
    const poly = roomPoly(r);
    ROOMS.set(r.id, { id: r.id, room: r, floor: "SITE", poly, area: polyArea(poly), bb: polyBBox(poly), c: polyCentroid(poly), elevation: 0, height: sb.height });
  }

export const FLOORS: Record<Exclude<FloorId, "SITE">, FloorDef> = Object.fromEntries(BUILDING.floors.map((f) => [f.id, f])) as Record<Exclude<FloorId, "SITE">, FloorDef>;
export const FLOOR_ORDER: FloorId[] = ["RF", "FF", "GF", "SITE"];
export const FLOOR_LABEL: Record<FloorId, string> = { GF: "Ground Floor", FF: "First Floor", RF: "Roof", SITE: "Site" };
export const roomsOn = (f: FloorId) => [...ROOMS.values()].filter((r) => r.floor === f);
export const TOTAL_AREA = BUILDING.floors.reduce((a, f) => a + f.area, 0);
export const BEDS = BUILDING.floors.flatMap((f) => f.rooms).reduce((a, r) => a + (r.beds ?? 0), 0);
