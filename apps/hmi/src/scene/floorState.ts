import type { FloorId } from "@bms/shared";
import { FT } from "@bms/shared";
import { FLOORS } from "@/data/building";
import type { ViewMode } from "@/state/view";

export const CUT = 1.25; // interior wall cut height (m)
export const ELEV: Record<Exclude<FloorId, "SITE">, number> = { GF: FLOORS.GF.elevation * FT, FF: FLOORS.FF.elevation * FT, RF: FLOORS.RF.elevation * FT };
export const EXPLODE: Record<Exclude<FloorId, "SITE">, number> = { GF: 0, FF: 7.5, RF: 15 };

/** animated per-floor vertical offsets & visibility, shared by building, pins and camera */
export const floorAnim = {
  y: { GF: 0, FF: ELEV.FF, RF: ELEV.RF } as Record<Exclude<FloorId, "SITE">, number>,
  vis: { GF: 1, FF: 1, RF: 1 } as Record<Exclude<FloorId, "SITE">, number>,
};

export function targetY(f: Exclude<FloorId, "SITE">, mode: ViewMode, sel: FloorId | null): number {
  if (mode === "exploded") return ELEV[f] + EXPLODE[f];
  if ((mode === "floor" || mode === "plan") && sel === f) return ELEV[f];
  return ELEV[f];
}
export function floorVisible(f: Exclude<FloorId, "SITE">, mode: ViewMode, sel: FloorId | null): boolean {
  if (mode === "exterior" || mode === "exploded") return true;
  if (sel === "SITE") return true;
  return sel === f;
}
export const interiorMode = (mode: ViewMode, sel: FloorId | null) => mode === "exploded" || ((mode === "floor" || mode === "plan") && sel !== "SITE" && sel !== null);
