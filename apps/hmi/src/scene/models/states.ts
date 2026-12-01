// What each device model shows, from its live points. Shape says what a device is; colour says its state, on the
// model's state part only: alarm colours (P1 red, P2 orange, P3 amber, P4 cyan, offline purple) for abnormal states,
// the AC mode colours (cool blue, heat rose, fan grey, dry teal) for what a unit is doing, and dark when it is off.
// Running fans turn; a running split AC opens its louvre and shows its air stream.
import * as THREE from "three";
import type { DeviceDef } from "@bms/shared";
import { CLINICAL_BANDS, clinicalBand } from "@bms/shared";
import { tags } from "@/data/tags";
import type { Palette3D } from "../palette";
import { WHITE } from "../physical";

export interface Vis {
  /** the state part's colour */
  c: THREE.Color;
  /** a square-wave blink: the state part drops to a quarter on the off phase */
  blink: boolean;
  /** asks the canvas for this many frames a second while the state lasts (0: none) */
  fps: number;
  /** fan speed in revolutions per second (0: still) */
  spin: number;
  /** louvre opening, 0–1 */
  open: number;
  /** effect strength 0–1 (air stream, alarm halo, sound rings) and its colour */
  fx: number;
  fxC: THREE.Color;
  /** body: 0 normal, 1 dimmed (off, disabled), 2 greyed (offline) */
  body: 0 | 1 | 2;
}
export const newVis = (): Vis => ({ c: new THREE.Color(), blink: false, fps: 0, spin: 0, open: 0, fx: 0, fxC: new THREE.Color(), body: 0 });

export interface VisCtx {
  pal: Palette3D;
  t: number;
  /** PA zone → its zone device (speakers show their zone's state) */
  paZone: Map<string, string>;
}

/** the colour of what an AC is doing in a mode (auto: heating when the room is below its set point) */
export function modeColor(pal: Palette3D, mode: string, rt: number, sp: number): string {
  if (mode === "heat") return pal.heat;
  if (mode === "fan") return pal.fanMode;
  if (mode === "dry") return pal.dry;
  if (mode === "auto") return rt < sp - 0.5 ? pal.heat : pal.cool;
  return pal.cool;
}
const FAN_THROW: Record<string, number> = { low: 0.65, med: 0.82, high: 1, auto: 0.82 };
const tmp = new THREE.Color();

export function visual(d: DeviceDef, x: VisCtx, o: Vis): Vis {
  const { pal, t } = x;
  o.blink = false;
  o.fps = 0;
  o.spin = 0;
  o.open = 0;
  o.fx = 0;
  o.body = 0;
  const id = d.id;
  const screen = pal.fanMode; // a lit display or a clear lens in the normal state
  const blink = (c: string) => { o.c.set(c); o.blink = true; o.fps = 10; };
  switch (d.kind) {
    // ---------------- HVAC ----------------
    case "split": {
      const s = tags.str(`${id}.status`);
      const mc = modeColor(pal, tags.str(`${id}.mode`), tags.num(`${id}.rt`), tags.num(`${id}.sp`));
      if (s === "fault") blink(pal.p3);
      else if (s === "offline") { o.c.set(pal.fault); o.body = 2; }
      else if (s === "run") { o.c.set(mc); o.open = 1; o.fx = FAN_THROW[tags.str(`${id}.fan`)] ?? 0.82; o.fxC.set(mc); }
      else if (s === "standby") o.c.set(pal.devOff).lerp(tmp.set(mc), 0.55);
      else { o.c.set(pal.devOff); o.body = 1; }
      return o;
    }
    case "ef": {
      const s = tags.str(`${id}.status`);
      if (s === "trip") o.c.set(pal.p3);
      else if (s === "run" && tags.str(`${id}.flow`) === "no-flow") { blink(pal.p3); o.spin = 0.5; }
      else if (s === "run") { o.c.set(screen); o.spin = 1; }
      else o.c.set(pal.devOff);
      return o;
    }
    case "cav": {
      const s = tags.str(`${id}.status`);
      if (s === "low-flow") blink(pal.p2);
      else if (s === "ok") o.c.set(tags.num(`${id}.reheat`) > 1 ? pal.heat : pal.cool);
      else { o.c.set(pal.devOff); o.body = 1; }
      return o;
    }
    case "env": {
      const b = CLINICAL_BANDS[clinicalBand(d.room) ?? "patient"];
      const tc = tags.num(`${id}.temp`), rh = tags.num(`${id}.rh`);
      if (tc > b.temp[1]) o.c.set(pal.p2);
      else if (tc < b.temp[0] || rh > b.rh[1] || rh < b.rh[0]) o.c.set(pal.p3);
      else o.c.set(screen);
      return o;
    }
    case "dp": {
      const lost = tags.str(`${id}.fan`) !== "run" || (tags.num(`${id}.pa`) > (CLINICAL_BANDS.isolation.pressurePa ?? -2.5) && !tags.bool(`${id}.door`));
      if (lost) blink(pal.p2);
      else o.c.set(screen);
      return o;
    }

    // ---------------- Fire ----------------
    case "smoke": case "heat": case "mcp": {
      const s = tags.str(`${id}.state`);
      if (s === "alarm") { blink(pal.p1); o.fx = 1; o.fxC.set(pal.p1); o.fps = 20; }
      else if (s === "prealarm") { o.c.set(pal.p2); o.fx = 0.6; o.fxC.set(pal.p2); o.fps = 20; }
      else if (s === "fault") o.c.set(pal.p3);
      else if (s === "disabled") { o.c.set(pal.devOff); o.body = 1; }
      else o.c.set(d.kind === "mcp" ? screen : pal.devOff); // the call point's window; a detector's LED is dark
      return o;
    }
    case "sounder": {
      if (tags.bool(`${id}.on`)) { o.c.set(Math.sin(t * 12) > 0 ? pal.p1 : WHITE); o.fx = 1; o.fxC.set(pal.p1); o.fps = 20; }
      else if (tags.bool(`${id}.fault`)) o.c.set(pal.p3);
      else o.c.set(screen);
      return o;
    }
    case "facp": {
      const s = tags.str(`${id}.status`);
      if (tags.str(`${id}.comms`) === "offline") { o.c.set(pal.p2); o.body = 2; }
      else if (s === "fire") blink(pal.p1);
      else if (s === "supervisory") o.c.set(pal.p2);
      else if (s === "fault") o.c.set(pal.p3);
      else if (s === "disabled") { o.c.set(pal.devOff); o.body = 1; }
      else o.c.set(screen);
      return o;
    }
    case "fa-controller": {
      const s = tags.str(`${id}.status`);
      if (s === "offline") { o.c.set(pal.p2); o.body = 2; }
      else if (s === "fault") o.c.set(pal.p2);
      else o.c.set(screen);
      return o;
    }

    // ---------------- Lighting ----------------
    case "fixture": {
      if (tags.bool(`${id}.fail`)) { o.c.set(pal.p4); return o; }
      const l = Math.max(0, Math.min(1, tags.num(`${id}.level`) / 100));
      o.c.set(pal.devOff);
      if (l > 0) o.c.lerp(tmp.set(pal.lamp), 0.3 + 0.7 * l);
      return o;
    }
    case "occ":
      o.c.set(tags.bool(`${id}.occupied`) ? pal.ink : pal.devOff);
      return o;

    // ---------------- PA ----------------
    case "speaker": {
      const z = x.paZone.get(d.zone ?? "");
      const st = z ? tags.str(`${z}.state`) : "";
      if (tags.bool(`${id}.fault`) || st === "fault") o.c.set(pal.p3);
      else if (st === "alert") o.c.set(pal.p2);
      else if (st === "message" || st === "live") o.c.set(pal.accent);
      else o.c.set(pal.devOff);
      return o;
    }
    case "pa-system": {
      if (tags.str(`${id}.status`) === "offline") { o.c.set(pal.p2); o.body = 2; }
      else o.c.set(tags.str(`${id}.source`) !== "none" && tags.str(`${id}.source`) !== "" ? pal.accent : screen);
      return o;
    }
    default:
      o.c.set(screen);
      return o;
  }
}
