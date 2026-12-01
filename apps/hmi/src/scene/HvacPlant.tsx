"use client";
// The HVAC plant as models in the building (HVAC view): the five AHUs in their plant rooms, drawn to their size and
// direction from the drawings, and the six condensing units on the roof deck.
// An AHU shows what it is doing on a slim band over its coil (cooling blue, heating rose, fan only grey, dark when
// off) and turns its fans while running; a trip or an airflow failure lights a strip along its top in orange, lost
// cooling in amber, and a fire stop blinks it red. A condensing unit turns its fans while running, with a slim cooling
// band, and shows a fault in orange. Fans turn only in the floor view (`motion`), through markMotion.
// Click selects the unit; double-click opens an AHU in the AHU 3D view.
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { DeviceDef, FloorId } from "@bms/shared";
import { FT } from "@bms/shared";
import { useLive } from "@/data/live";
import { tags } from "@/data/tags";
import { useView } from "@/state/view";
import { openAhu3d } from "@/systems/hvac";
import { markMotion } from "./frames";
import { X, Z } from "./geo";
import { blades, box, merge, moved, torus } from "./models/kit";
import type { Palette3D } from "./palette";

type Size = [number, number, number];
const PI = Math.PI;
const handlers = (d: DeviceDef, ahu: boolean) => ({
  onPointerMove: (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); useView.getState().setHover({ kind: "device", id: d.id, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY }); },
  onPointerOut: () => { if (useView.getState().hover?.kind === "device") useView.getState().setHover(null); },
  onClick: (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); if (e.delta > 6) return; useView.getState().selectDevice(d.id, d.floor, d.room); },
  onDoubleClick: (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); if (ahu) openAhu3d(d); },
});

/** an AHU's mode while it runs: the colour of its coil band */
function ahuMode(id: string, pal: Palette3D): string {
  if (tags.str(`${id}.status`) !== "run") return pal.devOff;
  if (tags.num(`${id}.heater`) > 1) return pal.heat;
  return tags.str(`${id}.cool`) === "cooling" ? pal.cool : pal.fanMode;
}
/** the alarm strip along an AHU's top: [colour, blinks], or null in a normal state */
function ahuAlarm(id: string, pal: Palette3D): [string, boolean] | null {
  const s = tags.str(`${id}.status`);
  if (s === "fire-stop") return [pal.p1, true];
  if (s === "fault" || tags.str(`${id}.flow`) === "no-flow") return [pal.p2, false];
  if (tags.str(`${id}.cool`) === "no-cooling") return [pal.p3, false];
  return null;
}

function useMats(pal: Palette3D, dark: boolean) {
  const mats = useMemo(() => ({
    // lighter than the walls in either theme, so the unit reads as equipment in its room
    body: new THREE.MeshStandardMaterial({ color: dark ? "#8b939d" : "#c4c8cd", roughness: 0.75 }),
    band: new THREE.MeshStandardMaterial({ color: dark ? "#a49e90" : "#d9d1bf", roughness: 0.9 }),
    coil: new THREE.MeshStandardMaterial({ color: dark ? "#aab3bd" : "#9aa2ab", roughness: 0.4, metalness: 0.5 }),
    duct: new THREE.MeshStandardMaterial({ color: dark ? "#9ba3ad" : "#d5d9de", roughness: 0.5, metalness: 0.35 }),
    dark: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.85 }),
    blade: new THREE.MeshStandardMaterial({ color: dark ? "#c9ced5" : "#70767d", roughness: 0.5, metalness: 0.3 }),
    mode: new THREE.MeshBasicMaterial({ color: pal.devOff, toneMapped: false }),
    alarm: new THREE.MeshBasicMaterial({ color: pal.p2, toneMapped: false }),
  }), [pal, dark]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  return mats;
}

function Ahu({ d, pal, dark, selected, motion }: { d: DeviceDef; pal: Palette3D; dark: boolean; selected: boolean; motion: boolean }) {
  const m = (d.meta ?? {}) as { size?: Size; axis?: "x" | "y"; heater?: boolean };
  const [lf, wf, hf] = m.size ?? [16, 5, 6];
  const L = lf * FT, W = wf * FT, Hh = hf * FT;
  const mats = useMats(pal, dark);
  // the air enters at the low end of the axis: fresh-air louvre and return duct, mixing box, filters, coil, then the
  // fan (round openings on both sides) and the supply duct at the high end
  const at = (f: number) => -L / 2 + f * L;
  const coilW = (m.heater ? 0.14 : 0.07) * L, coilX = at(m.heater ? 0.44 : 0.41);
  const r = Hh * 0.32;
  const geo = useMemo(() => ({
    edges: new THREE.EdgesGeometry(new THREE.BoxGeometry(L + 0.06, Hh + 0.06, W + 0.06)),
    louvre: merge(...[0.2, 0.32, 0.44, 0.56].map((y) => box(0.03, 0.025, W * 0.6, { at: [-L / 2 - 0.02, Hh * y + 0.1, 0], rot: [0, 0, 0.6] }))),
    blades: merge(...blades(6, r * 0.88, r * 0.34, 0.015)),
    guard: torus(r, 0.018),
  }), [L, Hh, W, r]);
  useEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo]);
  const fans = useRef<(THREE.Mesh | null)[]>([]);
  const strip = useRef<THREE.Mesh>(null);
  const last = useRef(0);
  const prev = useRef(0);
  const speed = useRef(0);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const dt = Math.min(0.25, Math.max(0, t - prev.current));
    prev.current = t;
    if (t - last.current >= 0.12) {
      last.current = t;
      mats.mode.color.set(ahuMode(d.id, pal));
      const a = ahuAlarm(d.id, pal);
      if (strip.current) strip.current.visible = Boolean(a) || selected;
      if (selected && !a) mats.alarm.color.set(pal.accent);
      else if (a) {
        mats.alarm.color.set(a[1] && Math.sin(t * 9) < 0 ? pal.devOff : a[0]);
        if (a[1]) markMotion(10);
      }
      speed.current = tags.str(`${d.id}.status`) === "run" ? 0.25 + 0.6 * Math.max(0, Math.min(1, tags.num(`${d.id}.fan`) / 100)) : 0;
    }
    if (motion && speed.current > 0) {
      for (const f of fans.current) if (f) f.rotation.z += dt * speed.current * PI * 2;
      markMotion(12);
    }
  });
  const pos = d.pos ?? [0, 0, 0];
  return (
    <group position={[X(pos[0]), 0, Z(pos[1])]} rotation={[0, m.axis === "y" ? PI / 2 : 0, 0]} {...handlers(d, true)}>
      <mesh position={[0, Hh / 2, 0]} castShadow receiveShadow material={mats.body}><boxGeometry args={[L, Hh, W]} /></mesh>
      {/* filter sections and the coil */}
      <mesh position={[at(0.205), Hh / 2, 0]} material={mats.band}><boxGeometry args={[0.06 * L, Hh + 0.02, W + 0.02]} /></mesh>
      <mesh position={[at(0.3), Hh / 2, 0]} material={mats.band}><boxGeometry args={[0.1 * L, Hh + 0.02, W + 0.02]} /></mesh>
      <mesh position={[coilX, Hh / 2, 0]} material={mats.coil}><boxGeometry args={[coilW, Hh + 0.02, W + 0.02]} /></mesh>
      {/* the mode band over the coil */}
      <mesh position={[coilX, Hh + 0.045, 0]} material={mats.mode}><boxGeometry args={[coilW + 0.02, 0.05, W * 0.5]} /></mesh>
      {/* return duct over the mixing box, supply duct at the discharge, fresh-air louvre at the intake */}
      <mesh position={[at(0.07), Hh + 0.26, 0]} castShadow material={mats.duct}><boxGeometry args={[Math.min(0.11 * L, W * 0.6), 0.52, W * 0.5]} /></mesh>
      <mesh position={[at(0.93), Hh + 0.3, 0]} castShadow material={mats.duct}><boxGeometry args={[Math.min(0.1 * L, W * 0.6), 0.6, W * 0.55]} /></mesh>
      <mesh position={[-L / 2 - 0.006, Hh * 0.4, 0]} material={mats.dark}><boxGeometry args={[0.012, Hh * 0.5, W * 0.62]} /></mesh>
      <mesh geometry={geo.louvre} material={mats.body} />
      {/* the fan: a round opening on each side with the impeller turning in it */}
      {[1, -1].map((side, i) => (
        <group key={side} position={[at(0.7), Hh * 0.48, (side * (W + 0.02)) / 2]} rotation={[0, side < 0 ? PI : 0, 0]}>
          <mesh rotation={[PI / 2, 0, 0]} position={[0, 0, 0.005]} material={mats.dark}><cylinderGeometry args={[r, r, 0.02, 32]} /></mesh>
          <mesh geometry={geo.guard} position={[0, 0, 0.03]} material={mats.duct} />
          <mesh ref={(el) => { fans.current[i] = el; }} geometry={geo.blades} position={[0, 0, 0.025]} material={mats.blade} />
        </group>
      ))}
      {/* the alarm strip (or the selection accent) along the top */}
      <mesh ref={strip} visible={false} position={[0, Hh + 0.03, W / 2 - 0.12]} material={mats.alarm}><boxGeometry args={[L * 0.96, 0.05, 0.14]} /></mesh>
      {selected && <lineSegments geometry={geo.edges} position={[0, Hh / 2, 0]}><lineBasicMaterial color={pal.accent} /></lineSegments>}
    </group>
  );
}

function CondensingUnit({ d, pal, dark, selected, motion }: { d: DeviceDef; pal: Palette3D; dark: boolean; selected: boolean; motion: boolean }) {
  const m = (d.meta ?? {}) as { size?: Size };
  const [xf, yf, hf] = m.size ?? [3.8, 12, 4.5];
  const w = xf * FT, l = yf * FT, h = hf * FT;
  const mats = useMats(pal, dark);
  const along = w >= l; // the fans sit along the long side
  const r = Math.min(w, l) * 0.38;
  const geo = useMemo(() => {
    // condenser coil fins: thin slats down the two long faces
    const n = 14, slats: THREE.BufferGeometry[] = [];
    for (let i = 0; i < n; i++) {
      const f = -0.45 + (0.9 * i) / (n - 1);
      for (const side of [1, -1])
        slats.push(along ? box(0.025, h * 0.62, 0.012, { at: [f * w, h * 0.42, (side * l) / 2 + side * 0.006] }) : box(0.012, h * 0.62, 0.025, { at: [(side * w) / 2 + side * 0.006, h * 0.42, f * l] }));
    }
    return {
      fins: merge(...slats),
      blades: moved(merge(...blades(4, r * 0.9, r * 0.32, 0.015)), { rot: [-PI / 2, 0, 0] }),
      guard: torus(r, 0.016, { rot: [PI / 2, 0, 0] }),
      edges: new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.06, h + 0.06, l + 0.06)),
    };
  }, [w, l, h, r, along]);
  useEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo]);
  const fans = useRef<(THREE.Mesh | null)[]>([]);
  const last = useRef(0);
  const prev = useRef(0);
  const run = useRef(false);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const dt = Math.min(0.25, Math.max(0, t - prev.current));
    prev.current = t;
    if (t - last.current >= 0.12) {
      last.current = t;
      const s = tags.str(`${d.id}.status`);
      run.current = s === "run";
      mats.mode.color.set(selected ? pal.accent : s === "fault" ? pal.p2 : s === "run" ? pal.cool : pal.devOff);
    }
    if (motion && run.current) {
      for (const f of fans.current) if (f) f.rotation.y += dt * 0.9 * PI * 2;
      markMotion(12);
    }
  });
  const pos = d.pos ?? [0, 0, 0];
  return (
    <group position={[X(pos[0]), 0, Z(pos[1])]} {...handlers(d, false)}>
      <mesh position={[0, h / 2, 0]} castShadow receiveShadow material={mats.body}><boxGeometry args={[w, h, l]} /></mesh>
      <mesh geometry={geo.fins} material={mats.dark} />
      {/* the two condenser fans on top: opening, guard ring, blades */}
      {[-1, 1].map((k, i) => {
        const p: [number, number, number] = along ? [(k * w) / 4, h, 0] : [0, h, (k * l) / 4];
        return (
          <group key={k} position={p}>
            <mesh position={[0, 0.006, 0]} material={mats.dark}><cylinderGeometry args={[r, r, 0.012, 28]} /></mesh>
            <mesh geometry={geo.guard} position={[0, 0.05, 0]} material={mats.duct} />
            <mesh ref={(el) => { fans.current[i] = el; }} geometry={geo.blades} position={[0, 0.03, 0]} material={mats.blade} />
          </group>
        );
      })}
      {/* slim state band along one top edge: cooling while it runs, orange on a fault */}
      {along
        ? <mesh position={[0, h + 0.02, l / 2 - 0.06]} material={mats.mode}><boxGeometry args={[w * 0.9, 0.04, 0.08]} /></mesh>
        : <mesh position={[w / 2 - 0.06, h + 0.02, 0]} material={mats.mode}><boxGeometry args={[0.08, 0.04, l * 0.9]} /></mesh>}
      {selected && <lineSegments geometry={geo.edges} position={[0, h / 2, 0]}><lineBasicMaterial color={pal.accent} /></lineSegments>}
    </group>
  );
}

/** AHUs and condensing units on one floor (rendered inside the floor's group, so they follow explode and cut) */
export function HvacPlant({ floor, pal, dark, motion }: { floor: FloorId; pal: Palette3D; dark: boolean; motion: boolean }) {
  const reg = useLive((s) => s.registry);
  const sel = useView((s) => (s.selection?.kind === "device" ? s.selection.id : null));
  const units = useMemo(() => (reg?.devices ?? []).filter((d) => d.floor === floor && d.pos && (d.kind === "ahu" || d.kind === "cu")), [reg, floor]);
  if (!units.length) return null;
  return (
    <group>
      {units.map((d) => (d.kind === "ahu"
        ? <Ahu key={d.id} d={d} pal={pal} dark={dark} selected={d.id === sel} motion={motion} />
        : <CondensingUnit key={d.id} d={d} pal={pal} dark={dark} selected={d.id === sel} motion={motion} />))}
    </group>
  );
}
