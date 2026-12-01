"use client";
// The AHU in WebGL (three.js via React Three Fiber). Built from simple solids so it stays light on a control-room PC
// and a tablet: a casing cut open on the camera side, the sections inside, the ducts to and from the zone, the
// condensing units behind. It moves only with the plant: the fan turns at its speed, dampers stand at their opening,
// air flows only while the airflow switch proves it. Normal is grey; colour is kept for physical meaning (cooled air,
// heater, zone temperature) and for abnormal states (ISA-101).
import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, type ComponentRef, type MutableRefObject } from "react";
import * as THREE from "three";
import type { DeviceDef } from "@bms/shared";
import { tags } from "@/data/tags";
import type { Palette3D } from "@/scene/palette";
import { ahuLayout, sampler, type AhuLayout, type Part, type V3 } from "./model";

export interface Projected { x: number; y: number; on: boolean }
type OrbitControlsImpl = ComponentRef<typeof OrbitControls>;
export interface AhuSceneProps {
  device: DeviceDef;
  pal: Palette3D;
  dark: boolean;
  /** the part to outline (a tag or a section the operator picked) */
  focus: Part | null;
  onPick: (p: Part | null) => void;
  /** anchor positions on screen, written every frame for the tag leader lines */
  anchors: MutableRefObject<Record<string, Projected>>;
  onProjected: () => void;
  reduced: boolean;
  resetNonce: number;
}

// ---------------------------------------------------------------- live values (read every frame, never re-render)
function live(id: string) {
  const status = tags.str(`${id}.status`);
  const flow = tags.str(`${id}.flow`);
  return {
    status,
    running: status === "run",
    moving: flow === "proven",
    fan: tags.num(`${id}.fan`, 0),
    damper: tags.num(`${id}.damper`, 0),
    coil: tags.num(`${id}.coil`, 0),
    heater: tags.num(`${id}.heater`, 0),
    g4: tags.num(`${id}.g4`, 0),
    f9: tags.num(`${id}.f9`, 0),
    sat: tags.num(`${id}.sat`, NaN),
    rat: tags.num(`${id}.rat`, NaN),
    sp: tags.num(`${id}.sp`, 24),
    fire: tags.bool(`${id}.fire`) || status === "fire-stop",
    duty: tags.str(`${id}.duty`),
    flowBad: flow === "no-flow",
  };
}

interface Mats {
  casing: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  frame: THREE.MeshStandardMaterial;
  duct: THREE.MeshStandardMaterial;
  filter: THREE.MeshStandardMaterial;
  bag: THREE.MeshStandardMaterial;
  fin: THREE.MeshStandardMaterial;
  fin2: THREE.MeshStandardMaterial;
  rod: THREE.MeshStandardMaterial;
  blade: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  copper: THREE.MeshStandardMaterial;
  zone: THREE.MeshStandardMaterial;
  cu: THREE.MeshStandardMaterial;
  floor: THREE.MeshStandardMaterial;
  led: THREE.MeshStandardMaterial;
}
function useMats(pal: Palette3D, dark: boolean): Mats {
  const m = useMemo<Mats>(() => {
    const std = (color: string, o: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.1, ...o });
    return {
      casing: std(pal.ahuCasing, { roughness: 0.85 }),
      glass: std(pal.ahuGlass, { transparent: true, opacity: dark ? 0.08 : 0.1, depthWrite: false, roughness: 0.2 }),
      frame: std(pal.ahuFrame, { metalness: 0.4, roughness: 0.5 }),
      duct: std(pal.ahuDuct, { transparent: true, opacity: 0.32, depthWrite: false, metalness: 0.5, roughness: 0.35 }),
      filter: std(pal.ahuFilter),
      bag: std(pal.ahuBag, { roughness: 0.95 }),
      fin: std(pal.ahuFin, { metalness: 0.6, roughness: 0.35, emissive: new THREE.Color(pal.cool), emissiveIntensity: 0 }),
      fin2: std(pal.ahuFin2, { metalness: 0.6, roughness: 0.35, emissive: new THREE.Color(pal.cool), emissiveIntensity: 0 }),
      rod: std(pal.ahuRod, { metalness: 0.5, roughness: 0.4, emissive: new THREE.Color(pal.heat), emissiveIntensity: 0 }),
      blade: std(pal.ahuBlade, { metalness: 0.5, roughness: 0.35 }),
      metal: std(pal.ahuMetal, { metalness: 0.6, roughness: 0.4 }),
      copper: std(pal.ahuCopper, { metalness: 0.7, roughness: 0.35 }),
      zone: std(pal.ahuZone, { transparent: true, opacity: 0.22, depthWrite: false, emissive: new THREE.Color(0, 0, 0), emissiveIntensity: 0.6 }),
      cu: std(pal.ahuCu, { roughness: 0.8 }),
      floor: std(pal.ahuFloor, { roughness: 1 }),
      led: std(pal.ahuLed, { emissive: new THREE.Color(pal.p1), emissiveIntensity: 0 }),
    };
  }, [pal, dark]);
  useEffect(() => () => { for (const x of Object.values(m)) x.dispose(); }, [m]);
  return m;
}

// ---------------------------------------------------------------- small parts
const box = (size: V3) => <boxGeometry args={size} />;
function Pickable({ part, onPick, children }: { part: Part; onPick: (p: Part | null) => void; children: React.ReactNode }) {
  return (
    <group
      onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); onPick(part); }}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); document.body.style.cursor = "pointer"; }}
      onPointerOut={() => { document.body.style.cursor = ""; }}
    >
      {children}
    </group>
  );
}
/** the casing: back and floor solid, front and top glass, the frame edges carrying the unit's state colour */
function Casing({ lay, mats, edge, pal }: { lay: AhuLayout; mats: Mats; edge: MutableRefObject<THREE.LineBasicMaterial | null>; pal: Palette3D }) {
  const { L, H, D } = lay;
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(L, H, D)), [L, H, D]);
  const divs = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const v: number[] = [];
    for (const s of lay.sections.slice(1)) {
      const x = s.x0 - L / 2;
      v.push(x, -H / 2, D / 2, x, H / 2, D / 2, x, H / 2, D / 2, x, H / 2, -D / 2);
    }
    g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
    return g;
  }, [lay, L, H, D]);
  useEffect(() => () => { edges.dispose(); divs.dispose(); }, [edges, divs]);
  return (
    <group position={[L / 2, H / 2, 0]}>
      <mesh position={[0, 0, -D / 2 + 0.015]} receiveShadow>{box([L, H, 0.03])}<primitive object={mats.casing} attach="material" /></mesh>
      <mesh position={[0, -H / 2 + 0.015, 0]} receiveShadow>{box([L, 0.03, D])}<primitive object={mats.casing} attach="material" /></mesh>
      <mesh position={[0, 0, D / 2]}>{box([L, H, 0.01])}<primitive object={mats.glass} attach="material" /></mesh>
      <mesh position={[0, H / 2, 0]}>{box([L, 0.01, D])}<primitive object={mats.glass} attach="material" /></mesh>
      <mesh position={[L / 2, 0.42, 0]}>{box([0.01, H - 0.84 > 0 ? H - 0.84 : 0.2, D])}<primitive object={mats.casing} attach="material" /></mesh>
      <lineSegments geometry={edges}><lineBasicMaterial ref={edge} color={pal.ahuEdge} /></lineSegments>
      <lineSegments geometry={divs}><lineBasicMaterial color={pal.ahuEdge} transparent opacity={0.45} /></lineSegments>
    </group>
  );
}

function Dampers({ lay, mats, id }: { lay: AhuLayout; mats: Mats; id: string }) {
  const fresh = useRef<THREE.Group>(null);
  const ret = useRef<THREE.Group>(null);
  useFrame(() => {
    const v = live(id);
    const open = Math.max(0, Math.min(1, v.damper / 100));
    fresh.current?.children.forEach((c) => (c.rotation.z = open * 1.35));
    ret.current?.children.forEach((c) => (c.rotation.z = Math.min(1, 1 - open * 0.9) * 1.35));
  });
  const f = lay.fresh, rx = lay.returnDuct.xz;
  return (
    <>
      {/* fresh-air damper on the mixing box inlet, blades across the flow when shut */}
      <group ref={fresh} position={[0.04, f.y, 0]}>
        {[-0.24, -0.08, 0.08, 0.24].map((y) => <mesh key={y} position={[0, y, 0]}>{box([0.025, 0.15, f.s - 0.06])}<primitive object={mats.blade} attach="material" /></mesh>)}
      </group>
      {/* return-air damper in the top of the mixing box */}
      <group ref={ret} position={[rx, lay.H - 0.04, 0]}>
        {[-0.18, 0, 0.18].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, 0]}>{box([0.17, 0.025, lay.returnDuct.s - 0.06])}<primitive object={mats.blade} attach="material" /></mesh>)}
      </group>
    </>
  );
}

function Filters({ lay, mats, id, pal }: { lay: AhuLayout; mats: Mats; id: string; pal: Palette3D }) {
  const g4 = lay.sections.find((s) => s.kind === "g4")!, f9 = lay.sections.find((s) => s.kind === "f9")!;
  const g4Mat = useMemo(() => mats.filter.clone(), [mats.filter]);
  const f9Mat = useMemo(() => mats.bag.clone(), [mats.bag]);
  useEffect(() => () => { g4Mat.dispose(); f9Mat.dispose(); }, [g4Mat, f9Mat]);
  const base4 = useMemo(() => mats.filter.color.clone(), [mats.filter]);
  const base9 = useMemo(() => mats.bag.color.clone(), [mats.bag]);
  const warn = useMemo(() => new THREE.Color(pal.p3), [pal]);
  useFrame(() => {
    const v = live(id);
    g4Mat.color.copy(v.g4 >= 150 ? warn : base4);
    f9Mat.color.copy(v.f9 >= 250 ? warn : base9);
  });
  const H = lay.H, D = lay.D;
  const pleats = Array.from({ length: 12 }, (_, i) => -D / 2 + 0.12 + (i * (D - 0.24)) / 11);
  const bags: [number, number][] = [];
  for (const y of [0.5, 1.25]) for (const z of [-0.42, 0, 0.42]) bags.push([y, z]);
  return (
    <>
      <group position={[(g4.x0 + g4.x1) / 2, H / 2, 0]}>
        {pleats.map((z, i) => <mesh key={z} position={[0, 0, z]} rotation={[0, i % 2 ? 0.55 : -0.55, 0]}>{box([0.16, H - 0.26, 0.012])}<primitive object={g4Mat} attach="material" /></mesh>)}
      </group>
      <group position={[f9.x0 + 0.06, 0, 0]}>
        <mesh position={[0, H / 2, 0]}>{box([0.04, H - 0.2, D - 0.18])}<primitive object={mats.frame} attach="material" /></mesh>
        {bags.map(([y, z]) => (
          <mesh key={`${y}${z}`} position={[0.3, y, z]} rotation={[0, 0, -Math.PI / 2]}>
            <coneGeometry args={[0.17, 0.52, 4, 1]} />
            <primitive object={f9Mat} attach="material" />
          </mesh>
        ))}
      </group>
    </>
  );
}

function Coils({ lay, mats, id }: { lay: AhuLayout; mats: Mats; id: string }) {
  useFrame(() => {
    const v = live(id);
    // cooled metal: the duty coil glows faintly with its output (AHU-03 lights its standby coil once it has changed over)
    const onStandby = lay.heater && v.duty.endsWith("B");
    mats.fin.emissiveIntensity = onStandby ? 0 : (v.coil / 100) * 0.38;
    mats.fin2.emissiveIntensity = onStandby ? (v.coil / 100) * 0.38 : 0;
    mats.rod.emissiveIntensity = (v.heater / 100) * 1.4;
  });
  const H = lay.H, D = lay.D;
  const coil = (kind: "coil" | "coil2", mat: THREE.MeshStandardMaterial) => {
    const s = lay.sections.find((q) => q.kind === kind);
    if (!s) return null;
    const cx = (s.x0 + s.x1) / 2;
    const fins = Array.from({ length: 18 }, (_, i) => -D / 2 + 0.14 + (i * (D - 0.28)) / 17);
    return (
      <group key={kind} position={[cx, H / 2, 0]}>
        {fins.map((z) => <mesh key={z} position={[0, 0, z]}>{box([0.16, H - 0.3, 0.012])}<primitive object={mat} attach="material" /></mesh>)}
        {[-0.05, 0.05].map((dx) => <mesh key={dx} position={[dx, 0, -D / 2 + 0.06]}><cylinderGeometry args={[0.025, 0.025, H - 0.3, 8]} /><primitive object={mats.copper} attach="material" /></mesh>)}
      </group>
    );
  };
  const h = lay.sections.find((q) => q.kind === "heater");
  return (
    <>
      {coil("coil", mats.fin)}
      {coil("coil2", mats.fin2)}
      {h && (
        <group position={[(h.x0 + h.x1) / 2, 0, 0]}>
          {[0.35, 0.6, 0.85, 1.1, 1.35].map((y) => <mesh key={y} position={[0, y, 0]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.03, 0.03, D - 0.2, 10]} /><primitive object={mats.rod} attach="material" /></mesh>)}
        </group>
      )}
    </>
  );
}

function SupplyFan({ lay, mats, id, reduced }: { lay: AhuLayout; mats: Mats; id: string; reduced: boolean }) {
  const s = lay.sections.find((q) => q.kind === "fan")!;
  const wheel = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (reduced || !wheel.current) return;
    const v = live(id);
    // a visible turn rate (a real impeller turns ~25 times faster), proportional to the drive's speed
    wheel.current.rotation.x += dt * (v.fan / 100) * 9;
  });
  const cx = s.x0 + 0.45, cy = lay.H / 2;
  const blades = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2);
  return (
    <group position={[cx, cy, 0]}>
      {/* inlet cone and back plate */}
      <mesh rotation={[0, 0, Math.PI / 2]} position={[-0.18, 0, 0]}><cylinderGeometry args={[0.32, 0.5, 0.12, 28, 1, true]} /><primitive object={mats.metal} attach="material" /></mesh>
      <mesh rotation={[0, 0, Math.PI / 2]} position={[0.2, 0, 0]}><cylinderGeometry args={[0.56, 0.56, 0.02, 32]} /><primitive object={mats.frame} attach="material" /></mesh>
      <group ref={wheel}>
        {blades.map((a) => (
          <mesh key={a} position={[0.02, Math.cos(a) * 0.36, Math.sin(a) * 0.36]} rotation={[a, 0, 0]}>
            {box([0.3, 0.035, 0.34])}
            <primitive object={mats.blade} attach="material" />
          </mesh>
        ))}
        <mesh rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.1, 0.1, 0.32, 16]} /><primitive object={mats.metal} attach="material" /></mesh>
      </group>
      {/* motor */}
      <mesh rotation={[0, 0, Math.PI / 2]} position={[0.45, 0, 0]}><cylinderGeometry args={[0.16, 0.16, 0.42, 20]} /><primitive object={mats.casing} attach="material" /></mesh>
    </group>
  );
}

/** the fresh-air intake with its louvre, the supply duct to the zone and the return duct back over the unit */
function Ducts({ lay, mats, onPick }: { lay: AhuLayout; mats: Mats; onPick: (p: Part | null) => void }) {
  const f = lay.fresh, sd = lay.supplyDuct, rd = lay.returnDuct, z = lay.zone;
  const segs: { part: Part; c: V3; s: V3 }[] = [
    { part: "fresh", c: [(f.x0 + f.x1) / 2, f.y, 0], s: [f.x1 - f.x0, f.s, f.s] },
    { part: "supply", c: [(sd.x0 + sd.x1) / 2, sd.y, 0], s: [sd.x1 - sd.x0, sd.s, sd.s] },
    { part: "return", c: [rd.x, (z.c[1] + z.size[1] / 2 + rd.top) / 2, 0], s: [rd.s, rd.top - (z.c[1] + z.size[1] / 2) + rd.s / 2, rd.s] },
    { part: "return", c: [(rd.x + rd.xz) / 2, rd.top, 0], s: [rd.x - rd.xz + rd.s, rd.s, rd.s] },
    { part: "return", c: [rd.xz, (lay.H + rd.top) / 2, 0], s: [rd.s, rd.top - lay.H, rd.s] },
  ];
  return (
    <>
      {segs.map((q, i) => (
        <Pickable key={i} part={q.part} onPick={onPick}>
          <mesh position={q.c}>{box(q.s)}<primitive object={mats.duct} attach="material" /></mesh>
        </Pickable>
      ))}
      {/* weather louvre at the intake */}
      <group position={[f.x0, f.y, 0]}>
        {[-0.24, -0.08, 0.08, 0.24].map((y) => <mesh key={y} position={[0, y, 0]} rotation={[0, 0, 0.7]}>{box([0.14, 0.02, f.s])}<primitive object={mats.frame} attach="material" /></mesh>)}
      </group>
    </>
  );
}

function Zone({ lay, mats, id, pal }: { lay: AhuLayout; mats: Mats; id: string; pal: Palette3D }) {
  const cols = useMemo(() => ({ cool: new THREE.Color(pal.cool), heat: new THREE.Color(pal.heat), fan: new THREE.Color(pal.fanMode), fault: new THREE.Color(pal.p3), none: new THREE.Color(0, 0, 0) }), [pal]);
  useFrame(() => {
    const v = live(id);
    // the rooms served show what the unit is doing, as the building view does: the mode's hue (cooling blue, heating
    // rose, fan only grey; lost cooling or airflow amber), deepening with the return air's distance from its set point;
    // no hue while the unit is off
    const cool = tags.str(`${id}.cool`);
    const mode = !v.running ? null : v.flowBad || cool === "no-cooling" ? "fault" : v.heater > 1 ? "heat" : cool === "cooling" ? "cool" : "fan";
    const off = Number.isFinite(v.rat) ? Math.min(3, Math.abs(v.rat - v.sp)) / 3 : 0;
    mats.zone.emissive.copy(mode ? cols[mode] : cols.none);
    mats.zone.emissiveIntensity = mode ? 0.18 + off * 0.4 : 0;
  });
  const z = lay.zone;
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(...z.size)), [z.size]);
  useEffect(() => () => edges.dispose(), [edges]);
  return (
    <group position={z.c}>
      <mesh>{box(z.size)}<primitive object={mats.zone} attach="material" /></mesh>
      <lineSegments geometry={edges}><lineBasicMaterial color={pal.ahuEdge2} transparent opacity={0.6} /></lineSegments>
    </group>
  );
}

function CondensingUnits({ lay, mats, device, pal, reduced }: { lay: AhuLayout; mats: Mats; device: DeviceDef; pal: Palette3D; reduced: boolean }) {
  const cus = ((device.meta ?? {}) as { cus?: string[] }).cus ?? [];
  const fans = useRef<(THREE.Mesh | null)[]>([]);
  const bodies = useMemo(() => cus.map(() => mats.cu.clone()), [cus, mats.cu]);
  useEffect(() => () => bodies.forEach((b) => b.dispose()), [bodies]);
  const fault = useMemo(() => new THREE.Color(pal.p2), [pal]);
  const base = useMemo(() => mats.cu.color.clone(), [mats.cu]);
  useFrame((_, dt) => {
    cus.forEach((cu, i) => {
      const s = tags.str(`${cu}.status`);
      bodies[i].color.copy(s === "fault" ? fault : base);
      const f = fans.current[i];
      if (f && !reduced && s === "run") f.rotation.y += dt * (0.4 + tags.num(`${cu}.cap`, 0) / 100) * 7;
    });
  });
  const coilX = lay.centre("coil");
  return (
    <>
      {lay.cus.slice(0, cus.length).map((u, i) => (
        <group key={cus[i]} position={u.c}>
          <mesh castShadow>{box(u.size)}<primitive object={bodies[i]} attach="material" /></mesh>
          {/* condenser fan on top */}
          <mesh position={[0, u.size[1] / 2 + 0.02, 0]}><cylinderGeometry args={[0.36, 0.36, 0.04, 28]} /><primitive object={mats.frame} attach="material" /></mesh>
          <mesh ref={(el) => { fans.current[i] = el; }} position={[0, u.size[1] / 2 + 0.06, 0]}>
            {box([0.62, 0.02, 0.1])}
            <primitive object={mats.blade} attach="material" />
          </mesh>
          {/* refrigerant lines to the coil */}
          {[-0.07, 0.07].map((dy) => {
            const from = new THREE.Vector3(0, -u.size[1] / 2 + 0.25 + dy, u.size[2] / 2);
            const to = new THREE.Vector3(coilX - u.c[0] + dy, 0.35 + dy - u.c[1] + 0.2, -lay.D / 2 - u.c[2]);
            const mid = new THREE.Vector3((from.x + to.x) / 2, from.y, (from.z + to.z) / 2);
            const len = from.distanceTo(to);
            const dir = to.clone().sub(from).normalize();
            const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
            return <mesh key={dy} position={mid} quaternion={q}><cylinderGeometry args={[0.022, 0.022, len, 8]} /><primitive object={mats.copper} attach="material" /></mesh>;
          })}
        </group>
      ))}
    </>
  );
}

/** air: particles along the supply and return paths, moving at the fan's speed while the airflow switch proves flow */
function Airflow({ lay, id, pal, reduced }: { lay: AhuLayout; id: string; pal: Palette3D; reduced: boolean }) {
  const sup = useRef<THREE.InstancedMesh>(null);
  const ret = useRef<THREE.InstancedMesh>(null);
  const sS = useMemo(() => sampler(lay.supplyPath), [lay]);
  const sR = useMemo(() => sampler(lay.returnPath), [lay]);
  const nS = 46, nR = 32;
  const phase = useRef({ s: 0, r: 0 });
  const m = useMemo(() => new THREE.Matrix4(), []);
  const p = useMemo<V3>(() => [0, 0, 0], []);
  const supMat = useMemo(() => new THREE.MeshBasicMaterial({ color: pal.cool, transparent: true, opacity: 0.9 }), [pal]);
  const retMat = useMemo(() => new THREE.MeshBasicMaterial({ color: pal.ahuReturn, transparent: true, opacity: 0.85 }), [pal]);
  const neutral = useMemo(() => new THREE.Color(pal.ahuNeutral), [pal]);
  const cool = useMemo(() => new THREE.Color(pal.cool), [pal]);
  useEffect(() => () => { supMat.dispose(); retMat.dispose(); }, [supMat, retMat]);
  useFrame((_, dt) => {
    const v = live(id);
    const on = v.moving;
    if (sup.current) sup.current.visible = on;
    if (ret.current) ret.current.visible = on;
    if (!on) return;
    // supply air is cooled air while the coil works (physical meaning); otherwise it is drawn neutral
    supMat.color.copy(v.coil > 3 ? cool : neutral);
    const speed = reduced ? 0 : (v.fan / 100) * 0.075;
    phase.current.s = (phase.current.s + dt * speed * (10 / sS.total)) % 1;
    phase.current.r = (phase.current.r + dt * speed * (10 / sR.total)) % 1;
    for (let i = 0; i < nS; i++) { sS.at(phase.current.s + i / nS, p); m.makeTranslation(p[0], p[1] + ((i * 37) % 7 - 3) * 0.03, ((i * 53) % 9 - 4) * 0.04); sup.current!.setMatrixAt(i, m); }
    for (let i = 0; i < nR; i++) { sR.at(phase.current.r + i / nR, p); m.makeTranslation(p[0], p[1] + ((i * 29) % 5 - 2) * 0.03, ((i * 41) % 7 - 3) * 0.04); ret.current!.setMatrixAt(i, m); }
    sup.current!.instanceMatrix.needsUpdate = true;
    ret.current!.instanceMatrix.needsUpdate = true;
  });
  return (
    <>
      <instancedMesh ref={sup} args={[undefined, undefined, nS]} frustumCulled={false}><sphereGeometry args={[0.045, 8, 6]} /><primitive object={supMat} attach="material" /></instancedMesh>
      <instancedMesh ref={ret} args={[undefined, undefined, nR]} frustumCulled={false}><sphereGeometry args={[0.04, 8, 6]} /><primitive object={retMat} attach="material" /></instancedMesh>
    </>
  );
}

/** the controller's panel on the casing: its lamp lights red while the fire interlock holds the unit */
function Panel({ lay, mats, id }: { lay: AhuLayout; mats: Mats; id: string }) {
  useFrame(({ clock }) => {
    const v = live(id);
    mats.led.emissiveIntensity = v.fire ? (Math.sin(clock.elapsedTime * 6) > 0 ? 2.2 : 0.3) : 0;
  });
  return (
    <group position={lay.panel}>
      <mesh>{box([0.42, 0.5, 0.08])}<primitive object={mats.casing} attach="material" /></mesh>
      <mesh position={[0.12, 0.16, 0.05]}><sphereGeometry args={[0.035, 12, 8]} /><primitive object={mats.led} attach="material" /></mesh>
    </group>
  );
}

/** the unit's state on its frame: fire stop blinks red, a trip or no airflow is orange, normal is a quiet grey */
function StateEdges({ edge, id, pal, dark }: { edge: MutableRefObject<THREE.LineBasicMaterial | null>; id: string; pal: Palette3D; dark: boolean }) {
  const c = useMemo(() => ({ p1: new THREE.Color(pal.p1), p2: new THREE.Color(pal.p2), n: new THREE.Color(pal.ahuMarker), off: new THREE.Color(pal.ahuMarkerOff) }), [pal, dark]);
  useFrame(({ clock }) => {
    const e = edge.current;
    if (!e) return;
    const v = live(id);
    if (v.fire) e.color.copy(Math.sin(clock.elapsedTime * 6) > 0 ? c.p1 : c.off);
    else if (v.status === "fault" || v.flowBad) e.color.copy(c.p2);
    else e.color.copy(v.running ? c.n : c.off);
  });
  return null;
}

/** an outline round the part the operator picked */
function Focus({ lay, part, pal }: { lay: AhuLayout; part: Part | null; pal: Palette3D }) {
  const geo = useMemo(() => {
    if (!part) return null;
    let c: V3, s: V3;
    const sec = lay.sections.find((q) => q.kind === part);
    if (sec) { c = [(sec.x0 + sec.x1) / 2, lay.H / 2, 0]; s = [sec.x1 - sec.x0 + 0.04, lay.H + 0.06, lay.D + 0.06]; }
    else if (part === "zone") { c = lay.zone.c; s = lay.zone.size.map((x) => x + 0.08) as V3; }
    else if (part === "cu") { c = lay.cus[0].c; s = [lay.cus.length * 1.45, lay.cus[0].size[1] + 0.3, lay.cus[0].size[2] + 0.1]; c = [c[0] + (lay.cus.length - 1) * 0.72, c[1] + 0.12, c[2]]; }
    else if (part === "supply") { const d = lay.supplyDuct; c = [(d.x0 + d.x1) / 2, d.y, 0]; s = [d.x1 - d.x0, d.s + 0.08, d.s + 0.08]; }
    else if (part === "return") { const d = lay.returnDuct; c = [(d.x + d.xz) / 2, d.top, 0]; s = [d.x - d.xz + d.s + 0.08, d.s + 0.08, d.s + 0.08]; }
    else if (part === "fresh") { const d = lay.fresh; c = [(d.x0 + d.x1) / 2, d.y, 0]; s = [d.x1 - d.x0, d.s + 0.08, d.s + 0.08]; }
    else if (part === "panel") { c = lay.panel; s = [0.52, 0.6, 0.18]; }
    else return null;
    const g = new THREE.EdgesGeometry(new THREE.BoxGeometry(...s));
    g.translate(...c);
    return g;
  }, [lay, part]);
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!geo) return null;
  return <lineSegments geometry={geo}><lineBasicMaterial color={pal.accent} linewidth={2} /></lineSegments>;
}

/** writes the tags' anchor points in screen pixels every frame */
function Projector({ lay, anchors, onProjected }: { lay: AhuLayout; anchors: MutableRefObject<Record<string, Projected>>; onProjected: () => void }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const put = (k: string, p: V3) => {
      v.set(p[0], p[1], p[2]).project(camera);
      anchors.current[k] = { x: ((v.x + 1) / 2) * size.width, y: ((1 - v.y) / 2) * size.height, on: v.z < 1 };
    };
    for (const [k, p] of Object.entries(lay.anchors)) put(k, p);
    for (const l of lay.labels) put(`lbl:${l.key}`, l.at);
    onProjected();
  });
  return null;
}

/** redraws at 30 fps while something moves or the operator handles the view, 4 fps otherwise; nothing while hidden */
function Driver({ fast }: { fast: () => boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    let raf = 0, last = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (now - last >= 1000 / (fast() ? 30 : 4) - 2) { last = now; invalidate(); }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [invalidate, fast]);
  return null;
}

/** frames the whole unit, ducts and zone for the canvas's shape (farther back on a portrait tablet) */
function Framing({ lay, controls, resetNonce }: { lay: AhuLayout; controls: MutableRefObject<OrbitControlsImpl | null>; resetNonce: number }) {
  const { camera, size } = useThree();
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    const span = lay.zone.c[0] + lay.zone.size[0] / 2 - lay.fresh.x0 + 1.2;
    const aspect = size.width / Math.max(1, size.height);
    const vfov = (cam.fov * Math.PI) / 180;
    const need = Math.max(span / (2 * Math.tan(vfov / 2) * aspect), 5.2 / (2 * Math.tan(vfov / 2))) * 1.05;
    const dir = new THREE.Vector3(...lay.camera).sub(new THREE.Vector3(...lay.target)).normalize();
    cam.position.copy(new THREE.Vector3(...lay.target).addScaledVector(dir, need));
    cam.lookAt(...lay.target);
    controls.current?.target.set(...lay.target);
    controls.current?.update();
  }, [lay, camera, size.width, size.height, controls, resetNonce]);
  return null;
}

export default function AhuScene({ device, pal, dark, focus, onPick, anchors, onProjected, reduced, resetNonce }: AhuSceneProps) {
  const lay = useMemo(() => ahuLayout(device), [device]);
  const busyUntil = useRef(0);
  const controls = useRef<OrbitControlsImpl | null>(null);
  const fast = useMemo(() => () => {
    if (performance.now() < busyUntil.current) return true;
    if (reduced) return false;
    const v = live(device.id);
    return v.moving || v.fire;
  }, [device.id, reduced]);
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 1.5]}
      camera={{ position: lay.camera, fov: 34, near: 0.1, far: 200 }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      className="touch-none"
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
        gl.domElement.setAttribute("role", "img");
        gl.domElement.setAttribute("aria-label", "3D view of the air handling unit");
      }}
      onPointerMissed={() => onPick(null)}
    >
      <Driver fast={fast} />
      <Framing lay={lay} controls={controls} resetNonce={resetNonce} />
      <ambientLight intensity={dark ? 0.55 : 0.8} />
      <hemisphereLight args={[pal.ahuSkyLight, pal.ahuGroundLight, dark ? 0.55 : 0.6]} />
      <directionalLight position={[6, 9, 7]} intensity={dark ? 1.1 : 1.35} />
      <OrbitControls
        ref={controls}
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.12}
        minPolarAngle={0.35}
        maxPolarAngle={1.42}
        minDistance={4}
        maxDistance={22}
        onStart={() => { busyUntil.current = performance.now() + 60_000; }}
        onEnd={() => { busyUntil.current = performance.now() + 900; }}
      />
      <UnitBody lay={lay} device={device} pal={pal} dark={dark} onPick={onPick} reduced={reduced} />
      <Focus lay={lay} part={focus} pal={pal} />
      <Projector lay={lay} anchors={anchors} onProjected={onProjected} />
    </Canvas>
  );
}

function UnitBody({ lay, device, pal, dark, onPick, reduced }: { lay: AhuLayout; device: DeviceDef; pal: Palette3D; dark: boolean; onPick: (p: Part | null) => void; reduced: boolean }) {
  const mats = useMats(pal, dark);
  const edge = useRef<THREE.LineBasicMaterial | null>(null);
  const id = device.id;
  return (
    <group>
      {/* a faint plant-room floor grid for depth, with no hard edge against the page */}
      <gridHelper args={[24, 24, pal.slabEdge, pal.slab]} position={[(lay.fresh.x0 + lay.zone.c[0]) / 2, 0, -0.6]} />
      <Casing lay={lay} mats={mats} edge={edge} pal={pal} />
      <StateEdges edge={edge} id={id} pal={pal} dark={dark} />
      {lay.sections.map((s) => (
        <Pickable key={s.kind} part={s.kind} onPick={onPick}>
          {/* an invisible hit volume per section, so a click anywhere in it picks it */}
          <mesh position={[(s.x0 + s.x1) / 2, lay.H / 2, 0]} visible={false}>{box([s.x1 - s.x0, lay.H, lay.D])}<meshBasicMaterial /></mesh>
        </Pickable>
      ))}
      <Dampers lay={lay} mats={mats} id={id} />
      <Filters lay={lay} mats={mats} id={id} pal={pal} />
      <Coils lay={lay} mats={mats} id={id} />
      <SupplyFan lay={lay} mats={mats} id={id} reduced={reduced} />
      <Ducts lay={lay} mats={mats} onPick={onPick} />
      <Pickable part="zone" onPick={onPick}><Zone lay={lay} mats={mats} id={id} pal={pal} /></Pickable>
      <Pickable part="cu" onPick={onPick}><CondensingUnits lay={lay} mats={mats} device={device} pal={pal} reduced={reduced} /></Pickable>
      <Pickable part="panel" onPick={onPick}><Panel lay={lay} mats={mats} id={id} /></Pickable>
      <Airflow lay={lay} id={id} pal={pal} reduced={reduced} />
    </group>
  );
}
