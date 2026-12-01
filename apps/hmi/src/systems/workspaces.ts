import { Activity, AirVent, Bell, Brain, CalendarDays, ChartColumn, FileText, Fuel, Gauge, HeartPulse, LayoutGrid, LineChart, List, Mic, Network, NotebookPen, Settings, Workflow, type LucideIcon } from "lucide-react";

export interface WsDef { id: string; label: string; icon: LucideIcon }

/** Workspaces (2D views that take over the centre) grouped by system, in tab order. */
export const WORKSPACES: Record<string, WsDef[]> = {
  fire: [
    { id: "fire.panel", label: "Panel & zones", icon: Gauge },
    { id: "fire.devices", label: "Devices", icon: List },
    { id: "fire.ce", label: "Cause & effect", icon: Workflow },
  ],
  hvac: [
    { id: "hvac.ahu", label: "AHU 3D", icon: AirVent },
    { id: "hvac.smart", label: "Equipment", icon: LayoutGrid },
    { id: "hvac.clinical", label: "Clinical areas", icon: HeartPulse },
    { id: "hvac.ida", label: "Insights", icon: Brain },
    { id: "hvac.energy", label: "Energy & hours", icon: ChartColumn },
    { id: "hvac.schedule", label: "Schedule", icon: CalendarDays },
  ],
  lighting: [
    { id: "lighting.groups", label: "Groups", icon: LayoutGrid },
    { id: "lighting.log", label: "Switching record", icon: List },
    { id: "lighting.schedule", label: "Schedule", icon: CalendarDays },
  ],
  energy: [
    { id: "energy.sld", label: "Single-line", icon: Network },
    { id: "energy.consumption", label: "Consumption", icon: ChartColumn },
    { id: "energy.gensets", label: "Standby & solar", icon: Fuel },
  ],
  pa: [
    { id: "pa.console", label: "Console", icon: Mic },
    { id: "pa.schedule", label: "Schedule", icon: CalendarDays },
  ],
  water: [{ id: "water.schematic", label: "Schematic", icon: Activity }],
  tool: [
    { id: "tool.alarms", label: "Alarms & events", icon: Bell },
    { id: "tool.shift", label: "Shift & handover", icon: NotebookPen },
    { id: "tool.trends", label: "Trends", icon: LineChart },
    { id: "tool.reports", label: "Reports", icon: FileText },
    { id: "tool.settings", label: "Settings", icon: Settings },
  ],
};

export const WS_TITLE: Record<string, string> = Object.fromEntries(Object.values(WORKSPACES).flat().map((w) => [w.id, w.label]));
