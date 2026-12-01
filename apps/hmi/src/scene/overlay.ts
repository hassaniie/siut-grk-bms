// Per-room visual state for the current system overlay, recomputed at ~4 Hz from live tags.
import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import * as SunCalc from "suncalc";

/** suncalc v2 reports degrees (v1 radians): equinox noon at 0°/0° is ~90° above the horizon. */
const SUNCALC_DEG = Math.abs(SunCalc.getPosition(new Date(Date.UTC(2024, 2, 20, 12)), 0, 0).altitude) > 2;
import type { DeviceDef, Registry } from "@bms/shared";
import { SUB_DBS } from "@bms/shared";
import { roomAlarmMap } from "@/data/alarms";
import { BUILDING, ROOMS } from "@/data/building";
import { roomHvac } from "@/data/hvac";
import { simNow, useLive } from "@/data/live";
import { tags } from "@/data/tags";
import { useView, type SystemView } from "@/state/view";
import type { Palette3D } from "./palette";

export interface Visual {
  color: string;
  mix: number;
  glow: number;
  pulse?: 0 | 1 | 2;
}
const cache = new Map<string, Visual>();
export const roomVisual = (id: string) => cache.get(id);

export const env = { night: 0, pv: 0, floorLight: { GF: 0.5, FF: 0.5, RF: 0.5 } as Record<string, number>, sunDir: [0.4, 0.8, 0.3] as [number, number, number], sunAlt: 30 };

/** which sub-distribution board supplies a room (mirrors the gateway's load model) */
export function roomSubDb(roomId: string): string | undefined {
  const r = ROOMS.get(roomId);
  if (!r) return undefined;
  const special: Record<string, string> = {
    "GF-LAB": "GF.LAB.EN.LPDBLAB", "GF-PHA": "GF.PHA.EN.LPDBPHA", "GF-CT": "GF.CTCR.EN.LPDBCT", "GF-CTCR": "GF.CTCR.EN.LPDBCT",
    "GF-LITHO": "GF.LTCR.EN.LPDBLITHO", "GF-LTCR": "GF.LTCR.EN.LPDBLITHO", "GF-XRAY": "GF.XRCR.EN.LPDBXRAY", "GF-XRCR": "GF.XRCR.EN.LPDBXRAY",
    "FF-BAY1": "FF.BAY1.EN.LPDBBED1", "FF-BAY2": "FF.BAY1.EN.LPDBBED1", "FF-BAY3": "FF.BAY3.EN.LPDBBED2", "FF-BAY4": "FF.BAY3.EN.LPDBBED2",
    "FF-BAY5": "FF.BAY5.EN.LPDBBED3", "FF-BAY6": "FF.BAY5.EN.LPDBBED3", "FF-ISO1": "FF.BAY5.EN.LPDBBED3", "FF-ISO2": "FF.BAY5.EN.LPDBBED3",
    "FF-RO": "FF.RO.EN.LPDBRO", "FF-PROC": "FF.PROC.EN.DBPR",
  };
  if (special[roomId]) return special[roomId];
  if (r.floor === "GF") return r.c[0] < 100 ? "GF.ELW.EN.LPDBGFLS" : "GF.ELE.EN.LPDBGFRS";
  if (r.floor === "FF") return r.c[0] < 100 ? "FF.ELW.EN.LPDBFFLS" : "FF.ELE.EN.LPDBFFRS";
  return undefined;
}
export const subDbFeeder = (id: string) => SUB_DBS.find((s) => s.id === id)?.feeder;

function devicesIn(reg: Registry, room: string, kinds: string[]): DeviceDef[] {
  return (reg.devicesByRoom.get(room) ?? []).filter((d) => kinds.includes(d.kind));
}

function compute(system: SystemView, pal: Palette3D, reg: Registry) {
  cache.clear();
  const alarms = useLive.getState().alarms;
  const sel = useView.getState().selection;
  if (system === "overview") {
    for (const [room, a] of roomAlarmMap(alarms)) {
      cache.set(room, { color: pal[`p${a.p}` as "p1"], mix: a.p <= 2 ? 0.7 : 0.5, glow: a.p <= 2 ? 0.35 : 0.15, pulse: a.unack ? (a.p === 1 ? 2 : 1) : 0 });
    }
    return;
  }
  if (system === "fire") {
    const zoneAlarm = new Set<string>();
    for (const z of reg.devicesBySystem.get("fire") ?? []) if (z.kind === "fa-zone" && tags.str(`${z.id}.state`) === "alarm") zoneAlarm.add(z.zone!);
    for (const r of ROOMS.values()) {
      const ds = devicesIn(reg, r.id, ["smoke", "heat", "mcp"]);
      let st = "";
      for (const d of ds) {
        const s = tags.str(`${d.id}.state`);
        if (s === "alarm") st = "alarm";
        else if (s === "prealarm" && st !== "alarm") st = "prealarm";
        else if (s === "fault" && !st) st = "fault";
        else if (s === "disabled" && !st) st = "disabled";
      }
      // only the rooms in alarm or pre-alarm glow; the rest of the zone, faults and disablements are a low wash
      if (st === "alarm") cache.set(r.id, { color: pal.p1, mix: 0.7, glow: 0.45, pulse: 2 });
      else if (st === "prealarm") cache.set(r.id, { color: pal.p2, mix: 0.5, glow: 0.25, pulse: 1 });
      else if (zoneAlarm.has(r.room.zone)) cache.set(r.id, { color: pal.p1, mix: 0.16, glow: 0 });
      else if (st === "fault") cache.set(r.id, { color: pal.p3, mix: 0.3, glow: 0 });
      else if (st === "disabled") cache.set(r.id, { color: pal.roomDisabled, mix: 0.3, glow: 0 });
    }
    return;
  }
  if (system === "hvac") {
    // a low-key hue for the overview: the mode running in each room (cooling blue, heating rose, fan only grey, dry
    // teal), deepening with the room's distance from its set point (8 % at set point to 28 % at 3 °C off), no glow.
    // A room whose unit is off stays plain; a unit fault is amber; an offline unit or no reading grey.
    for (const r of ROOMS.values()) {
      const h = roomHvac(reg, r.id);
      if (!h || h.mode === "off") continue;
      if (h.mode === "fault") { cache.set(r.id, { color: pal.p3, mix: 0.3, glow: 0 }); continue; }
      if (h.mode === "offline" || Number.isNaN(h.t)) { cache.set(r.id, { color: pal.roomOffline, mix: 0.25, glow: 0 }); continue; }
      const off = Number.isFinite(h.sp) ? Math.min(3, Math.abs(h.t - h.sp)) / 3 : 0;
      const color = h.mode === "heat" ? pal.heat : h.mode === "fan" ? pal.fanMode : h.mode === "dry" ? pal.dry : pal.cool;
      cache.set(r.id, { color, mix: 0.08 + 0.2 * off, glow: 0 });
    }
    return;
  }
  if (system === "lighting") {
    for (const r of ROOMS.values()) {
      const g = devicesIn(reg, r.id, ["lt-group"])[0];
      if (!g) continue;
      const lvl = tags.num(`${g.id}.level`) / 100;
      if (lvl <= 0.01) continue;
      // a low warm wash by dimming level (6–22 %): the lit diffusers carry the detail
      cache.set(r.id, { color: pal.light, mix: 0.06 + 0.16 * lvl, glow: 0 });
    }
    return;
  }
  if (system === "energy") {
    const selDb = sel?.kind === "device" ? sel.id : undefined;
    for (const r of ROOMS.values()) {
      const db = roomSubDb(r.id);
      if (!db) continue;
      const feeder = subDbFeeder(db);
      const live = tags.bool("RF.LV.EN.BUSLV.live") && tags.str(`${feeder}.state`) === "closed" && tags.str(`${db}CB.state`) === "closed";
      if (!live) { cache.set(r.id, { color: pal.roomDead, mix: 0.55, glow: 0 }); continue; }
      const load = tags.num(`${db}.load`);
      if (selDb && (selDb === db || selDb === `${db}CB` || selDb === feeder || selDb === `${feeder?.replace(".F", ".EMF")}`)) { cache.set(r.id, { color: pal.accent, mix: 0.45, glow: 0.2 }); continue; }
      if (load >= 100) cache.set(r.id, { color: pal.p1, mix: 0.6, glow: 0.3, pulse: 2 });
      else if (load >= 90) cache.set(r.id, { color: pal.p2, mix: 0.5, glow: 0.2, pulse: 1 });
    }
    return;
  }
  if (system === "pa") {
    const zoneState = new Map<string, string>();
    for (const z of reg.devicesBySystem.get("pa") ?? []) if (z.kind === "pa-zone") zoneState.set(z.zone!, tags.str(`${z.id}.state`));
    for (const r of ROOMS.values()) {
      const s = zoneState.get(r.room.zone);
      if (s === "message" || s === "live") cache.set(r.id, { color: pal.accent, mix: 0.14, glow: 0, pulse: 1 });
      else if (s === "alert") cache.set(r.id, { color: pal.p2, mix: 0.2, glow: 0, pulse: 1 });
      else if (s === "fault") cache.set(r.id, { color: pal.p3, mix: 0.3, glow: 0 });
    }
    return;
  }
  if (system === "water") {
    if (tags.str("FF.RO.WT.RO01.status") === "running") cache.set("FF-RO", { color: pal.water, mix: 0.45, glow: 0.18, pulse: 1 });
    if (tags.bool("SITE.PMP.WT.P01.run") || tags.bool("SITE.PMP.WT.P02.run")) cache.set("SUP-PMP", { color: pal.water, mix: 0.5, glow: 0.2, pulse: 1 });
    if (tags.str("SITE.PMP.WT.P01.status") === "tripped") cache.set("SUP-PMP", { color: pal.p2, mix: 0.55, glow: 0.25, pulse: 1 });
  }
}

/** R3F component: refresh overlay cache & environment factors a few times per second. */
export function OverlayController({ pal }: { pal: Palette3D }) {
  const last = useRef(0);
  useFrame(({ clock }) => {
    if (clock.elapsedTime - last.current < 0.25) return;
    last.current = clock.elapsedTime;
    const reg = useLive.getState().registry;
    if (!reg) return;
    compute(useView.getState().system, pal, reg);
    // environment
    updateSun(simNow());
    const lv: Record<string, { s: number; n: number }> = { GF: { s: 0, n: 0 }, FF: { s: 0, n: 0 }, RF: { s: 0, n: 0 } };
    for (const d of reg.devicesBySystem.get("lighting") ?? []) if (d.kind === "lt-group" && lv[d.floor]) { lv[d.floor].s += tags.num(`${d.id}.level`); lv[d.floor].n++; }
    for (const k of Object.keys(lv)) env.floorLight[k] = lv[k].n ? lv[k].s / lv[k].n / 100 : 0;
    env.pv = (tags.num("RF.LV.EN.INV1.kw") + tags.num("RF.LV.EN.INV2.kw")) / 120;
    publishEnv();
  });
  return null;
}

/** Real sun position over the hospital at time t (ms): drives the key light and the night look. */
export function updateSun(t: number) {
  const pos = SunCalc.getPosition(new Date(t), BUILDING.location.lat, BUILDING.location.lon);
  // suncalc v2: degrees, azimuth clockwise from north. v1: radians, azimuth from south (westward +).
  const alt = SUNCALC_DEG ? (pos.altitude * Math.PI) / 180 : pos.altitude;
  const azN = SUNCALC_DEG ? (pos.azimuth * Math.PI) / 180 : pos.azimuth + Math.PI;
  env.sunAlt = (alt * 180) / Math.PI;
  env.night = Math.max(0, Math.min(1, (2 - env.sunAlt) / 10));
  // World axes: +x east, -z north.
  env.sunDir = [Math.sin(azN) * Math.cos(alt), Math.max(0.05, Math.sin(alt)), -Math.cos(azN) * Math.cos(alt)];
}

/** Hand the environment to the model meshes (window glow, interior light, solar panels). */
export function publishEnv() {
  const g = globalThis as { __bmsNight?: number; __bmsFloorLight?: Record<string, number>; __bmsPv?: number };
  g.__bmsNight = env.night;
  g.__bmsFloorLight = env.floorLight;
  g.__bmsPv = env.pv;
}
