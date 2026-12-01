"use client";
import { Box, X } from "lucide-react";
import { type ReactNode } from "react";
import { SYSTEM_BY_ID, type SystemId } from "@bms/shared";
import { useView } from "@/state/view";
import { Button, Tabs } from "@/ui";
import { EnergyConsumptionWorkspace, EnergySldWorkspace, GensetsWorkspace } from "./energy";
import { FireCeWorkspace, FireDevicesWorkspace, FirePanelWorkspace } from "./fire";
import { HvacEnergyWorkspace, HvacIdaWorkspace, HvacSmartView } from "./hvac";
import { AhuWorkspace } from "./ahu3d/AhuWorkspace";
import { ClinicalWorkspace } from "./clinical";
import { ShiftWorkspace } from "./tools/shift";
import { LightingGroupsWorkspace, LightingLogWorkspace } from "./lighting";
import { PaConsoleWorkspace } from "./pa";
import { AlarmsWorkspace } from "./tools/alarms";
import { ReportsWorkspace } from "./tools/reports";
import { ScheduleWorkspace } from "./tools/schedule";
import { SettingsWorkspace } from "./tools/settings";
import { TrendsWorkspace } from "./tools/trends";
import { WaterSchematicWorkspace } from "./water";
import { WORKSPACES } from "./workspaces";

function body(ws: string): ReactNode {
  switch (ws) {
    case "fire.panel": return <FirePanelWorkspace />;
    case "fire.devices": return <FireDevicesWorkspace />;
    case "fire.ce": return <FireCeWorkspace />;
    case "hvac.ahu": return <AhuWorkspace />;
    case "hvac.smart": return <HvacSmartView />;
    case "hvac.clinical": return <ClinicalWorkspace />;
    case "hvac.ida": return <HvacIdaWorkspace />;
    case "hvac.energy": return <HvacEnergyWorkspace />;
    case "hvac.schedule": return <ScheduleWorkspace system="hvac" />;
    case "lighting.groups": return <LightingGroupsWorkspace />;
    case "lighting.log": return <LightingLogWorkspace />;
    case "lighting.schedule": return <ScheduleWorkspace system="lighting" />;
    case "energy.sld": return <EnergySldWorkspace />;
    case "energy.consumption": return <EnergyConsumptionWorkspace />;
    case "energy.gensets": return <GensetsWorkspace />;
    case "pa.console": return <PaConsoleWorkspace />;
    case "pa.schedule": return <ScheduleWorkspace system="pa" />;
    case "water.schematic": return <WaterSchematicWorkspace />;
    case "tool.alarms": return <AlarmsWorkspace />;
    case "tool.shift": return <ShiftWorkspace />;
    case "tool.trends": return <TrendsWorkspace />;
    case "tool.reports": return <ReportsWorkspace />;
    case "tool.settings": return <SettingsWorkspace />;
    default: return null;
  }
}

/** 2D workspace that takes over the centre: tabs for the system's views, 3D locator toggle, close. */
export function Workspace() {
  const ws = useView((s) => s.workspace);
  const locator = useView((s) => s.locator);
  if (!ws) return null;
  const group = ws.split(".")[0];
  const tabs = WORKSPACES[group] ?? [];
  const groupLabel = group === "tool" ? "Tools" : SYSTEM_BY_ID[group as SystemId]?.label ?? group;
  return (
    <div className="absolute inset-0 z-overlay flex flex-col bg-panel">
      <div className="flex h-ws-head-h flex-none items-center gap-3 border-b border-line px-3">
        <div className="micro hidden shrink-0 xl:block">{groupLabel}</div>
        <Tabs label={`${groupLabel} workspaces`} className="min-w-0 overflow-hidden" value={ws} onChange={(id) => useView.getState().openWorkspace(id)} tabs={tabs.map((t) => ({ id: t.id, label: <span className="truncate">{t.label}</span>, icon: t.icon }))} />
        <div className="flex-1" />
        <Button variant={locator ? "secondary" : "ghost"} pressed={locator} icon={Box} hint={locator ? "Hide 3D locator" : "Show 3D locator"} onClick={() => useView.getState().toggle("locator")}>
          <span className="hidden lg:inline">3D</span>
        </Button>
        <Button icon={X} onClick={() => useView.getState().openWorkspace(null)}>
          Close
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">{body(ws)}</div>
    </div>
  );
}
