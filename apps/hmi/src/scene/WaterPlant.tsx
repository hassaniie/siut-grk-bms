"use client";
// The water plant as models (Water view): the two underground tanks in a cut-away pit under the support block's
// warehouses, the overhead tank on the penthouse roof with see-through sectional panels, each holding its live water
// level with the HH and LL level switches marked on its walls, and the pumps, valves, flow meters and pressure
// transmitter as small models where they are installed (no pins).
// Water is the water colour (physical meaning); a tripped level switch, a pump fault or a valve fault is the only other
// colour. The surface moves only while the level is changing, and not on the low or control-room quality settings.
import { Html } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { DeviceDef, FloorId } from "@bms/shared";
import { BUILDING, FLOORS } from "@/data/building";
import { useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { cx } from "@/ui";
import { CUT, ELEV, floorAnim } from "./floorState";
import { markMotion } from "./frames";
import { H, X, Z } from "./geo";
import { labelPortal } from "./Labels";
import { blades, box, cyl, merge, moved, torus } from "./models/kit";
import type { Palette3D } from "./palette";

const SF = BUILDING.siteFeatures;
const PI = Math.PI;
/** the level scale runs to 120 % (overflow); 100 % is the working top water level */
const FULL = 120;
const HH = 108;
const LL = 10;

/** the tank devices behind the drawn tanks */
export const TANK_DEVICE: Record<string, string> = { "UGT-1": "SITE.WH1.WT.UGT1", "UGT-2": "SITE.WH2.WT.UGT2", OHWT: "RF.BMW.WT.OHWT" };
/** the cut-away pit around both underground tanks (ft) */
export const UG_PIT: [number, number, number, number] = [27, 108.8, 78.5, 147.2];
/** warehouse rooms over the underground tanks: their floor tiles give way to the pit in the Water view */
export const UG_ROOMS = new Set(["SUP-WH1", "SUP-WH2"]);
const UG_DEPTH = Math.max(...SF.ugTanks.map((t) => t.depth));

export const pick = (id: string, floor: FloorId) => ({
  onPointerMove: (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); useView.getState().setHover({ kind: "device", id, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY }); },
  onPointerOut: () => { if (useView.getState().hover?.kind === "device") useView.getState().setHover(null); },
  onClick: (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); if (e.delta > 6) return; useView.getState().selectDevice(id, floor); },
});
export const useSelected = (id: string) => useView((s) => s.selection?.kind === "device" && s.selection.id === id);
export const useMotionOk = () => useView((s) => s.quality !== "low" && s.quality !== "control");

// ---------------------------------------------------------------- water inside a tank
/** the water body (inner floor at y = 0), the level-switch marks on its side walls, and a surface that moves while the
 * level changes */
function TankWater({ id, w, h, l, pal, opacity = 0.78 }: { id: string; w: number; h: number; l: number; pal: Palette3D; opacity?: number }) {
  const motionOk = useMotionOk();
  const water = useRef<THREE.Mesh>(null);
  const surface = useRef<THREE.Mesh>(null);
  const mats = useMemo(() => ({
    water: new THREE.MeshStandardMaterial({ color: pal.water, emissive: pal.water, emissiveIntensity: 0.18, roughness: 0.3, transparent: true, opacity, depthWrite: false }),
    surface: new THREE.MeshBasicMaterial({ color: pal.water, transparent: true, opacity: opacity * 0.64, depthWrite: false, toneMapped: false }),
    hh: new THREE.MeshBasicMaterial({ color: pal.ink, transparent: true, opacity: 0.4 }),
    ll: new THREE.MeshBasicMaterial({ color: pal.ink, transparent: true, opacity: 0.4 }),
  }), [pal, opacity]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  const last = useRef(0);
  const moving = useRef(false);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    if (t - last.current >= 0.25) {
      last.current = t;
      const f = Math.max(0.004, Math.min(FULL, tags.num(`${id}.level`)) / FULL);
      if (water.current) { water.current.scale.y = h * f; water.current.position.y = (h * f) / 2; }
      if (surface.current) surface.current.position.y = h * f + 0.004;
      moving.current = Math.abs(tags.num(`${id}.inflow`) - tags.num(`${id}.outflow`)) > 0.5;
      const sw = (m: THREE.MeshBasicMaterial, on: boolean) => { m.color.set(on ? pal.p2 : pal.ink); m.opacity = on ? 1 : 0.4; };
      sw(mats.hh, tags.bool(`${id}.lshh`));
      sw(mats.ll, tags.bool(`${id}.lsll`));
    }
    const rest = opacity * 0.64;
    if (motionOk && moving.current) {
      mats.surface.opacity = rest * (0.84 + 0.28 * (0.5 + 0.5 * Math.sin(t * 2.4)));
      markMotion(10);
    } else mats.surface.opacity = rest;
  });
  const mark = (frac: number, m: THREE.Material) => (
    <>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * (w / 2 - 0.02), h * frac, l * 0.15]} material={m} raycast={() => null}><boxGeometry args={[0.05, 0.05, l * 0.6]} /></mesh>
      ))}
    </>
  );
  return (
    <group>
      <mesh ref={water} material={mats.water} raycast={() => null}><boxGeometry args={[w, 1, l]} /></mesh>
      <mesh ref={surface} rotation={[-PI / 2, 0, 0]} material={mats.surface} raycast={() => null}><planeGeometry args={[w, l]} /></mesh>
      {mark(HH / FULL, mats.hh)}
      {mark(LL / FULL, mats.ll)}
    </group>
  );
}

// ---------------------------------------------------------------- underground tanks
/** the soil pit and both concrete tanks, cut away: open at the top (a slab strip with manholes stays at the far end)
 * and see-through on the near side, so the water level reads from the usual viewing angle */
export function UgTanks({ pal }: { pal: Palette3D }) {
  const mats = useMemo(() => ({
    soil: new THREE.MeshStandardMaterial({ color: pal.soil, roughness: 1 }),
    soilNear: new THREE.MeshStandardMaterial({ color: pal.soil, roughness: 1, transparent: true, opacity: 0.3, depthWrite: false }),
    concrete: new THREE.MeshStandardMaterial({ color: pal.wall, roughness: 0.9 }),
    concreteNear: new THREE.MeshStandardMaterial({ color: pal.wall, roughness: 0.9, transparent: true, opacity: 0.28, depthWrite: false }),
    dark: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.8 }),
  }), [pal]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  const [x0, y0, x1, y1] = UG_PIT;
  const D = H(UG_DEPTH + 1.5);
  const W = H(x1 - x0), L = H(y1 - y0), t = 0.12;
  return (
    <group>
      <group position={[X((x0 + x1) / 2), 0, Z((y0 + y1) / 2)]}>
        {/* pit: soil faces and floor; the near face (south, +z) is see-through */}
        <mesh position={[0, -D, 0]} material={mats.soil} receiveShadow><boxGeometry args={[W, t, L]} /></mesh>
        <mesh position={[0, -D / 2, -L / 2]} material={mats.soil}><boxGeometry args={[W, D, t]} /></mesh>
        <mesh position={[-W / 2, -D / 2, 0]} material={mats.soil}><boxGeometry args={[t, D, L]} /></mesh>
        <mesh position={[W / 2, -D / 2, 0]} material={mats.soil}><boxGeometry args={[t, D, L]} /></mesh>
        <mesh position={[0, -D / 2, L / 2]} material={mats.soilNear} renderOrder={1}><boxGeometry args={[W, D, t]} /></mesh>
      </group>
      {SF.ugTanks.map((tk) => <UgTank key={tk.id} id={TANK_DEVICE[tk.id]} r={tk.rect} depth={tk.depth} pal={pal} mats={mats} />)}
    </group>
  );
}

function UgTank({ id, r, depth, pal, mats }: { id: string; r: [number, number, number, number]; depth: number; pal: Palette3D; mats: Record<"concrete" | "concreteNear" | "dark", THREE.Material> }) {
  const selected = useSelected(id);
  const W = H(r[2] - r[0]), L = H(r[3] - r[1]), D = H(depth), tw = H(1);
  const iw = W - 2 * tw, il = L - 2 * tw, ih = D - tw;
  const slabL = L * 0.28;
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(W + 0.08, D + 0.08, L + 0.08)), [W, D, L]);
  useEffect(() => () => edges.dispose(), [edges]);
  return (
    <group position={[X((r[0] + r[2]) / 2), 0, Z((r[1] + r[3]) / 2)]} {...pick(id, "SITE")}>
      {/* base, far and side walls in concrete; the near wall see-through */}
      <mesh position={[0, -D + tw / 2, 0]} material={mats.concrete} receiveShadow><boxGeometry args={[W, tw, L]} /></mesh>
      <mesh position={[0, -D / 2, -L / 2 + tw / 2]} material={mats.concrete}><boxGeometry args={[W, D, tw]} /></mesh>
      <mesh position={[-W / 2 + tw / 2, -D / 2, 0]} material={mats.concrete}><boxGeometry args={[tw, D, L]} /></mesh>
      <mesh position={[W / 2 - tw / 2, -D / 2, 0]} material={mats.concrete}><boxGeometry args={[tw, D, L]} /></mesh>
      <mesh position={[0, -D / 2, L / 2 - tw / 2]} material={mats.concreteNear} renderOrder={1}><boxGeometry args={[W, D, tw]} /></mesh>
      {/* the cover slab, cut back to a strip at the far end, with two manholes */}
      <mesh position={[0, -tw * 0.4, -L / 2 + slabL / 2]} material={mats.concrete} castShadow receiveShadow><boxGeometry args={[W, tw * 0.8, slabL]} /></mesh>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * W * 0.22, 0.02, -L / 2 + slabL / 2]} material={mats.dark}><cylinderGeometry args={[0.45, 0.45, 0.05, 24]} /></mesh>
      ))}
      <group position={[0, -D + tw, 0]}>
        <TankWater id={id} w={iw} h={ih} l={il} pal={pal} />
      </group>
      {selected && <lineSegments geometry={edges} position={[0, -D / 2, 0]}><lineBasicMaterial color={pal.accent} /></lineSegments>}
    </group>
  );
}

// ---------------------------------------------------------------- overhead tank
/** the roof tank as a sectional panel tank on steel skids (Water view): see-through walls with the panel joints drawn,
 * holding its live level. `base` is the roof it stands on (the penthouse roof, or its cut walls in the floor views). */
export function RoofTank({ rect, height, base, pal, cut = false }: { rect: [number, number, number, number]; height: number; base: number; pal: Palette3D; cut?: boolean }) {
  const id = TANK_DEVICE.OHWT;
  const selected = useSelected(id);
  const W = H(rect[2] - rect[0]), L = H(rect[3] - rect[1]), Ht = H(height), skid = 0.18;
  const geo = useMemo(() => {
    // panel joints every metre on the four walls and the roof
    const pts: number[] = [];
    const seg = (a: number[], b: number[]) => pts.push(...a, ...b);
    const xs = Math.max(1, Math.round(W)), zs = Math.max(1, Math.round(L)), ys = Math.max(1, Math.round(Ht));
    for (let i = 0; i <= xs; i++) { const x = -W / 2 + (W * i) / xs; seg([x, 0, L / 2], [x, Ht, L / 2]); seg([x, 0, -L / 2], [x, Ht, -L / 2]); seg([x, Ht, -L / 2], [x, Ht, L / 2]); }
    for (let i = 0; i <= zs; i++) { const z = -L / 2 + (L * i) / zs; seg([W / 2, 0, z], [W / 2, Ht, z]); seg([-W / 2, 0, z], [-W / 2, Ht, z]); seg([-W / 2, Ht, z], [W / 2, Ht, z]); }
    for (let j = 0; j <= ys; j++) {
      const y = (Ht * j) / ys;
      seg([-W / 2, y, L / 2], [W / 2, y, L / 2]); seg([-W / 2, y, -L / 2], [W / 2, y, -L / 2]);
      seg([W / 2, y, -L / 2], [W / 2, y, L / 2]); seg([-W / 2, y, -L / 2], [-W / 2, y, L / 2]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return { joints: g, edges: new THREE.EdgesGeometry(new THREE.BoxGeometry(W + 0.1, Ht + 0.1, L + 0.1)) };
  }, [W, L, Ht]);
  useEffect(() => () => { geo.joints.dispose(); geo.edges.dispose(); }, [geo]);
  const mats = useMemo(() => ({
    shell: new THREE.MeshStandardMaterial({ color: pal.equip, roughness: 0.6, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
    joints: new THREE.LineBasicMaterial({ color: pal.ink, transparent: true, opacity: 0.32 }),
    skid: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.7 }),
  }), [pal]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  return (
    <group position={[X((rect[0] + rect[2]) / 2), base, Z((rect[1] + rect[3]) / 2)]} {...pick(id, "RF")}>
      {/* steel skids under the tank */}
      {[-0.4, 0, 0.4].map((k) => (
        <mesh key={k} position={[k * W, skid / 2, 0]} material={mats.skid} castShadow><boxGeometry args={[0.2, skid, L * 0.98]} /></mesh>
      ))}
      <group position={[0, skid, 0]}>
        <mesh position={[0, Ht / 2, 0]} material={mats.shell} renderOrder={2}><boxGeometry args={[W, Ht, L]} /></mesh>
        <lineSegments geometry={geo.joints} material={mats.joints} raycast={() => null} />
        <group position={[0, 0.03, 0]}>
          {/* lighter in the floor views, so the workshop under the tank (its outlet valve and meters) shows through */}
          <TankWater id={id} w={W - 0.08} h={Ht - 0.06} l={L - 0.08} pal={pal} opacity={cut ? 0.45 : 0.78} />
        </group>
        {selected && <lineSegments geometry={geo.edges} position={[0, Ht / 2, 0]}><lineBasicMaterial color={pal.accent} /></lineSegments>}
      </group>
    </group>
  );
}

// ---------------------------------------------------------------- pumps, valves, meters
/** the water equipment on one floor (inside the floor's group, so it follows explode and cut) */
export function WaterPlant({ floor, pal }: { floor: FloorId; pal: Palette3D }) {
  const reg = useLive((s) => s.registry);
  const devices = useMemo(() => (reg?.devices ?? []).filter((d) => d.floor === floor && d.pos && ["pump", "valve", "flowmeter", "ptx", "ro"].includes(d.kind)), [reg, floor]);
  const mats = useMemo(() => ({
    body: new THREE.MeshStandardMaterial({ color: pal.dev, roughness: 0.6 }),
    dark: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.7 }),
    pipe: new THREE.MeshStandardMaterial({ color: pal.plantDuct, roughness: 0.45, metalness: 0.35 }),
    blade: new THREE.MeshStandardMaterial({ color: pal.plantBlade, roughness: 0.5, metalness: 0.3 }),
  }), [pal]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  if (!devices.length) return null;
  return (
    <group>
      {/* the RF plant is drawn in the cut views only, where the tank sits on the cut walls */}
      {floor === "RF" && <SupplyPipe pal={pal} base={CUT} />}
      {devices.map((d) => {
        const p = d.pos!;
        const at: [number, number, number] = [X(p[0]), 0, Z(p[1])];
        const props = { d, pal, mats };
        return (
          // symbol size, as the other device models: pumps 1.8× and turned north-south (the duty and standby pumps stand
          // side by side), inline devices 1.4×
          <group key={d.id} position={at} rotation={[0, d.kind === "pump" ? PI / 2 : 0, 0]} scale={d.kind === "pump" ? 1.8 : d.kind === "ro" ? 1 : 1.4} {...pick(d.id, d.floor)}>
            {d.kind === "pump" ? <Pump {...props} /> : d.kind === "valve" ? <Valve {...props} /> : d.kind === "flowmeter" ? <FlowMeter {...props} /> : d.kind === "ro" ? <RoSkid {...props} /> : <PressureTx {...props} />}
          </group>
        );
      })}
    </group>
  );
}

type Mats = { body: THREE.Material; dark: THREE.Material; pipe: THREE.Material; blade: THREE.Material };
type PartProps = { d: DeviceDef; pal: Palette3D; mats: Mats };
const PIPE_Y = 0.45;

/** a state material, recoloured from tags a few times a second */
export function useStateMat(pal: Palette3D, colour: () => string) {
  const m = useMemo(() => new THREE.MeshBasicMaterial({ color: pal.devOff, toneMapped: false }), [pal]);
  useEffect(() => () => m.dispose(), [m]);
  const last = useRef(0);
  useFrame(({ clock }) => {
    if (clock.elapsedTime - last.current < 0.2) return;
    last.current = clock.elapsedTime;
    m.color.set(colour());
  });
  return m;
}

export function Outline({ id, size, y, pal }: { id: string; size: [number, number, number]; y: number; pal: Palette3D }) {
  const selected = useSelected(id);
  const g = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(...size)), [size]);
  useEffect(() => () => g.dispose(), [g]);
  return selected ? <lineSegments geometry={g} position={[0, y, 0]}><lineBasicMaterial color={pal.accent} /></lineSegments> : null;
}

/** end-suction pump on a base frame: motor with its cooling fan turning while it runs, volute, discharge riser */
function Pump({ d, pal, mats }: PartProps) {
  const motionOk = useMotionOk();
  const fan = useRef<THREE.Mesh>(null);
  const geo = useMemo(() => ({
    base: box(1.3, 0.1, 0.5, { at: [0, 0.05, 0] }),
    motor: merge(cyl(0.17, 0.17, 0.62, { at: [-0.25, 0.32, 0], rot: [0, 0, PI / 2] }), box(0.3, 0.12, 0.3, { at: [-0.25, 0.16, 0] })),
    volute: merge(cyl(0.24, 0.24, 0.16, { at: [0.35, 0.32, 0], rot: [0, 0, PI / 2] }), cyl(0.06, 0.06, 0.2, { at: [0.15, 0.32, 0], rot: [0, 0, PI / 2] })),
    pipe: merge(cyl(0.07, 0.07, 0.5, { at: [0.35, 0.62, 0] }), cyl(0.07, 0.07, 0.3, { at: [0.58, 0.32, 0], rot: [0, 0, PI / 2] })),
    cowl: torus(0.16, 0.02, { at: [-0.58, 0.32, 0], rot: [0, PI / 2, 0] }),
    fan: moved(merge(...blades(5, 0.13, 0.05, 0.01)), { rot: [0, 0, PI / 2] }),
  }), []);
  useEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo]);
  const status = () => tags.str(`${d.id}.status`);
  const band = useStateMat(pal, () => { const s = status(); return s === "fault" || s === "tripped" ? pal.p2 : s === "running" ? pal.water : pal.devOff; });
  const prev = useRef(0);
  useFrame(({ clock }) => {
    const dt = Math.min(0.25, Math.max(0, clock.elapsedTime - prev.current));
    prev.current = clock.elapsedTime;
    if (motionOk && status() === "running" && fan.current) {
      fan.current.rotation.x += dt * 2.2 * PI * 2;
      markMotion(15);
    }
  });
  return (
    <>
      <mesh geometry={geo.base} material={mats.dark} receiveShadow />
      <mesh geometry={geo.motor} material={mats.body} castShadow />
      <mesh geometry={geo.volute} material={mats.pipe} castShadow />
      <mesh geometry={geo.pipe} material={mats.pipe} />
      <mesh geometry={geo.cowl} material={mats.dark} />
      <mesh ref={fan} geometry={geo.fan} position={[-0.6, 0.32, 0]} material={mats.blade} />
      {/* state band along the motor's top: water while it runs, orange on a trip or fault */}
      <mesh position={[-0.25, 0.5, 0]} material={band}><boxGeometry args={[0.5, 0.03, 0.08]} /></mesh>
      <Outline id={d.id} size={[1.4, 0.9, 0.6]} y={0.43} pal={pal} />
    </>
  );
}

/** pipe stub on two stands, used by the inline devices */
function PipeRun({ mats, len = 1 }: { mats: Mats; len?: number }) {
  return (
    <>
      <mesh material={mats.pipe} position={[0, PIPE_Y, 0]} rotation={[0, 0, PI / 2]}><cylinderGeometry args={[0.06, 0.06, len, 16]} /></mesh>
      {[-1, 1].map((s) => <mesh key={s} material={mats.dark} position={[(s * len) / 2.6, PIPE_Y / 2, 0]}><boxGeometry args={[0.05, PIPE_Y, 0.05]} /></mesh>)}
    </>
  );
}

/** butterfly valve: the lever lies along the pipe when open and across it when closed */
function Valve({ d, pal, mats }: PartProps) {
  const lever = useRef<THREE.Group>(null);
  const open = () => tags.str(`${d.id}.status`) === "open" || (tags.str(`${d.id}.status`) === "" && tags.bool(`${d.id}.open`));
  const state = useStateMat(pal, () => (tags.str(`${d.id}.status`) === "fault" ? pal.p3 : open() ? pal.water : pal.devOff));
  useFrame(() => {
    const g = lever.current;
    if (!g) return;
    const target = open() ? 0 : PI / 2;
    const dy = target - g.rotation.y;
    if (Math.abs(dy) > 0.01) { g.rotation.y += dy * 0.2; markMotion(30); } else g.rotation.y = target;
  });
  return (
    <>
      <PipeRun mats={mats} />
      <mesh material={mats.body} position={[0, PIPE_Y, 0]} rotation={[0, 0, PI / 2]} castShadow><cylinderGeometry args={[0.13, 0.13, 0.12, 20]} /></mesh>
      <mesh material={mats.dark} position={[0, PIPE_Y + 0.18, 0]}><cylinderGeometry args={[0.025, 0.025, 0.12, 8]} /></mesh>
      <group ref={lever} position={[0, PIPE_Y + 0.25, 0]}>
        <mesh material={state} position={[0.14, 0, 0]}><boxGeometry args={[0.34, 0.035, 0.06]} /></mesh>
      </group>
      <Outline id={d.id} size={[1.05, 0.75, 0.4]} y={0.37} pal={pal} />
    </>
  );
}

/** magnetic flow meter: a spool in the pipe with its converter on top, lit while water flows */
function FlowMeter({ d, pal, mats }: PartProps) {
  const state = useStateMat(pal, () => (tags.num(`${d.id}.flow`) > 0 ? pal.water : pal.devOff));
  return (
    <>
      <PipeRun mats={mats} />
      <mesh material={mats.body} position={[0, PIPE_Y, 0]} rotation={[0, 0, PI / 2]} castShadow><cylinderGeometry args={[0.12, 0.12, 0.3, 20]} /></mesh>
      <mesh material={mats.body} position={[0, PIPE_Y + 0.2, 0]}><boxGeometry args={[0.18, 0.16, 0.14]} /></mesh>
      <mesh material={state} position={[0, PIPE_Y + 0.2, 0.072]}><boxGeometry args={[0.12, 0.08, 0.005]} /></mesh>
      <Outline id={d.id} size={[1.05, 0.75, 0.4]} y={0.37} pal={pal} />
    </>
  );
}

/** pressure transmitter on a tapping off the pipe, amber when the supply pressure is low */
function PressureTx({ d, pal, mats }: PartProps) {
  const state = useStateMat(pal, () => (tags.num(`${d.id}.bar`) < 1.5 ? pal.p3 : pal.devOff));
  return (
    <>
      <PipeRun mats={mats} len={0.7} />
      <mesh material={mats.pipe} position={[0, PIPE_Y + 0.12, 0]}><cylinderGeometry args={[0.02, 0.02, 0.2, 8]} /></mesh>
      <mesh material={mats.body} position={[0, PIPE_Y + 0.27, 0]} rotation={[PI / 2, 0, 0]} castShadow><cylinderGeometry args={[0.09, 0.09, 0.06, 20]} /></mesh>
      <mesh material={state} position={[0, PIPE_Y + 0.27, 0.032]} rotation={[PI / 2, 0, 0]}><cylinderGeometry args={[0.065, 0.065, 0.005, 20]} /></mesh>
      <Outline id={d.id} size={[0.75, 0.75, 0.3]} y={0.37} pal={pal} />
    </>
  );
}

/** the dialysis RO plant (real size, about 2.6 m): membrane pressure tubes on a rack, the high-pressure pump, the control
 * panel and the product-water tank. The panel screen and a band along the rack carry the plant state (water while it
 * produces, neutral on standby or flush, orange on a fault); the product line runs dots while permeate flows and turns
 * orange when the conductivity is over the dialysis limit (20 µS/cm), the clinically critical alarm. */
function RoSkid({ d, pal, mats }: PartProps) {
  const motionOk = useMotionOk();
  const geo = useMemo(() => {
    const tubes: THREE.BufferGeometry[] = [];
    for (const y of [0.62, 0.9]) for (const z of [-0.18, 0.18]) tubes.push(cyl(0.11, 0.11, 2.1, { at: [0.1, y, z], rot: [0, 0, PI / 2] }));
    const caps: THREE.BufferGeometry[] = [];
    for (const y of [0.62, 0.9]) for (const z of [-0.18, 0.18]) for (const x of [-0.97, 1.17]) caps.push(cyl(0.125, 0.125, 0.06, { at: [x, y, z], rot: [0, 0, PI / 2] }));
    const posts: THREE.BufferGeometry[] = [];
    for (const x of [-0.85, 1.05]) for (const z of [-0.36, 0.36]) posts.push(box(0.05, 1.0, 0.05, { at: [x, 0.55, z] }));
    return {
      base: box(2.7, 0.1, 0.95, { at: [0, 0.05, 0] }),
      tubes: merge(...tubes),
      caps: merge(...caps),
      rack: merge(...posts, box(2.0, 0.04, 0.04, { at: [0.1, 1.05, -0.36] }), box(2.0, 0.04, 0.04, { at: [0.1, 1.05, 0.36] })),
      pump: merge(cyl(0.13, 0.13, 0.45, { at: [-1.05, 0.3, 0.1], rot: [0, 0, PI / 2] }), cyl(0.15, 0.15, 0.12, { at: [-0.78, 0.3, 0.1], rot: [0, 0, PI / 2] })),
      panel: box(0.45, 0.85, 0.22, { at: [-1.1, 0.55, -0.3] }),
      tank: cyl(0.42, 0.42, 1.3, { at: [0, 0.65, 1.15] }, 28),
      line: merge(cyl(0.04, 0.04, 0.95, { at: [0.6, 0.62, 0.62], rot: [PI / 2, 0, 0] }), cyl(0.04, 0.04, 0.6, { at: [0.3, 0.62, 1.1], rot: [0, 0, PI / 2] })),
    };
  }, []);
  useEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo]);
  const status = () => tags.str(`${d.id}.status`);
  const state = useStateMat(pal, () => { const s = status(); return s === "fault" ? pal.p2 : s === "running" ? pal.water : pal.devOff; });
  const quality = useStateMat(pal, () => (tags.num(`${d.id}.cond`) >= 20 ? pal.p2 : tags.num(`${d.id}.permeate`) > 0 ? pal.water : pal.devOff));
  const tube = useMemo(() => new THREE.MeshStandardMaterial({ color: pal.dev, roughness: 0.35 }), [pal]);
  useEffect(() => () => tube.dispose(), [tube]);
  // product-line dots: along the line from the rack's outlet to the tank
  const path = useMemo(() => [new THREE.Vector3(0.6, 0.62, 0.15), new THREE.Vector3(0.6, 0.62, 1.1), new THREE.Vector3(0.0, 0.62, 1.1)], []);
  const N = 5;
  const dots = useRef<THREE.InstancedMesh>(null);
  const ph = useRef(0);
  const prev = useRef(0);
  useFrame(({ clock }) => {
    const m = dots.current;
    if (!m) return;
    const dt = Math.min(0.25, Math.max(0, clock.elapsedTime - prev.current));
    prev.current = clock.elapsedTime;
    const on = tags.num(`${d.id}.permeate`) > 0;
    const L = path[0].distanceTo(path[1]) + path[1].distanceTo(path[2]);
    if (on && motionOk) { ph.current = (ph.current + dt * 0.35) % (L / N); markMotion(20); }
    for (let i = 0; i < N; i++) {
      let s = i * (L / N) + ph.current;
      const l0 = path[0].distanceTo(path[1]);
      if (s <= l0) tmpPV.lerpVectors(path[0], path[1], s / l0);
      else { s -= l0; tmpPV.lerpVectors(path[1], path[2], Math.min(1, s / path[1].distanceTo(path[2]))); }
      tmpPS.setScalar(on ? 1 : 0.0001);
      m.setMatrixAt(i, tmpPM.compose(tmpPV, tmpPQ.identity(), tmpPS));
    }
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <>
      <mesh geometry={geo.base} material={mats.dark} receiveShadow />
      <mesh geometry={geo.rack} material={mats.pipe} />
      <mesh geometry={geo.tubes} material={tube} castShadow />
      <mesh geometry={geo.caps} material={mats.pipe} />
      <mesh geometry={geo.pump} material={mats.body} castShadow />
      <mesh geometry={geo.panel} material={mats.body} castShadow />
      {/* the panel's screen and a band along the rack: the plant state */}
      <mesh position={[-1.1, 0.75, -0.188]} material={state}><boxGeometry args={[0.3, 0.2, 0.005]} /></mesh>
      <mesh position={[0.1, 1.09, 0.36]} material={state}><boxGeometry args={[1.8, 0.025, 0.05]} /></mesh>
      <mesh geometry={geo.tank} material={mats.body} castShadow />
      <mesh geometry={geo.line} material={quality} />
      <instancedMesh ref={dots} args={[undefined, quality, N]} frustumCulled={false} raycast={() => null}>
        <sphereGeometry args={[0.065, 10, 8]} />
      </instancedMesh>
      <Outline id={d.id} size={[2.8, 1.4, 3.3]} y={0.68} pal={pal} />
    </>
  );
}

// ---------------------------------------------------------------- tank labels
/** "UGT-01 · 52 % · 31.3 m³ ↓ LL in 4.9 h" over each tank in the Water view. Mounted once and shown with CSS (drei
 * Html must not unmount during a commit, see Labels.tsx). */
export function WaterLabels({ hidden }: { hidden?: boolean }) {
  const sys = useView((s) => s.system);
  const mode = useView((s) => s.mode);
  const floor = useView((s) => s.floor);
  const water = sys === "water" && !hidden;
  const flat = mode === "floor" || mode === "plan";
  const showSite = water && (!flat || floor === "SITE" || floor === null);
  const showRoof = water && (!flat || floor === "RF");
  const tank = FLOORS.RF.tank!;
  return (
    <>
      {/* the two tanks sit side by side: each label stands over its outer half, so they don't collide from afar */}
      {SF.ugTanks.map((t, i) => (
        <TankLabel key={t.id} id={TANK_DEVICE[t.id]} at={[X(i === 0 ? t.rect[0] + (t.rect[2] - t.rect[0]) * 0.3 : t.rect[2] - (t.rect[2] - t.rect[0]) * 0.3), H(3), Z(t.rect[1]) - 0.5]} show={showSite} />
      ))}
      <TankLabel id={TANK_DEVICE.OHWT} at={[X((tank.rect[0] + tank.rect[2]) / 2), 0, Z((tank.rect[1] + tank.rect[3]) / 2)]} show={showRoof} roof={H(tank.height) + H(3)} />
    </>
  );
}

const etaText = (m: number) => (m >= 90 ? `${fmt(m / 60, 1)} h` : `${Math.round(m)} min`);

function TankLabel({ id, at, show, roof }: { id: string; at: [number, number, number]; show: boolean; roof?: number }) {
  useTagVersion(1000);
  const reg = useLive((s) => s.registry);
  const mode = useView((s) => s.mode);
  const floor = useView((s) => s.floor);
  const d = reg?.devices.find((x) => x.id === id);
  const g = useRef<THREE.Group>(null);
  // a tank hidden behind the building hides its label too (the underground tanks sit behind it from the south)
  const [occluded, setOccluded] = useState(false);
  // the roof tank's label follows the roof as floors explode, and its base drops to the cut walls in the floor views
  const pentH = H(FLOORS.RF.height);
  const interior = mode === "exploded" || ((mode === "floor" || mode === "plan") && floor !== null);
  useFrame(() => {
    if (g.current && roof !== undefined) g.current.position.y = floorAnim.y.RF + (interior ? CUT : pentH) + roof;
  });
  const lvl = tags.num(`${id}.level`);
  const vol = tags.num(`${id}.vol`);
  const net = tags.num(`${id}.inflow`) - tags.num(`${id}.outflow`);
  const eta = tags.get(`${id}.eta`);
  const tripped = tags.bool(`${id}.lshh`) || tags.bool(`${id}.lsll`);
  const name = d?.tag ?? id;
  return (
    <group ref={g} position={at}>
      <Html portal={labelPortal as React.MutableRefObject<HTMLElement>} center zIndexRange={[14, 0]} occlude={show ? "raycast" : undefined} onOcclude={setOccluded} style={{ pointerEvents: show ? "auto" : "none", display: show && d && !occluded ? undefined : "none" }}>
        <button
          type="button"
          onClick={() => d && useView.getState().selectDevice(d.id, d.floor)}
          className={cx("touch-hit flex items-center gap-1.5 whitespace-nowrap rounded-xs border px-2 py-1 text-2xs shadow-elev-2 bg-panel-glass backdrop-blur", tripped ? "border-p2" : "border-line-2")}
          aria-label={`${name}: ${fmt(lvl, 0)} percent, ${fmt(vol / 1000, 1)} cubic metres${net > 0.5 ? ", filling" : net < -0.5 ? ", falling" : ""}`}
        >
          <span className="font-semibold">{name}</span>
          <span className="num">{fmt(lvl, 0)} %</span>
          <span className="num text-ink-3">{fmt(vol / 1000, 1)} m³</span>
          {net > 0.5 && <ArrowUp className="ic ic-xs text-water-text" aria-hidden />}
          {net < -0.5 && <ArrowDown className="ic ic-xs text-ink-2" aria-hidden />}
          {typeof eta === "number" && <span className="num text-p3-text">LL in {etaText(eta)}</span>}
        </button>
      </Html>
    </group>
  );
}

// ---------------------------------------------------------------- pipes and flow (phase 2)
// The route follows the devices' positions (the drawings' plumbing route is not in the model yet): municipal inlet →
// V-01 → FM-02 → fill header over both tank pits; suction from both tanks to the pumps; discharge header east along the
// support block, across the yard and up the building's north wall to the roof tank (exterior view only, the floors
// part in the others); supply from the tank through PT-01, FM-01 and V-02 into the building; irrigation through V-03
// to the garden. Dots run along a pipe only while its own flow tag says water moves, faster with more flow; on the low
// and control-room quality settings they stand still.
const W_ID = {
  p1: "SITE.PMP.WT.P01", p2: "SITE.PMP.WT.P02", v1: "SITE.PMP.WT.V01", v3: "SITE.PMP.WT.V03", fm2: "SITE.PMP.WT.FM02",
  fm1: "RF.BMW.WT.FM01", ugt1: TANK_DEVICE["UGT-1"], ugt2: TANK_DEVICE["UGT-2"],
};
/** a pipe run: [x ft, y ft, height m] corners */
export type Run = { pts: [number, number, number][]; r: number; flow: () => number };
const PH = PIPE_Y * 1.4; // the inline devices' pipe centre (they are drawn at 1.4×)
const pumped = () => tags.num(`${W_ID.p1}.flow`) + tags.num(`${W_ID.p2}.flow`);
const muni = () => tags.num(`${W_ID.fm2}.flow`);
const UG_IN = -H(UG_DEPTH) + 1.2; // a drop pipe ends above the water
const UG_OUT = -H(UG_DEPTH) + 0.6; // a suction pipe starts near the floor
/** the pump discharge stub: the pumps are turned north-south, so the volute's riser tops out north of the pump */
const PUMP_TOP: [number, number] = [2.07, 1.57]; // ft north of the pump, m above the floor

function siteRuns(): Run[] {
  const roof = ELEV.RF + H(FLOORS.RF.height) + 0.18 + H(FLOORS.RF.tank!.height) + 0.4;
  return [
    // municipal inlet through V-01 and FM-02, then the fill header over both pits with a drop into each tank
    { pts: [[-14, 126, PH], [4.6, 126, PH], [4.6, 128, PH], [27, 128, PH], [40, 128, PH]], r: 0.08, flow: muni },
    { pts: [[40, 128, PH], [40, 128, UG_IN]], r: 0.07, flow: () => tags.num(`${W_ID.ugt1}.inflow`) },
    { pts: [[40, 128, PH], [65.5, 128, PH], [65.5, 128, UG_IN]], r: 0.07, flow: () => tags.num(`${W_ID.ugt2}.inflow`) },
    // suction: from near the floor of each tank up and west to the pumps
    { pts: [[60, 121, UG_OUT], [60, 121, 0.58], [33, 121, 0.58]], r: 0.08, flow: () => pumped() / 2 },
    { pts: [[33, 121, UG_OUT], [33, 121, 0.58], [13, 121, 0.58]], r: 0.09, flow: pumped },
    { pts: [[13, 121, 0.58], [13, 119.4, 0.58]], r: 0.07, flow: () => tags.num(`${W_ID.p2}.flow`) },
    { pts: [[13, 121, 0.58], [7, 121, 0.58], [7, 119.4, 0.58]], r: 0.07, flow: () => tags.num(`${W_ID.p1}.flow`) },
    // discharge: each pump up to the header, east along the block, across the yard to the north wall
    { pts: [[7, 116 + PUMP_TOP[0], PUMP_TOP[1]], [7, 116 + PUMP_TOP[0], 2.4], [13, 116 + PUMP_TOP[0], 2.4]], r: 0.07, flow: () => tags.num(`${W_ID.p1}.flow`) },
    { pts: [[13, 116 + PUMP_TOP[0], PUMP_TOP[1]], [13, 116 + PUMP_TOP[0], 2.4]], r: 0.07, flow: () => tags.num(`${W_ID.p2}.flow`) },
    { pts: [[13, 116 + PUMP_TOP[0], 2.4], [124, 116 + PUMP_TOP[0], 2.4], [124, 93.5, 2.4]], r: 0.09, flow: pumped },
    // irrigation: off the suction header, through V-03, out to the garden south of the block
    { pts: [[22, 121, 0.58], [22, 126, PH], [15, 126, PH], [15, 104, PH], [15, 104, 0.05]], r: 0.06, flow: () => (tags.str(`${W_ID.v3}.status`) === "open" ? 38 : 0) },
    // the riser up the north wall and over into the roof tank (exterior view)
    { pts: [[124, 93.5, 2.4], [124, 93.5, roof], [124, 89, roof], [124, 89, roof - 0.6]], r: 0.09, flow: pumped },
  ];
}
const RISER = 11; // index of the riser run above

/** the site's water pipes (Water view): in the Site group, so in world coordinates */
export function WaterPipes({ pal }: { pal: Palette3D }) {
  const mode = useView((s) => s.mode);
  const runs = useMemo(siteRuns, []);
  const shown = runs.filter((_, i) => i !== RISER || mode === "exterior");
  return <PipeRuns runs={shown} pal={pal} />;
}

/** the roof tank's supply line (RF floor group): down from the tank, west through PT-01, FM-01 and V-02, into the floor */
export function SupplyPipe({ pal, base }: { pal: Palette3D; base: number }) {
  const runs = useMemo<Run[]>(() => [
    { pts: [[131, 63, base + 0.2], [131, 63, PH], [121.6, 63, PH], [121.6, 63, -0.2]], r: 0.08, flow: () => tags.num(`${W_ID.fm1}.flow`) },
  ], [base]);
  return <PipeRuns runs={runs} pal={pal} />;
}

const tmpPM = new THREE.Matrix4();
const tmpPV = new THREE.Vector3();
const tmpPS = new THREE.Vector3();
const tmpPQ = new THREE.Quaternion();
const UPY = new THREE.Vector3(0, 1, 0);

/** pipes or cables along runs, with dots that move while each run's flow is above zero. Water pipes by default;
 * cables pass their own colour, and a dot colour that may change (grid power, or orange on the generators). */
export function PipeRuns({ runs, pal, pipe, dot, spacing = 1.2 }: { runs: Run[]; pal: Palette3D; pipe?: string; dot?: () => string; spacing?: number }) {
  const motionOk = useMotionOk();
  // straight segments as one merged mesh, with a ball at every corner
  const geo = useMemo(() => {
    const parts: THREE.BufferGeometry[] = [];
    const paths = runs.map((run) => run.pts.map(([x, y, h]) => new THREE.Vector3(X(x), h, Z(y))));
    paths.forEach((p, k) => {
      for (let i = 0; i < p.length - 1; i++) {
        const a = p[i], b = p[i + 1], len = a.distanceTo(b);
        if (len < 1e-3) continue;
        const g = new THREE.CylinderGeometry(runs[k].r, runs[k].r, len, 12, 1, true);
        tmpPQ.setFromUnitVectors(UPY, tmpPV.subVectors(b, a).normalize());
        g.applyMatrix4(tmpPM.compose(tmpPS.addVectors(a, b).multiplyScalar(0.5), tmpPQ, new THREE.Vector3(1, 1, 1)));
        parts.push(g);
      }
      for (let i = 1; i < p.length - 1; i++) parts.push(new THREE.SphereGeometry(runs[k].r * 1.15, 10, 8).translate(p[i].x, p[i].y, p[i].z));
    });
    const lens = paths.map((p) => p.slice(1).reduce((s, v, i) => s + v.distanceTo(p[i]), 0));
    return { pipe: merge(...parts), paths, lens };
  }, [runs]);
  useEffect(() => () => geo.pipe.dispose(), [geo]);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ color: pipe ?? pal.plantDuct, roughness: 0.45, metalness: pipe ? 0.1 : 0.35 }), [pal, pipe]);
  const dotMat = useMemo(() => new THREE.MeshBasicMaterial({ color: pal.water, toneMapped: false }), [pal]);
  useEffect(() => () => { mat.dispose(); dotMat.dispose(); }, [mat, dotMat]);
  // dots every `spacing` m along each run
  const SP = spacing;
  const counts = geo.lens.map((l) => Math.max(1, Math.floor(l / SP)));
  const total = counts.reduce((a, b) => a + b, 0);
  const dots = useRef<THREE.InstancedMesh>(null);
  const phase = useRef(runs.map(() => 0));
  const prev = useRef(0);
  const at = (p: THREE.Vector3[], d: number, out: THREE.Vector3) => {
    for (let i = 0; i < p.length - 1; i++) {
      const l = p[i].distanceTo(p[i + 1]);
      if (d <= l) return out.lerpVectors(p[i], p[i + 1], l > 0 ? d / l : 0);
      d -= l;
    }
    return out.copy(p[p.length - 1]);
  };
  useFrame(({ clock }) => {
    const m = dots.current;
    if (!m) return;
    const t = clock.elapsedTime;
    const dt = Math.min(0.25, Math.max(0, t - prev.current));
    prev.current = t;
    let n = 0, moving = false;
    runs.forEach((run, k) => {
      const f = Math.max(0, run.flow());
      if (f > 0 && motionOk) { phase.current[k] = (phase.current[k] + dt * Math.min(2.4, 0.5 + f / 120)) % SP; moving = true; }
      for (let i = 0; i < counts[k]; i++, n++) {
        const s = f > 0 ? 1 : 0.0001;
        at(geo.paths[k], i * SP + phase.current[k], tmpPV);
        tmpPS.setScalar(s);
        m.setMatrixAt(n, tmpPM.compose(tmpPV, tmpPQ.identity(), tmpPS));
      }
    });
    m.instanceMatrix.needsUpdate = true;
    if (dot) dotMat.color.set(dot());
    if (moving) markMotion(24);
  });
  return (
    <group>
      <mesh geometry={geo.pipe} material={mat} castShadow raycast={() => null} />
      <instancedMesh ref={dots} args={[undefined, dotMat, total]} frustumCulled={false} raycast={() => null}>
        <sphereGeometry args={[0.11, 10, 8]} />
      </instancedMesh>
    </group>
  );
}
