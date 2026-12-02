"use client";
// The electrical plant as models (Energy view): the main LV switchboard in the roof LV room as two facing rows of
// cubicles, the generator switchboard on the site, a floor-standing cabinet for each distribution board, the UPS
// towers, and cables from the WAPDA supply through the transformer into the building and up to the LV room with
// power moving along them.
// Colour follows the energy pins it replaces: a closed breaker is neutral, an open one off-grey, a tripped one red and
// blinking; a load strip is the accent (energised), orange from 90 % and red from 100 %; power on the generators is
// orange. Nothing else carries colour.
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { DeviceDef, FloorId } from "@bms/shared";
import { useLive } from "@/data/live";
import { tags } from "@/data/tags";
import { useView } from "@/state/view";
import { ELEV } from "./floorState";
import { markMotion } from "./frames";
import { X, Z } from "./geo";
import type { Palette3D } from "./palette";
import { Outline, pick, PipeRuns, useStateMat, type Run } from "./WaterPlant";

const blinkOn = () => Math.sin(performance.now() / 1000 * 9) > 0;

/** breaker handle colour: closed neutral, open off-grey, tripped red (blinking) */
const breakerColour = (pal: Palette3D, id: string) => {
  const s = tags.str(`${id}.state`);
  if (s === "tripped") { markMotion(10); return blinkOn() ? pal.p1 : pal.devOff; }
  return s === "open" ? pal.devOff : pal.pinNeutral;
};
/** load strip colour: energised accent, orange from 90 %, red from 100 % */
const loadColour = (pal: Palette3D, load: number) => (load >= 100 ? pal.p1 : load >= 90 ? pal.p2 : load > 0 ? pal.accent : pal.devOff);

type Mats = { body: THREE.Material; dark: THREE.Material };

// ---------------------------------------------------------------- one cubicle
/** a switchboard cubicle (or wall box) facing +x: body, door, the breaker handle in the state colour and, given a
 * meter, a vertical load strip on the door */
function Cubicle({ d, w, h, pal, mats, meter, lamp }: { d: DeviceDef; w: number; h: number; pal: Palette3D; mats: Mats; meter?: string; lamp: () => string }) {
  const handle = useStateMat(pal, lamp);
  const strip = useStateMat(pal, () => loadColour(pal, meter ? tags.num(`${meter}.load`) : 0));
  const stripRef = useRef<THREE.Mesh | null>(null);
  const sh = h * 0.55;
  useFrame(() => {
    const m = stripRef.current;
    if (!m || !meter) return;
    const f = Math.max(0.02, Math.min(110, tags.num(`${meter}.load`)) / 110);
    m.scale.y = sh * f;
    m.position.y = h * 0.2 + (sh * f) / 2;
  });
  const depth = 0.5;
  return (
    <group>
      <mesh position={[0, h / 2, 0]} material={mats.body} castShadow receiveShadow><boxGeometry args={[depth, h, w - 0.02]} /></mesh>
      {/* door recess line and the handle */}
      <mesh position={[depth / 2 + 0.004, h / 2, 0]} material={mats.dark}><boxGeometry args={[0.006, h - 0.12, w - 0.1]} /></mesh>
      <mesh position={[depth / 2 + 0.006, h / 2, 0]} material={mats.body}><boxGeometry args={[0.008, h - 0.16, w - 0.14]} /></mesh>
      <mesh position={[depth / 2 + 0.03, h * 0.82, -w * 0.18]} material={handle}><boxGeometry args={[0.04, 0.16, 0.08]} /></mesh>
      {meter && <mesh ref={(m) => { stripRef.current = m; }} position={[depth / 2 + 0.016, h * 0.4, w * 0.22]} material={strip}><boxGeometry args={[0.012, 1, 0.05]} /></mesh>}
      <Outline id={d.id} size={[depth + 0.1, h + 0.1, w + 0.06]} y={h / 2} pal={pal} />
    </group>
  );
}

// ---------------------------------------------------------------- switchboard rows
type Slot = { id: string; w: number; h?: number; meter?: string; lamp?: "breaker" | "inverter" | "neutral" };
/** cubicles in a row from `start` (ft) along +y, backs against x = `x` (ft), facing `face` (+1 east, -1 west) */
function Row({ slots, x, start, face, pal, mats, devices }: { slots: Slot[]; x: number; start: number; face: 1 | -1; pal: Palette3D; mats: Mats; devices: Map<string, DeviceDef> }) {
  let y = start;
  return (
    <>
      {slots.map((s) => {
        const d = devices.get(s.id);
        const wf = s.w / 0.3048;
        const cy = y + wf / 2;
        y += wf;
        if (!d) return null;
        const lamp = s.lamp === "inverter"
          ? () => { const st = tags.str(`${d.id}.status`); return st === "fault" ? pal.p2 : st === "offline" ? pal.fault : st === "normal" && tags.num(`${d.id}.kw`) > 0 ? pal.accent : pal.devOff; }
          : s.lamp === "neutral" ? () => pal.pinNeutral : () => breakerColour(pal, d.id);
        return (
          <group key={s.id} position={[X(x), 0, Z(cy)]} rotation={[0, face === 1 ? 0 : Math.PI, 0]} {...pick(d.id, d.floor)}>
            <Cubicle d={d} w={s.w} h={s.h ?? 2.0} pal={pal} mats={mats} meter={s.meter} lamp={lamp} />
          </group>
        );
      })}
    </>
  );
}

const LV = "RF.LV.EN.";
/** the main LV switchboard (RF-LV, 3.3 × 5.9 m): incomers, ATS, PV, inverters and PFI against the west wall facing east;
 * the twelve outgoing feeders against the east wall facing west */
const ROW_A: Slot[] = [
  { id: `${LV}ACBI1`, w: 0.8, meter: `${LV}EMI1` },
  { id: `${LV}ACBI2`, w: 0.8, meter: `${LV}EMI2` },
  { id: `${LV}ATS01`, w: 0.6, lamp: "neutral" },
  { id: `${LV}MCCBPV`, w: 0.45, meter: `${LV}EMPV` },
  { id: `${LV}INV1`, w: 0.6, h: 1.1, lamp: "inverter" },
  { id: `${LV}INV2`, w: 0.6, h: 1.1, lamp: "inverter" },
  { id: `${LV}PFI`, w: 0.8, lamp: "neutral" },
];
const ROW_B: Slot[] = Array.from({ length: 12 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  return { id: `${LV}F${n}`, w: 0.45, meter: `${LV}EMF${n}` };
});
/** the generator switchboard on the site: the two generator ACBs */
const GEN_ROW: Slot[] = [
  { id: "SITE.GEN.EN.ACBG1", w: 0.8, meter: "SITE.GEN.EN.EMG1" },
  { id: "SITE.GEN.EN.ACBG2", w: 0.8, meter: "SITE.GEN.EN.EMG2" },
];

// ---------------------------------------------------------------- distribution boards and UPS
/** a floor-standing distribution board: its breaker's state on the handle, the board's load on the strip */
function DbCabinet({ d, pal, mats }: { d: DeviceDef; pal: Palette3D; mats: Mats }) {
  return <Cubicle d={d} w={0.7} h={1.3} pal={pal} mats={mats} meter={d.id} lamp={() => breakerColour(pal, `${d.id}CB`)} />;
}
/** a UPS tower: online is the accent (supplying), on battery orange, on bypass amber, a fault red */
function UpsTower({ d, pal, mats }: { d: DeviceDef; pal: Palette3D; mats: Mats }) {
  const lamp = () => { const s = tags.str(`${d.id}.status`); return s === "fault" ? pal.p1 : s === "battery" ? pal.p2 : s === "bypass" ? pal.p3 : s === "online" ? pal.accent : pal.devOff; };
  return <Cubicle d={d} w={0.6} h={1.5} pal={pal} mats={mats} meter={d.id} lamp={lamp} />;
}

/** the energy equipment on one floor (inside the floor's group, so it follows explode and cut) */
export function EnergyPlant({ floor, pal }: { floor: FloorId; pal: Palette3D }) {
  const reg = useLive((s) => s.registry);
  const devices = useMemo(() => new Map((reg?.devices ?? []).filter((d) => d.system === "energy").map((d) => [d.id, d])), [reg]);
  const boards = useMemo(() => [...devices.values()].filter((d) => d.floor === floor && d.pos && d.kind === "meter" && (d.meta as { db?: boolean } | undefined)?.db), [devices, floor]);
  const ups = useMemo(() => [...devices.values()].filter((d) => d.floor === floor && d.pos && d.kind === "ups"), [devices, floor]);
  const mats = useMemo<Mats>(() => ({
    body: new THREE.MeshStandardMaterial({ color: pal.dev, roughness: 0.6 }),
    dark: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.7 }),
  }), [pal]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  // boards that share a spot stand side by side
  const seen = new Map<string, number>();
  return (
    <group>
      {floor === "RF" && (
        <>
          <Row slots={ROW_A} x={141.2} start={61.2} face={1} pal={pal} mats={mats} devices={devices} />
          <Row slots={ROW_B} x={150.4} start={61.2} face={-1} pal={pal} mats={mats} devices={devices} />
        </>
      )}
      {floor === "SITE" && <Row slots={GEN_ROW} x={192} start={110.4} face={-1} pal={pal} mats={mats} devices={devices} />}
      {boards.map((d) => {
        const k = `${d.pos![0]},${d.pos![1]}`;
        const i = seen.get(k) ?? 0;
        seen.set(k, i + 1);
        return (
          <group key={d.id} position={[X(d.pos![0]) + i * 0.8, 0, Z(d.pos![1])]} {...pick(d.id, d.floor)}>
            <DbCabinet d={d} pal={pal} mats={mats} />
          </group>
        );
      })}
      {ups.map((d) => (
        <group key={d.id} position={[X(d.pos![0]), 0, Z(d.pos![1])]} {...pick(d.id, d.floor)}>
          <UpsTower d={d} pal={pal} mats={mats} />
        </group>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------- cables
// WAPDA supply (the switch room in the south-east corner) along the site edge to the transformer kiosk, then into the
// building beside the generator trench, and up the north wall over the roof to the LV room (exterior view only).
// Power moves while the supply is closed through and carrying load; on the generators the riser runs orange, as the
// generator trench does.
const onGrid = () => tags.str(`${LV}ACBI1.state`) === "closed";
const onGen = () => tags.str(`${LV}ACBI2.state`) === "closed";
const txLoad = () => tags.num("SITE.TX.EN.TX01.load");
const RISER = 2;
function cableRuns(): Run[] {
  const roof = ELEV.RF + 0.3;
  return [
    { pts: [[258, -21, 0.15], [230, -21, 0.15], [230, 100, 0.15], [121, 100, 0.15], [121, 112, 0.15]], r: 0.07, flow: () => (tags.str("SITE.WAPDA.EN.VCB01.state") === "closed" ? txLoad() : 0) },
    { pts: [[117, 112, 0.15], [117, 96, 0.15], [117, 92.6, 0.15]], r: 0.07, flow: () => (onGrid() ? txLoad() : 0) },
    { pts: [[117, 93.6, 0.15], [117, 93.6, roof], [146, 93.6, roof], [146, 91.5, roof]], r: 0.07, flow: () => (onGrid() || onGen() ? 60 : 0) },
  ];
}

export function EnergyCables({ pal }: { pal: Palette3D }) {
  const mode = useView((s) => s.mode);
  const runs = useMemo(cableRuns, []);
  const shown = runs.filter((_, i) => i !== RISER || mode === "exterior");
  return <PipeRuns runs={shown} pal={pal} pipe={pal.devDark} dot={() => (onGen() && !onGrid() ? pal.p2 : pal.accent)} spacing={2.4} />;
}
