"use client";
// Exterior incident beacons (U1). From outside the building an incident would otherwise show only as a floor badge;
// a beacon stands over the room or plant where it started, so an operator sees what and where at a glance from the
// overview and can fly to it in one click. One mast per open incident (most severe first, at most six):
// - the head is the priority's shape and colour (P1 diamond, P2 triangle, P3 square, P4 circle), as everywhere else;
// - it pulses, with a ring spreading on the roof, while any of its alarms is unacknowledged, and stands steady once
//   all are acknowledged; an incident that has cleared but is still to be acknowledged shows as an outline.
import { Html } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Incident, Priority } from "@bms/shared";
import { pointInPoly } from "@bms/shared";
import { FLOORS, ROOMS } from "@/data/building";
import { unackedOf, useIncidents } from "@/data/incidents";
import { simNow, useLive } from "@/data/live";
import { ago } from "@/lib/format";
import { locateIncident } from "@/shell/AlarmBanner";
import { useView } from "@/state/view";
import { Tooltip } from "@/ui";
import { PriorityMark } from "@/ui/primitives";
import { floorAnim } from "./floorState";
import { markMotion } from "./frames";
import { X, Z } from "./geo";
import { labelPortal } from "./Labels";
import type { Palette3D } from "./palette";

const SLOTS = 6;
/** mast height above the roof (m) */
const RISE = 7;
const portal = labelPortal as React.MutableRefObject<HTMLElement>;

const HEADS: Record<Priority, THREE.BufferGeometry> = {
  1: new THREE.OctahedronGeometry(0.85),
  2: new THREE.ConeGeometry(0.95, 1.5, 3),
  3: new THREE.BoxGeometry(1.2, 1.2, 1.2),
  4: new THREE.SphereGeometry(0.7, 20, 14),
};
const MAST = new THREE.CylinderGeometry(0.05, 0.05, RISE, 6).translate(0, RISE / 2, 0);
const RING = new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2);

interface Placed {
  inc: Incident;
  x: number;
  z: number;
  /** what it stands on: the main roof, the single-storey roof (ground floor only below), or the site */
  base: "RF" | "FF" | "ground";
}

function place(i: Incident): Placed | null {
  const d = i.device ? useLive.getState().registry?.deviceById.get(i.device) : undefined;
  const r = i.room ? ROOMS.get(i.room) : undefined;
  const at: [number, number] | null = d?.pos ? [d.pos[0], d.pos[1]] : r ? [r.c[0], r.c[1]] : null;
  if (!at) return null;
  const floor = d?.floor ?? r?.floor;
  const base = floor === "SITE" ? "ground" : pointInPoly(at, FLOORS.FF.outline) ? "RF" : "FF";
  return { inc: i, x: X(at[0]), z: Z(at[1]), base };
}

export function Beacons({ pal, pip }: { pal: Palette3D; pip?: boolean }) {
  const incidents = useIncidents();
  const mode = useView((s) => s.mode);
  // keep the labels' ages current
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  const show = mode === "exterior" || mode === "exploded";
  const placed = useMemo(() => {
    const out: Placed[] = [];
    for (const i of incidents) {
      if (i.state !== "active" && i.acked) continue; // cleared and acknowledged: closing, nothing to point at
      const p = place(i);
      if (p) out.push(p);
      if (out.length === SLOTS) break;
    }
    return out;
  }, [incidents]);
  // every slot stays mounted (drei <Html> must not unmount mid-commit); empty ones are hidden
  return (
    <>
      {Array.from({ length: SLOTS }, (_, k) => (
        <Beacon key={k} item={show ? placed[k] : undefined} pal={pal} labels={!pip} />
      ))}
    </>
  );
}

function Beacon({ item, pal, labels }: { item?: Placed; pal: Palette3D; labels: boolean }) {
  const g = useRef<THREE.Group>(null);
  const head = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const alarms = useLive((s) => s.alarms);
  const cleared = item?.inc.state === "cleared";
  // pulses only while something is happening and unacknowledged; cleared-but-unacknowledged is an outline, steady (as in the banner)
  const unack = item && !cleared ? unackedOf(item.inc, alarms).length > 0 : false;
  const p = (item?.inc.priority ?? 4) as Priority;
  const color = pal[`p${p}` as "p1"];
  useFrame(({ clock }) => {
    const grp = g.current;
    if (!grp || !item) return;
    grp.position.set(item.x, item.base === "ground" ? 0.15 : floorAnim.y[item.base] + 1.3, item.z);
    const t = clock.elapsedTime;
    if (head.current) {
      head.current.rotation.y = unack ? t * 1.6 : 0;
      const s = unack ? 1 + 0.18 * Math.sin(t * 7) : 1;
      head.current.scale.setScalar(s);
    }
    if (ring.current) {
      const ph = (t * 0.7) % 1;
      ring.current.scale.setScalar(1 + ph * 5);
      (ring.current.material as THREE.MeshBasicMaterial).opacity = unack ? 0.7 * (1 - ph) : 0;
    }
    if (unack) markMotion(30);
  });
  const go = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta <= 6 && item) locateIncident(item.inc);
  };
  const label = item ? `${item.inc.title} · ${item.inc.where}` : "";
  return (
    <group ref={g} visible={Boolean(item)}>
      <mesh geometry={MAST} raycast={() => null}>
        <meshBasicMaterial color={color} transparent opacity={0.75} toneMapped={false} />
      </mesh>
      <mesh ref={head} geometry={HEADS[p]} position={[0, RISE + 0.9, 0]} onClick={go} onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = "pointer"; }} onPointerOut={() => { document.body.style.cursor = ""; }}>
        <meshBasicMaterial color={color} wireframe={cleared} toneMapped={false} />
      </mesh>
      <mesh ref={ring} geometry={RING} position={[0, 0.05, 0]} raycast={() => null}>
        <meshBasicMaterial color={color} transparent opacity={0} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>
      <Html portal={portal} center position={[0, RISE + 2.6, 0]} zIndexRange={[19, 0]} style={{ pointerEvents: item && labels ? "auto" : "none", display: item && labels ? undefined : "none" }}>
        <Tooltip content={item ? `${label}: show it on the model` : ""} describe={false}>
          <button
            onClick={() => item && locateIncident(item.inc)}
            className="touch-hit flex max-w-64 items-center gap-1.5 whitespace-nowrap rounded-xs border border-line-2 bg-panel-2 px-2 py-1 text-xs font-semibold text-ink shadow-elev-2"
            aria-label={item ? `Incident ${item.inc.id}: ${label}. Show it on the model` : undefined}
          >
            {item && <PriorityMark p={p} size={12} blink={unack} hollow={cleared} />}
            <span className="truncate">{item?.inc.title}</span>
            {item && <span className="num font-normal text-ink-3">{ago(item.inc.openedAt, simNow())}</span>}
          </button>
        </Tooltip>
      </Html>
    </group>
  );
}
