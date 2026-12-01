"use client";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { DeviceDef, DeviceKind, FloorId } from "@bms/shared";
import { isUnack } from "@/data/alarms";
import { useLive } from "@/data/live";
import { tags } from "@/data/tags";
import { useView, type SystemView } from "@/state/view";
import { CUT, interiorMode } from "./floorState";
import { markMotion } from "./frames";
import { H, X, Z } from "./geo";
import { HvacPlant } from "./HvacPlant";
import { fxMaterial } from "./models/kit";
import type { ModelKey } from "./models/library";
import { ModelSet } from "./models/ModelSet";
import { PALETTES, type Palette3D } from "./palette";
import { WaterPlant } from "./WaterPlant";

// Fire, HVAC, lighting and PA devices are drawn as models of the real devices (models/): shape says what a device is,
// colour on its state part says its state. Water equipment is drawn by WaterPlant; energy equipment and the RO plant
// are still pins, for a later round.
const MODEL_SYS: Partial<Record<SystemView, DeviceKind[]>> = {
  fire: ["smoke", "heat", "mcp", "sounder", "facp", "fa-controller"],
  // AHUs and condensing units are larger models of their own (HvacPlant)
  hvac: ["split", "ef", "cav", "env", "dp"],
  lighting: ["fixture", "occ", "lux"],
  pa: ["speaker", "pa-system"],
};
/** the model a device is drawn with */
export function modelOf(d: DeviceDef): ModelKey | null {
  const t = (d.meta as { type?: string } | undefined)?.type;
  switch (d.kind) {
    case "split": return "split";
    case "ef": return t === "axial" ? "efAxial" : "efInline";
    case "cav": return "cav";
    case "env": return "env";
    case "dp": return "dp";
    case "smoke": return "smoke";
    case "heat": return "heat";
    case "mcp": return "mcp";
    case "sounder": return "sounder";
    case "facp": case "fa-controller": return "panel";
    case "fixture": return t === "batten" ? "batten" : t === "downlight" ? "downlight" : "lightPanel";
    case "occ": return "occ";
    case "lux": return "lux";
    case "speaker": return t === "horn" ? "horn" : "speaker";
    case "pa-system": return "rack";
    default: return null;
  }
}

type Shape = "dot" | "tile" | "box";
const SYS_KINDS: Partial<Record<SystemView, { kinds: DeviceKind[]; shape: Shape; size: number }[]>> = {
  energy: [{ kinds: ["meter", "ups", "mccb", "acb", "busbar", "pfi", "inverter"], shape: "box", size: 0.45 }],
  // tanks, pumps, valves and meters are models (WaterPlant); the dialysis RO plant is still a pin
  water: [{ kinds: ["ro"], shape: "box", size: 0.5 }],
};

const tmpC = new THREE.Color();
const tmpM = new THREE.Matrix4();
const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();

/** set when a pin's colour depends on the blink phase, so the pin set asks for blink frames */
let blinked = false;
function deviceColor(d: DeviceDef, pal: Palette3D, t: number): [string, number] {
  const neutral = pal.pinNeutral;
  const blinkF = Math.sin(t * 9) > 0 ? 1 : 0.25;
  switch (d.kind) {
    case "meter": {
      const load = tags.num(`${d.id}.load`);
      if (load >= 100) { blinked = true; return [pal.p1, blinkF]; }
      if (load >= 90) return [pal.p2, 1];
      return [load > 0 ? pal.accent : pal.pinOff, 1];
    }
    case "mccb": case "acb": {
      const s = tags.str(`${d.id}.state`);
      if (s === "tripped") { blinked = true; return [pal.p1, blinkF]; }
      return s === "open" ? [pal.pinOff, 1] : [neutral, 1];
    }
    case "pump": {
      const s = tags.str(`${d.id}.status`);
      if (s === "tripped") { blinked = true; return [pal.p2, blinkF]; }
      return s === "running" ? [pal.water, 1] : [neutral, 1];
    }
    case "ro":
      return tags.str(`${d.id}.status`) === "running" ? [pal.water, 1] : [neutral, 1];
    default:
      return [neutral, 1];
  }
}

function pinY(d: DeviceDef, interior: boolean): number {
  const z = d.pos?.[2] ?? 0;
  if (d.floor === "SITE") return Math.max(0.6, H(z));
  if (d.kind === "tank" && d.floor === "RF") return H(12) + 1.2;
  if (!interior) return H(z);
  return Math.min(H(z), CUT + 0.25);
}

function PinSet({ devices, shape, size, sys, pal, interior }: { devices: DeviceDef[]; shape: Shape; size: number; sys: SystemView; pal: Palette3D; interior: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const last = useRef(0);
  const geo = useMemo(() => {
    if (shape === "dot") return new THREE.SphereGeometry(1, 12, 8);
    if (shape === "tile") return new THREE.BoxGeometry(1, 0.08, 1);
    return new THREE.BoxGeometry(1, 1, 1);
  }, [shape]);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m || clock.elapsedTime - last.current < 0.12) return;
    last.current = clock.elapsedTime;
    const st = useView.getState();
    const selId = st.selection?.kind === "device" ? st.selection.id : null;
    const hovId = st.hover?.kind === "device" ? st.hover.id : null;
    devices.forEach((d, i) => {
      const sc = (d.id === selId ? 1.9 : d.id === hovId ? 1.45 : 1) * size;
      tmpV.set(X(d.pos![0]), pinY(d, interior), Z(d.pos![1]));
      tmpS.set(sc, shape === "tile" ? 1 : sc, sc);
      tmpM.compose(tmpV, tmpQ, tmpS);
      m.setMatrixAt(i, tmpM);
      const [c, k] = sys === "overview" ? alarmColor(d, pal, clock.elapsedTime) : deviceColor(d, pal, clock.elapsedTime);
      tmpC.set(d.id === selId ? pal.accent : c).multiplyScalar(k);
      m.setColorAt(i, tmpC);
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    if (blinked) markMotion(10); // a square-wave blink needs a few frames a second, not a smooth 30
    blinked = false;
  });
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const d = devices[e.instanceId ?? -1];
    if (d) useView.getState().setHover({ kind: "device", id: d.id, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
  };
  const onOut = () => { if (useView.getState().hover?.kind === "device") useView.getState().setHover(null); };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > 6) return;
    const d = devices[e.instanceId ?? -1];
    if (d) useView.getState().selectDevice(d.id, d.floor, d.room);
  };
  if (!devices.length) return null;
  return (
    <instancedMesh ref={ref} args={[geo, undefined, devices.length]} onPointerMove={onMove} onPointerOut={onOut} onClick={onClick} frustumCulled={false}>
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  );
}

function alarmColor(d: DeviceDef, pal: Palette3D, t: number): [string, number] {
  const alarms = useLive.getState().alarms;
  let best: { p: number; un: boolean } | null = null;
  for (const a of Object.values(alarms)) if (a.device === d.id && a.state !== "SHELVED" && (!best || a.priority < best.p)) best = { p: a.priority, un: isUnack(a) };
  if (!best) return [pal.pinNeutral, 1];
  if (best.un) blinked = true;
  return [pal[`p${best.p}` as "p1"], best.un && Math.sin(t * 9) < 0 ? 0.3 : 1];
}

/** Devices for one floor (rendered inside the floor's group): models for fire, HVAC, lighting and PA, pins otherwise. */
export function FloorPins({ floor }: { floor: Exclude<FloorId, "SITE"> | "SITE" }) {
  const reg = useLive((s) => s.registry);
  const sys = useView((s) => s.system);
  const tool = useView((s) => s.tool);
  const mode = useView((s) => s.mode);
  const sel = useView((s) => s.floor);
  const theme = useView((s) => s.theme);
  const quality = useView((s) => s.quality);
  const alarms = useLive((s) => s.alarms);
  const pal = PALETTES[theme];
  const interior = floor === "SITE" ? true : interiorMode(mode, sel);
  const alarmView = sys === "overview" || tool === "alarms";
  const sets = useMemo(() => {
    if (!reg) return [];
    if (alarmView) {
      const ids = new Set(Object.values(alarms).map((a) => a.device));
      const ds = reg.devices.filter((d) => d.floor === floor && d.pos && ids.has(d.id) && !["fa-zone", "pa-zone", "lt-group", "dali-line"].includes(d.kind));
      return [{ devices: ds, shape: "dot" as Shape, size: 0.32 }];
    }
    return (SYS_KINDS[sys] ?? []).map((s) => ({ ...s, devices: reg.devices.filter((d) => d.floor === floor && d.pos && s.kinds.includes(d.kind) && (s.kinds.includes("meter") ? Boolean((d.meta as { db?: boolean })?.db) || d.kind !== "meter" : true) && !(d.kind === "mccb" && !(d.meta as { db?: string })?.db) && !(d.floor !== "SITE" && ["acb", "busbar", "pfi", "inverter"].includes(d.kind))) }));
  }, [reg, sys, alarmView, floor, alarms]);
  const modelSets = useMemo(() => {
    const kinds = MODEL_SYS[sys];
    if (!reg || alarmView || !kinds) return [];
    const by = new Map<ModelKey, DeviceDef[]>();
    for (const d of reg.devices) {
      if (d.floor !== floor || !d.pos || !kinds.includes(d.kind) || (!interior && d.floor !== "SITE")) continue;
      const k = modelOf(d);
      if (!k) continue;
      const list = by.get(k);
      if (list) list.push(d);
      else by.set(k, [d]);
    }
    return [...by.entries()];
  }, [reg, sys, alarmView, floor, interior]);
  const paZone = useMemo(() => new Map((reg?.devices ?? []).filter((d) => d.kind === "pa-zone").map((d) => [d.zone!, d.id])), [reg]);
  const ctx = useMemo(() => ({ pal, paZone }), [pal, paZone]);
  // fans turn in the floor view only, and not on the low or control-room quality settings
  const motion = interior && floor !== "SITE" && quality !== "low" && quality !== "control";
  // pins are only meaningful when the floor is cut open (or for roof / site equipment)
  if (!interior && floor !== "RF" && floor !== "SITE") return null;
  return (
    <group>
      {sets.map((s, i) => (
        <PinSet key={`${sys}-${i}-${s.devices.length}`} devices={s.devices.filter((d) => interior || d.floor === "SITE" || d.kind === "tank")} shape={s.shape} size={s.size} sys={sys} pal={pal} interior={interior} />
      ))}
      {modelSets.map(([k, ds]) => (
        <ModelSet key={`${sys}-${k}-${ds.length}-${interior ? 1 : 0}`} model={k} devices={ds} pal={pal} dark={theme === "dark"} interior={interior} motion={motion} ctx={ctx} />
      ))}
      {sys === "hvac" && <HvacPlant floor={floor} pal={pal} dark={theme === "dark"} motion={motion} />}
      {sys === "water" && (interior || floor === "SITE") && <WaterPlant floor={floor} pal={pal} />}
      {sys === "pa" && <Ripples floor={floor} pal={pal} dark={theme === "dark"} />}
      {(sys === "fire" || sys === "overview") && <Smoke floor={floor} />}
    </group>
  );
}

/** expanding rings over speakers in zones that are broadcasting (thin, fading, in both themes) */
function Ripples({ floor, pal, dark }: { floor: FloorId; pal: Palette3D; dark: boolean }) {
  const reg = useLive((s) => s.registry);
  const ref = useRef<THREE.InstancedMesh>(null);
  const spk = useMemo(() => (reg?.devices ?? []).filter((d) => d.kind === "speaker" && d.floor === floor && d.pos), [reg, floor]);
  const zoneDev = useMemo(() => new Map((reg?.devices ?? []).filter((d) => d.kind === "pa-zone").map((d) => [d.zone!, d.id])), [reg]);
  const set = useMemo(() => {
    const geo = new THREE.RingGeometry(0.95, 1, 48);
    geo.rotateX(-Math.PI / 2);
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, spk.length)), 1);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("fxAlpha", alpha);
    return { geo, alpha, mat: fxMaterial(dark) };
  }, [spk.length, dark]);
  useEffect(() => () => { set.geo.dispose(); set.mat.dispose(); }, [set]);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    for (let i = 0; i < spk.length; i++) m.setColorAt(i, tmpC.set(pal.accent));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [set, spk.length, pal]);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const t = clock.elapsedTime;
    spk.forEach((d, i) => {
      const st = tags.str(`${zoneDev.get(d.zone!)}.state`);
      const on = st === "message" || st === "live" || st === "alert";
      if (on) markMotion(30);
      const ph = (t * 0.9 + i * 0.37) % 1;
      const r = on ? 0.3 + ph * 3.2 : 0.0001;
      // a horn stands on its pole; ceiling speakers sit above the cut walls
      const y = d.floor === "SITE" ? H(d.pos![2] ?? 14) : CUT + 0.25;
      tmpV.set(X(d.pos![0]), y, Z(d.pos![1]));
      tmpS.set(r, 1, r);
      tmpM.compose(tmpV, tmpQ, tmpS);
      m.setMatrixAt(i, tmpM);
      m.setColorAt(i, tmpC.set(st === "alert" ? pal.p2 : pal.accent));
      set.alpha.setX(i, on ? (1 - ph) * 0.75 : 0);
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    set.alpha.needsUpdate = true;
  });
  if (!spk.length) return null;
  return <instancedMesh ref={ref} args={[set.geo, set.mat, spk.length]} frustumCulled={false} raycast={() => null} renderOrder={2} />;
}

/** rising smoke puffs over detectors in pre-alarm / alarm */
function Smoke({ floor }: { floor: FloorId }) {
  const reg = useLive((s) => s.registry);
  const pal = PALETTES[useView((s) => s.theme)];
  const ref = useRef<THREE.InstancedMesh>(null);
  const dets = useMemo(() => (reg?.devices ?? []).filter((d) => (d.kind === "smoke" || d.kind === "heat") && d.floor === floor && d.pos), [reg, floor]);
  const N = 14;
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const t = clock.elapsedTime;
    let k = 0;
    for (const d of dets) {
      const v = d.kind === "smoke" ? tags.num(`${d.id}.value`) : (tags.num(`${d.id}.value`) - 30) / 6;
      const s = tags.str(`${d.id}.state`);
      const strength = s === "alarm" || s === "prealarm" ? Math.min(1, v / 5) : 0;
      if (strength <= 0) continue;
      markMotion(30);
      for (let j = 0; j < N && k < 280; j++, k++) {
        const ph = (t * 0.18 + j / N) % 1;
        const ang = j * 2.4;
        tmpV.set(X(d.pos![0]) + Math.cos(ang) * ph * 1.6, 0.3 + ph * 2.6, Z(d.pos![1]) + Math.sin(ang) * ph * 1.6);
        const r = (0.25 + ph * 0.9) * strength;
        tmpS.set(r, r, r);
        tmpM.compose(tmpV, tmpQ, tmpS);
        m.setMatrixAt(k, tmpM);
      }
    }
    for (; k < 280; k++) { tmpS.set(0, 0, 0); tmpM.compose(tmpV, tmpQ, tmpS); m.setMatrixAt(k, tmpM); }
    m.instanceMatrix.needsUpdate = true;
  });
  if (!dets.length) return null;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, 280]} frustumCulled={false} raycast={() => null}>
      <icosahedronGeometry args={[1, 1]} />
      <meshStandardMaterial color={pal.smoke} transparent opacity={0.28} depthWrite={false} roughness={1} />
    </instancedMesh>
  );
}
