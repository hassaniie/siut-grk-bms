"use client";
// A small key to the device models in the floor view: what each shape is, drawn as an outline icon that matches the
// model (the models themselves are in scene/models/library.ts). Colour stays in the legend beside it.
import type { ReactNode } from "react";
import type { SystemView } from "@/state/view";

const I = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const ICON: Record<string, ReactNode> = {
  split: <I><rect x="1.5" y="3.5" width="13" height="6" rx="2" /><path d="M3.5 9.5h9M4.5 12l-1 2M8 12v2M11.5 12l1 2" /></I>,
  fan: <I><circle cx="8" cy="8" r="6.2" /><path d="M8 8c-.4-2.6.6-4 2.4-4.2M8 8c2.4 1 3 2.6 2 4.1M8 8c-2 1.6-3.7 1.4-4.6-.2" /><circle cx="8" cy="8" r=".8" fill="currentColor" /></I>,
  cav: <I><rect x="4" y="4.5" width="10" height="7" rx="1" /><path d="M4 8H1.5" /><circle cx="6.5" cy="3" r="1.2" /></I>,
  sensor: <I><rect x="4" y="3" width="8" height="10" rx="1.6" /><rect x="5.6" y="5" width="4.8" height="3" rx=".6" /></I>,
  smoke: <I><circle cx="8" cy="8" r="6.2" /><circle cx="8" cy="8" r="3.4" /><circle cx="10.6" cy="10.6" r=".9" fill="currentColor" /></I>,
  heat: <I><circle cx="8" cy="8" r="6.2" /><path d="M6.4 9.6V6.4h3.2v3.2zM6.4 6.4 8 4.8l1.6 1.6" /></I>,
  mcp: <I><rect x="2.5" y="2.5" width="11" height="11" rx="1.6" /><rect x="5" y="5" width="6" height="6" /></I>,
  sounder: <I><circle cx="8" cy="8" r="3.6" /><path d="M3 4.5a6.5 6.5 0 0 0 0 7M13 4.5a6.5 6.5 0 0 1 0 7" /></I>,
  panel: <I><rect x="3" y="1.8" width="10" height="12.4" rx="1.2" /><rect x="5" y="4" width="6" height="3.2" /><path d="M5.5 10h.01M8 10h.01M10.5 10h.01" /></I>,
  lightPanel: <I><rect x="2.5" y="2.5" width="11" height="11" rx="1" /><rect x="4.6" y="4.6" width="6.8" height="6.8" fill="currentColor" opacity=".3" stroke="none" /></I>,
  downlight: <I><circle cx="8" cy="8" r="5.6" /><circle cx="8" cy="8" r="3.4" fill="currentColor" opacity=".3" stroke="none" /></I>,
  batten: <I><rect x="1" y="6" width="14" height="4" rx="1.2" /></I>,
  occ: <I><path d="M3 11.5a5 5 0 0 1 10 0z" /></I>,
  speaker: <I><circle cx="8" cy="8" r="6.2" /><circle cx="8" cy="8" r="3.6" /><circle cx="8" cy="8" r="1.2" fill="currentColor" /></I>,
  horn: <I><path d="M2.5 6.2h2.3L11 3v10L4.8 9.8H2.5z" /><path d="M13 6.5a2.5 2.5 0 0 1 0 3" /></I>,
  rack: <I><rect x="3.5" y="1.5" width="9" height="13" rx="1" /><path d="M5.6 5h4.8M5.6 8h4.8M5.6 11h4.8" /></I>,
};
const KEYS: Partial<Record<SystemView, { icon: string; l: string }[]>> = {
  hvac: [{ icon: "split", l: "Split AC" }, { icon: "fan", l: "Exhaust fan" }, { icon: "cav", l: "CAV box" }, { icon: "sensor", l: "Room sensor" }],
  fire: [{ icon: "smoke", l: "Smoke detector" }, { icon: "heat", l: "Heat detector" }, { icon: "mcp", l: "Call point" }, { icon: "sounder", l: "Sounder" }, { icon: "panel", l: "Panel" }],
  lighting: [{ icon: "lightPanel", l: "Panel light" }, { icon: "downlight", l: "Downlight" }, { icon: "batten", l: "Batten" }, { icon: "occ", l: "Sensor" }],
  pa: [{ icon: "speaker", l: "Speaker" }, { icon: "horn", l: "Horn" }, { icon: "rack", l: "PA rack" }],
};

export function DeviceKey({ sys }: { sys: SystemView }) {
  const keys = KEYS[sys];
  if (!keys) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {keys.map((k) => (
        <span key={k.l} className="flex items-center gap-1.5 text-2xs text-ink-2">
          <span className="text-ink-3">{ICON[k.icon]}</span>
          {k.l}
        </span>
      ))}
    </div>
  );
}
