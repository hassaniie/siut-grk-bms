"use client";
import { Box, Building2, Eye, Gauge, Layers3, Map, RotateCcw, Scan, ScanEye, Tags } from "lucide-react";
import { useMemo } from "react";
import type { FloorId, Priority } from "@bms/shared";
import { ftIn } from "@bms/shared";
import { BUILDING, FLOOR_LABEL, FLOORS, ROOMS } from "@/data/building";
import { roomAlarmMap } from "@/data/alarms";
import { useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { fmt } from "@/lib/format";
import { useView, type SystemView, type ViewMode } from "@/state/view";

import { stopBench, useBench } from "@/scene/bench";
import { DeviceKey } from "./DeviceKey";
import { HoverCard } from "./HoverCard";
import { Button, cx, IconButton, PriorityMark, Tooltip } from "@/ui";

export function ViewportOverlay() {
  return (
    <>
      <FloorStack />
      <ViewControls />
      <BenchOverlay />
      <Legend />
      <HoverCard />
      <ContextTitle />
    </>
  );
}

/** aircenter-like vertical floor selector with alarm ticks */
function FloorStack() {
  const { floor, mode, selectFloor } = useView();
  const alarms = useLive((s) => s.alarms);
  const worst = useMemo(() => {
    const m: Record<string, Priority | undefined> = {};
    for (const a of Object.values(alarms)) if (a.state !== "SHELVED" && (!m[a.floor] || a.priority < m[a.floor]!)) m[a.floor] = a.priority;
    return m;
  }, [alarms]);
  const items: { id: FloorId; label: string; bars: number }[] = [
    { id: "RF", label: "Roof", bars: 2 },
    { id: "FF", label: "First", bars: 5 },
    { id: "GF", label: "Ground", bars: 5 },
    { id: "SITE", label: "Site", bars: 1 },
  ];
  return (
    <div className="absolute left-3 top-1/2 z-overlay -translate-y-1/2 select-none">
      <Button variant="ghost" size="sm" icon={Building2} hint="Whole building" className={cx("mb-2 w-full justify-start", !floor && mode === "exterior" ? "text-ink" : "text-ink-3")} onClick={() => selectFloor(null)}>
        <span className="micro text-current">Building</span>
      </Button>
      <div className="panel flex flex-col gap-1 p-1.5 bg-panel-glass backdrop-blur">
        {items.map((it) => {
          const on = floor === it.id;
          const p = worst[it.id];
          return (
            <button key={it.id} onClick={() => selectFloor(it.id)} onPointerEnter={(e) => it.id !== "SITE" && useView.getState().setHover({ kind: "floor", id: it.id, x: (e.currentTarget as HTMLElement).offsetLeft + 120, y: (e.currentTarget as HTMLElement).offsetTop + 120 })} onPointerLeave={() => useView.getState().setHover(null)} className={`group flex min-h-control-sm items-center gap-2 rounded-xs px-1.5 py-1 ${on ? "bg-ink text-ink-inv" : "hover:bg-panel-3"}`}>
              <span className="flex w-9 flex-col gap-0.5">
                {Array.from({ length: it.bars }).map((_, k) => (
                  <span key={k} className={cx("h-0.75 rounded-full", on ? "bg-ink-inv" : "bg-line-2")} />
                ))}
              </span>
              <span className="w-12 text-left">
                <span className="block text-xs font-semibold tracking-wide">{it.id}</span>
                <span className={`block text-2xs ${on ? "" : "text-ink-3"}`}>{it.label}</span>
              </span>
              <span className="w-4">{p && <PriorityMark priority={p} size="sm" />}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** G4: while the 3D benchmark runs, what it is doing and a way to stop it */
function BenchOverlay() {
  const { running, left, step } = useBench();
  if (!running) return null;
  return (
    <div className="panel absolute left-1/2 top-3 z-drawer flex -translate-x-1/2 items-center gap-3 px-3 py-2 shadow-elev-3" role="status">
      <Gauge aria-hidden className="text-ink-2 ic ic-md" />
      <span className="text-xs"><b>Measuring 3D performance</b> · {step} · {left} s left</span>
      <Button onClick={stopBench}>Stop</Button>
    </div>
  );
}

function ViewControls() {
  const { mode, setMode, camera, underlay, labels, xray, toggle, floor } = useView();
  const alarms = useLive((s) => s.alarms);
  const inAlarm = useMemo(() => roomAlarmMap(alarms).size, [alarms]);
  // x-ray belongs to the outside view: switching it on from inside a floor goes back out to the whole building
  const toggleXray = () => {
    if (!xray && mode !== "exterior") useView.getState().selectFloor(null);
    toggle("xray");
  };
  const modes: { v: ViewMode; label: string; icon: React.ReactNode }[] = [
    { v: "exterior", label: "Exterior", icon: <Building2 className="ic" /> },
    { v: "exploded", label: "Exploded", icon: <Layers3 className="ic" /> },
    { v: "floor", label: "Floor", icon: <Box className="ic" /> },
    { v: "plan", label: "Plan", icon: <Map className="ic" /> },
  ];
  return (
    <div className="absolute bottom-3 right-3 z-overlay flex flex-wrap items-center justify-end gap-2">
      {xray && mode === "exterior" && (
        <span className="chip bg-panel-glass backdrop-blur" role="status">
          X-ray · {inAlarm ? `${inAlarm} room${inAlarm > 1 ? "s" : ""} in alarm` : "no room in alarm"}
        </span>
      )}
      <div className="seg bg-panel-glass backdrop-blur" role="radiogroup" aria-label="View">
        {modes.map((m) => (
          <Tooltip key={m.v} content={m.label} describe={false}>
            <button type="button" role="radio" aria-checked={mode === m.v} aria-label={m.label} className="flex items-center gap-1" onClick={() => setMode(m.v)}>
              {m.icon}<span className="hidden lg:inline">{m.label}</span>
            </button>
          </Tooltip>
        ))}
      </div>
      <div className="panel flex items-center gap-0.5 p-0.5 bg-panel-glass backdrop-blur">
        <IconButton icon={Scan} label="Isometric view" onClick={() => camera("iso")} />
        <IconButton icon={Eye} label="Front elevation" onClick={() => camera("front")} />
        <IconButton icon={ScanEye} label="X-ray: see rooms in alarm through the building" shortcut="X" aria-keyshortcuts="X" pressed={xray} onClick={toggleXray} />
        <IconButton icon={Tags} label="Room labels" pressed={labels} onClick={() => toggle("labels")} />
        <IconButton icon={Map} label="CAD drawing underlay" pressed={underlay} onClick={() => { toggle("underlay"); if (!floor) setMode("floor"); }} />
        <IconButton icon={RotateCcw} label="Reset view" onClick={() => { useView.getState().selectFloor(null); }} />
      </div>
    </div>
  );
}

const LEGENDS: Record<SystemView, { c: string; l: string; hatch?: boolean }[]> = {
  overview: [{ c: "var(--p1)", l: "Critical" }, { c: "var(--p2)", l: "High" }, { c: "var(--p3)", l: "Medium" }, { c: "var(--p4)", l: "Low" }],
  fire: [{ c: "var(--p1)", l: "Fire / zone in alarm" }, { c: "var(--p2)", l: "Pre-alarm" }, { c: "var(--p3)", l: "Fault" }, { c: "var(--scene-room-disabled)", l: "Disabled" }],
  hvac: [{ c: "var(--cool)", l: "Cooling" }, { c: "var(--heat)", l: "Heating" }, { c: "var(--fanmode)", l: "Fan only" }, { c: "var(--dry)", l: "Dry" }, { c: "var(--p3)", l: "Unit fault" }, { c: "var(--fault)", l: "Offline" }],
  lighting: [{ c: "var(--light)", l: "Lit (by dimming level)" }, { c: "var(--panel-3)", l: "Off" }, { c: "var(--p4)", l: "Lamp failure" }],
  energy: [{ c: "var(--p1)", l: "Overload ≥100 %" }, { c: "var(--p2)", l: "Near overload ≥90 %" }, { c: "var(--scene-room-dead)", l: "No supply" }, { c: "var(--accent)", l: "Selected circuit" }],
  pa: [{ c: "var(--accent)", l: "Broadcasting" }, { c: "var(--p2)", l: "Emergency alert" }, { c: "var(--p3)", l: "Fault" }],
  water: [{ c: "var(--water)", l: "Running / water" }, { c: "var(--p2)", l: "Tripped" }],
};
const NOTES: Partial<Record<SystemView, string>> = { hvac: "Deeper hue: further from set point" };
function Legend() {
  const sys = useView((s) => s.system);
  const items = LEGENDS[sys];
  const note = NOTES[sys];
  return (
    // above the view controls' row, which reaches this corner when the canvas is narrow (tablets, 1366 laptops)
    <div className="pointer-events-none absolute bottom-12 left-3 z-overlay hidden max-w-1/2 flex-col gap-1 md:flex">
      <DeviceKey sys={sys} />
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {items.map((i) => (
          <span key={i.l} className="flex items-center gap-1.5 text-2xs text-ink-2">
            <span className="h-2.5 w-2.5 rounded-xs border border-line-2" style={{ background: i.c }} />
            {i.l}
          </span>
        ))}
        {note && <span className="text-2xs text-ink-3">{note}</span>}
      </div>
    </div>
  );
}

/** aircenter-like large title of what is being looked at */
function ContextTitle() {
  const { floor, mode, system } = useView();
  useTagVersion(1000);
  const out = system === "hvac" ? `${fmt(tags.num("RF.ROOF.ST.WX01.temp"), 1)} °C outside` : system === "energy" ? `${fmt(tags.num("RF.LV.EN.EMI1.kw") + tags.num("RF.LV.EN.EMI2.kw"), 0)} kW building demand` : null;
  const title = floor ? FLOOR_LABEL[floor] : mode === "exploded" ? "All floors" : BUILDING.name;
  const sub = floor && floor !== "SITE" ? `${FLOORS[floor].area.toLocaleString()} ft² · ${FLOORS[floor].rooms.length} spaces` : floor === "SITE" ? "Support block · gensets · gate" : "Gujjar Khan · 3 levels · 34,515 ft²";
  return (
    <div className="pointer-events-none absolute right-4 top-3 z-overlay text-right">
      <div className="micro">{sub}</div>
      <div className="big mt-1 text-display">{title}</div>
      {out && <div className="num mt-1 text-xs text-ink-3">{out}</div>}
    </div>
  );
}
export { ftIn, ROOMS };
