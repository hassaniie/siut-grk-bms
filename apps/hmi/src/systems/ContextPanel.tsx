"use client";
import type { FloorId } from "@bms/shared";
import { ZONE_BY_ID } from "@bms/shared";
import { useLive } from "@/data/live";
import { CommandNotice } from "@/shell/Feedback";
import { useView } from "@/state/view";
import { EnergyDevice, EnergyHome, EnergyRoom } from "./energy";
import { FireDevice, FireHome, FireRoom, FireZone } from "./fire";
import { HvacDevice, HvacHome, HvacRoom } from "./hvac";
import { LightingDevice, LightingHome, LightingRoom } from "./lighting";
import { FloorContext, GenericDevice, OverviewHome, RoomOverview } from "./overview";
import { PaDevice, PaHome, PaRoom } from "./pa";
import { WaterDevice, WaterHome } from "./water";

/** Left panel: what is selected (aircenter-style identity + live values + controls). */
export function ContextPanel() {
  const sel = useView((s) => s.selection);
  const sys = useView((s) => s.system);
  const floor = useView((s) => s.floor);
  const reg = useLive((s) => s.registry);
  if (sel?.kind === "device" && reg) {
    const d = reg.deviceById.get(sel.id);
    if (d) {
      const plate =
        d.system === "fire" ? <FireDevice d={d} /> : d.system === "hvac" ? <HvacDevice d={d} /> : d.system === "lighting" ? <LightingDevice d={d} /> :
        d.system === "energy" ? <EnergyDevice d={d} /> : d.system === "pa" ? <PaDevice d={d} /> : d.system === "water" ? <WaterDevice d={d} /> : <GenericDevice d={d} />;
      return (
        <div className="relative h-full min-h-0">
          {plate}
          {d.kind !== "facp" && <CommandNotice target={d.id} floating />}
        </div>
      );
    }
  }
  if (sel?.kind === "zone") {
    if (sys === "fire" || sys === "overview") return <FireZone zone={sel.id} />;
    const z = ZONE_BY_ID[sel.id];
    if (z) return <FloorContext f={z.floor as FloorId} />;
  }
  if (sel?.kind === "room") {
    switch (sys) {
      case "fire": return <FireRoom id={sel.id} />;
      case "hvac": return <HvacRoom id={sel.id} />;
      case "lighting": return <LightingRoom id={sel.id} />;
      case "energy": return <EnergyRoom id={sel.id} />;
      case "pa": return <PaRoom id={sel.id} />;
      default: return <RoomOverview id={sel.id} />;
    }
  }
  if (floor) return <FloorContext f={floor} />;
  switch (sys) {
    case "fire": return <FireHome />;
    case "hvac": return <HvacHome />;
    case "lighting": return <LightingHome />;
    case "energy": return <EnergyHome />;
    case "pa": return <PaHome />;
    case "water": return <WaterHome />;
    default: return <OverviewHome />;
  }
}
