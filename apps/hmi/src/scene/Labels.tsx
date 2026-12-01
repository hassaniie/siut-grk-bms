"use client";
import { Html } from "@react-three/drei";
import { useLoader, useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import type { FloorId, Priority } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { useLive } from "@/data/live";
import { useView } from "@/state/view";
import { cx } from "@/ui";
import { PriorityMark } from "@/ui/primitives";
import { CUT, floorAnim, interiorMode } from "./floorState";
import { H, X, Z } from "./geo";
import type { Palette3D } from "./palette";
import { GpuRoomLabels } from "./RoomLabels";

type BF = "GF" | "FF" | "RF";

// drei <Html> creates its own React root and throws (React 19) when it unmounts during a commit.
// Every label is therefore mounted once and shown / hidden with CSS — nothing unmounts in normal use —
// and all labels render into one stable container (mounted before the canvas) so drei never has to
// re-create a label when it discovers the canvas' parent element after the first render.
export const labelPortal: { current: HTMLDivElement | null } = { current: null };
const portal = labelPortal as React.MutableRefObject<HTMLElement>;

/** aircenter-style floor markers on the building (exterior & exploded views) */
export function FloorBadges({ hidden }: { hidden?: boolean }) {
  const mode = useView((s) => s.mode);
  const alarms = useLive((s) => s.alarms);
  const reg = useLive((s) => s.registry);
  const hover = useView((s) => s.hover);
  const counts = useMemo(() => {
    const m: Record<string, Partial<Record<Priority, number>>> = { GF: {}, FF: {}, RF: {}, SITE: {} };
    for (const a of Object.values(alarms)) if (a.state !== "SHELVED") m[a.floor][a.priority] = (m[a.floor][a.priority] ?? 0) + 1;
    return m;
  }, [alarms]);
  const show = Boolean(reg) && !hidden && (mode === "exterior" || mode === "exploded");
  return (
    <>
      {(["GF", "FF", "RF"] as BF[]).map((f) => (
        <FloorBadge key={f} f={f} counts={counts[f]} hot={hover?.kind === "floor" && hover.id === f} show={show} />
      ))}
    </>
  );
}
function FloorBadge({ f, counts, hot, show }: { f: BF; counts: Partial<Record<Priority, number>>; hot: boolean; show: boolean }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (g.current) g.current.position.y = floorAnim.y[f] + (f === "RF" ? H(14) : H(10));
  });
  const top = ([1, 2, 3, 4] as Priority[]).find((p) => counts[p]);
  return (
    <group ref={g} position={[X(206), 0, Z(2)]}>
      <Html portal={portal} center zIndexRange={[20, 0]} style={{ pointerEvents: show ? "auto" : "none", display: show ? undefined : "none" }}>
        <button
          onClick={() => useView.getState().selectFloor(f)}
          onPointerEnter={(e) => useView.getState().setHover({ kind: "floor", id: f, x: (e.target as HTMLElement).getBoundingClientRect().left, y: 0 })}
          onPointerLeave={() => useView.getState().setHover(null)}
          className={cx("touch-hit flex items-center gap-1.5 whitespace-nowrap rounded-xs border border-line-2 px-2 py-1 text-2xs font-semibold tracking-wider shadow-elev-2 transition-colors", hot ? "bg-ink text-ink-inv" : "bg-panel-2 text-ink")}
        >
          {f}
          {top && <PriorityMark p={top} size={12} />}
        </button>
      </Html>
    </group>
  );
}

/**
 * room names when a floor is cut open: drawn by the GPU (G5, ./RoomLabels), with the hovered or selected room's
 * name in HTML on top
 */
export function RoomLabels({ hidden }: { hidden?: boolean }) {
  const mode = useView((s) => s.mode);
  const floor = useView((s) => s.floor);
  const interior = interiorMode(mode, floor);
  const active = !hidden && (interior || floor === "SITE");
  return (
    <>
      <GpuRoomLabels hidden={hidden} />
      <FocusLabel show={active} />
    </>
  );
}
/** single persistent label that follows the hovered / selected room */
function FocusLabel({ show }: { show: boolean }) {
  const hover = useView((s) => s.hover);
  const selection = useView((s) => s.selection);
  const id = hover?.kind === "room" ? hover.id : selection?.kind === "room" ? selection.id : null;
  const r = id ? ROOMS.get(id) : null;
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (!g.current) return;
    if (!r) { g.current.visible = false; return; }
    g.current.visible = true;
    g.current.position.set(X(r.c[0]), (r.floor === "SITE" ? 0 : floorAnim.y[r.floor as BF]) + CUT + 0.6, Z(r.c[1]));
  });
  return (
    <group ref={g}>
      <Html portal={portal} center zIndexRange={[12, 0]} style={{ pointerEvents: "none", display: show && r ? undefined : "none" }}>
        <div className={cx("whitespace-nowrap rounded-xs bg-ink px-1.5 py-0.5 text-center text-xs uppercase tracking-wider text-ink-inv", !r && "opacity-0")}>
          {r?.room.name ?? ""}
        </div>
      </Html>
    </group>
  );
}

/** the original CAD plan draped on the slab (verification / operator layer) */
export function CadUnderlay({ pal }: { pal: Palette3D }) {
  const { underlay, mode, floor } = useView();
  const interior = interiorMode(mode, floor);
  if (!underlay || !interior) return null;
  const floors: BF[] = mode === "exploded" ? ["GF", "FF", "RF"] : floor && floor !== "SITE" ? [floor as BF] : [];
  return (
    <>
      {floors.map((f) => (
        <UnderlayPlane key={f} f={f} pal={pal} />
      ))}
    </>
  );
}
function UnderlayPlane({ f, pal }: { f: BF; pal: Palette3D }) {
  const tex = useLoader(THREE.TextureLoader, `/plans/${f.toLowerCase()}.png`);
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (g.current) g.current.position.y = floorAnim.y[f] + CUT + 0.03;
  });
  const w = H(204), h = H(96.5);
  return (
    <group ref={g}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[X(100), 0, Z(46.25)]} raycast={() => null}>
        <planeGeometry args={[w, h]} />
        <meshBasicMaterial map={tex} transparent opacity={0.7} color={pal.ink} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  );
}
export type { FloorId };
