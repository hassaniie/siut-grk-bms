"use client";
import { useView } from "@/state/view";
import { EnergyCards } from "./energy";
import { FireCards } from "./fire";
import { HvacCards } from "./hvac";
import { LightingCards } from "./lighting";
import { OverviewCards } from "./overview";
import { PaCards } from "./pa";
import { WaterCards } from "./water";

/** Right panel: Midea-style system cards for the active system. */
export function SystemCards() {
  const sys = useView((s) => s.system);
  switch (sys) {
    case "fire": return <FireCards />;
    case "hvac": return <HvacCards />;
    case "lighting": return <LightingCards />;
    case "energy": return <EnergyCards />;
    case "pa": return <PaCards />;
    case "water": return <WaterCards />;
    default: return <OverviewCards />;
  }
}
