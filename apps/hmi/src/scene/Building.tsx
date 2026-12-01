"use client";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { FloorId, Priority } from "@bms/shared";
import { roomAlarmMap } from "@/data/alarms";
import { BUILDING, FLOORS, ROOMS, WALLS, roomsOn } from "@/data/building";
import { useLive } from "@/data/live";
import { useView } from "@/state/view";
import { CUT, ELEV, floorAnim, floorVisible, interiorMode, targetY } from "./floorState";
import { buildFacade, flatGeometry, H, prismsGeometry, rect, ringGeometry, slabGeometry, textTexture, X, Z } from "./geo";
import type { Palette3D } from "./palette";
import { FloorPins } from "./Pins";
import { markMotion } from "./frames";
import { roomVisual } from "./overlay";
import { BLACK } from "./physical";
import { RoofTank } from "./WaterPlant";

type BF = Exclude<FloorId, "SITE">;
const FLOOR_IDS: BF[] = ["GF", "FF", "RF"];

/**
 * G3 x-ray: the exterior shell as a faint ghost (no shadows, no picking) so the rooms in alarm, drawn as solid volumes
 * in their priority colour, can be seen and clicked through it.
 */
export function Ghost({ color, opacity = 0.14 }: { color: string; opacity?: number }) {
  return <meshStandardMaterial color={color} roughness={0.9} transparent opacity={opacity} depthWrite={false} />;
}
const noPick = () => null;

export function Building({ pal, xray = false }: { pal: Palette3D; xray?: boolean }) {
  return (
    <group>
      {FLOOR_IDS.map((f) => (
        <FloorGroup key={f} f={f} pal={pal} xray={xray} />
      ))}
      <Canopies pal={pal} />
    </group>
  );
}

function FloorGroup({ f, pal, xray }: { f: BF; pal: Palette3D; xray: boolean }) {
  const ref = useRef<THREE.Group>(null);
  const mode = useView((s) => s.mode);
  const sel = useView((s) => s.floor);
  const visible = floorVisible(f, mode, sel);
  const interior = interiorMode(mode, sel);
  useFrame((_, dt) => {
    const g = ref.current;
    if (!g) return;
    const ty = targetY(f, mode, sel);
    if (Math.abs(ty - g.position.y) > 0.002) markMotion(60); // floors still moving apart or together
    g.position.y += (ty - g.position.y) * Math.min(1, dt * 6);
    floorAnim.y[f] = g.position.y;
  });
  // a floor that hides drops the hover it held: its room tiles and devices unmount (below) before they can clear it
  useEffect(() => {
    if (visible) return;
    const { hover, setHover } = useView.getState();
    const on = hover?.kind === "room" ? ROOMS.get(hover.id)?.floor : hover?.kind === "device" ? useLive.getState().registry?.deviceById.get(hover.id)?.floor : undefined;
    if (on === f) setHover(null);
  }, [visible, f]);
  return (
    <group ref={ref} position={[0, ELEV[f], 0]} visible={visible}>
      {f === "RF" ? <RoofLevel pal={pal} interior={interior} xray={xray} /> : <OccupiedFloor f={f} pal={pal} interior={interior} xray={xray} />}
      {/* the pointer still raycasts invisible meshes, so a hidden floor mounts no room tiles or devices: otherwise the
          floors hidden above (or below) the open one would take its hovers and clicks */}
      {visible && interior && <RoomTiles f={f} pal={pal} />}
      {xray && <XrayRooms f={f} pal={pal} />}
      {visible && <FloorPins floor={f} />}
    </group>
  );
}

// ---------------- GF / FF ----------------
function OccupiedFloor({ f, pal, interior, xray }: { f: "GF" | "FF"; pal: Palette3D; interior: boolean; xray: boolean }) {
  const fl = FLOORS[f];
  const slab = useMemo(() => slabGeometry(fl.outline, fl.voids.map(rect), 0.32), [fl]);
  const walls = useMemo(() => prismsGeometry(WALLS[f].walls, CUT, 0), [f]);
  const fixtures = useMemo(() => prismsGeometry(WALLS[f].fixtures, 0.55, 0), [f]);
  const facade = useMemo(() => buildFacade(fl.outline, fl.height, f), [fl, f]);
  const shell = useMemo(() => prismsGeometry(facade.walls, H(fl.height), 0), [facade, fl.height]);
  const brick = useMemo(() => prismsGeometry(facade.brickWalls, H(fl.height), 0), [facade, fl.height]);
  const hover = useView((s) => s.hover);
  const hot = hover?.kind === "floor" && hover.id === f;
  return (
    <group>
      <mesh geometry={slab} receiveShadow castShadow={!xray} raycast={xray ? noPick : undefined}>
        {xray ? <Ghost key="g" color={pal.slab} opacity={0.24} /> : <meshStandardMaterial key="s" color={pal.slab} roughness={0.95} />}
      </mesh>
      {interior ? (
        <>
          <mesh geometry={walls} castShadow receiveShadow>
            <meshStandardMaterial color={pal.wallCut} roughness={0.9} />
          </mesh>
          <mesh geometry={fixtures}>
            <meshStandardMaterial color={pal.fixture} roughness={1} />
          </mesh>
        </>
      ) : (
        <FacadeShell f={f} shell={shell} brick={brick} glass={facade.glass} piers={facade.piers} pal={pal} hot={hot} xray={xray} />
      )}
    </group>
  );
}

function FacadeShell({ f, shell, brick, glass, piers, pal, hot, xray }: { f: BF; shell: THREE.BufferGeometry; brick: THREE.BufferGeometry; glass: THREE.Matrix4[]; piers: THREE.Matrix4[]; pal: Palette3D; hot: boolean; xray: boolean }) {
  const glassRef = useRef<THREE.InstancedMesh>(null);
  const pierRef = useRef<THREE.InstancedMesh>(null);
  const glassMat = useRef<THREE.MeshStandardMaterial>(null);
  useEffect(() => {
    glass.forEach((m, i) => glassRef.current?.setMatrixAt(i, m));
    if (glassRef.current) glassRef.current.instanceMatrix.needsUpdate = true;
    piers.forEach((m, i) => pierRef.current?.setMatrixAt(i, m));
    if (pierRef.current) pierRef.current.instanceMatrix.needsUpdate = true;
  }, [glass, piers]);
  // windows glow warmly at night in proportion to the floor's lighting
  useFrame(() => {
    const m = glassMat.current;
    if (!m) return;
    const glow = (globalThis as { __bmsNight?: number }).__bmsNight ?? 0;
    const lvl = (globalThis as { __bmsFloorLight?: Record<string, number> }).__bmsFloorLight?.[f] ?? 0.5;
    m.emissive.set(pal.light);
    m.emissiveIntensity = glow * (0.15 + lvl * 0.75);
  });
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    useView.getState().setHover({ kind: "floor", id: f, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
  };
  const onOut = () => {
    const h = useView.getState().hover;
    if (h?.kind === "floor" && h.id === f) useView.getState().setHover(null);
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > 6) return;
    useView.getState().selectFloor(f);
  };
  const tint = hot ? pal.hover : undefined;
  // in x-ray the shell is a ghost that neither casts shadows nor catches the pointer: the rooms behind it do
  const pick = xray ? noPick : undefined;
  return (
    <group onPointerMove={xray ? undefined : onMove} onPointerOut={xray ? undefined : onOut} onClick={xray ? undefined : onClick}>
      <mesh geometry={shell} castShadow={!xray} receiveShadow raycast={pick}>
        {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={tint ?? pal.clad} roughness={0.92} emissive={hot ? pal.accent : BLACK} emissiveIntensity={hot ? 0.12 : 0} />}
      </mesh>
      <mesh geometry={brick} castShadow={!xray} receiveShadow raycast={pick}>
        {xray ? <Ghost key="g" color={pal.brick} /> : <meshStandardMaterial key="s" color={tint ?? pal.brick} roughness={0.95} emissive={hot ? pal.accent : BLACK} emissiveIntensity={hot ? 0.12 : 0} />}
      </mesh>
      <instancedMesh ref={pierRef} args={[undefined, undefined, Math.max(1, piers.length)]} castShadow={!xray} raycast={pick}>
        <boxGeometry />
        {xray ? <Ghost key="g" color={pal.brick} /> : <meshStandardMaterial key="s" color={tint ?? pal.brick} roughness={0.95} />}
      </instancedMesh>
      <instancedMesh ref={glassRef} args={[undefined, undefined, Math.max(1, glass.length)]} raycast={pick}>
        <boxGeometry />
        {xray ? <Ghost key="g" color={pal.glass} opacity={0.08} /> : <meshStandardMaterial key="s" ref={glassMat} color={pal.glass} roughness={0.25} metalness={0.35} />}
      </instancedMesh>
    </group>
  );
}

// ---------------- Roof level ----------------
function RoofLevel({ pal, interior, xray }: { pal: Palette3D; interior: boolean; xray: boolean }) {
  const rf = FLOORS.RF;
  const slab = useMemo(() => slabGeometry(rf.outline, [], 0.4), [rf]);
  const parapet = useMemo(() => ringGeometry(rf.outline, 0.7, H(3.3), 0), [rf]);
  const pentH = H(rf.height);
  const pent = useMemo(() => prismsGeometry([rf.penthouse!.flat()], interior ? CUT : pentH, 0), [rf, interior, pentH]);
  const pentWalls = useMemo(() => prismsGeometry(WALLS.RF.walls.filter((q) => inside(q, rf.penthouse!) || inside(q, rf.stairHead!)), CUT, 0), [rf]);
  const stair = useMemo(() => prismsGeometry([rf.stairHead!.flat()], interior ? CUT : pentH + H(2), 0), [rf, interior, pentH]);
  const tank = rf.tank!;
  // Water view: the overhead tank is drawn see-through with its level (WaterPlant), on the cut walls in the floor views
  const waterTank = useView((s) => s.system === "water") && !xray;
  const sign = useMemo(() => textTexture([{ text: "SIUT", size: 230, weight: 700 }, { text: "TRUST HOSPITAL", size: 70, weight: 600 }], 1024, 512, pal.sign), [pal.sign]);
  const hover = useView((s) => s.hover);
  const hot = hover?.kind === "floor" && hover.id === "RF";
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    if (interior || xray) return;
    e.stopPropagation();
    useView.getState().setHover({ kind: "floor", id: "RF", x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
  };
  const pick = xray ? noPick : undefined;
  return (
    <group onPointerMove={onMove} onPointerOut={() => useView.getState().hover?.id === "RF" && useView.getState().setHover(null)} onClick={(e) => { if (interior || xray || e.delta > 6) return; e.stopPropagation(); useView.getState().selectFloor("RF"); }}>
      <mesh geometry={slab} receiveShadow castShadow={!xray} raycast={pick}>
        {xray ? <Ghost key="g" color={pal.roof} opacity={0.24} /> : <meshStandardMaterial key="s" color={pal.roof} roughness={0.95} emissive={hot ? pal.accent : BLACK} emissiveIntensity={hot ? 0.1 : 0} />}
      </mesh>
      <mesh geometry={parapet} castShadow={!xray} receiveShadow raycast={pick}>
        {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={pal.clad} roughness={0.9} />}
      </mesh>
      {interior ? (
        <mesh geometry={pentWalls} castShadow>
          <meshStandardMaterial color={pal.wallCut} roughness={0.9} />
        </mesh>
      ) : (
        <>
          <mesh geometry={pent} castShadow={!xray} receiveShadow raycast={pick}>
            {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={hot ? pal.hover : pal.clad} roughness={0.9} />}
          </mesh>
          <mesh geometry={stair} castShadow={!xray} receiveShadow raycast={pick}>
            {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={pal.clad} roughness={0.9} />}
          </mesh>
          {/* overhead water tank on the penthouse roof */}
          {!waterTank && <mesh position={[X((tank.rect[0] + tank.rect[2]) / 2), pentH + H(tank.height) / 2, Z((tank.rect[1] + tank.rect[3]) / 2)]} castShadow={!xray} raycast={pick}>
            <boxGeometry args={[H(tank.rect[2] - tank.rect[0]), H(tank.height), H(tank.rect[3] - tank.rect[1])]} />
            {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={pal.clad} roughness={0.85} />}
          </mesh>}
          {/* SIUT sign on the penthouse south face */}
          {!xray && (
            <mesh position={[X(171), pentH * 0.58, Z(59.3) + 0.06]}>
              <planeGeometry args={[H(20), H(10)]} />
              <meshBasicMaterial map={sign} transparent toneMapped={false} />
            </mesh>
          )}
        </>
      )}
      {waterTank && <RoofTank rect={tank.rect} height={tank.height} base={interior ? CUT : pentH} pal={pal} cut={interior} />}
      <SolarArrays pal={pal} />
    </group>
  );
}
const inside = (q: number[], poly: [number, number][]) => {
  const cx = (q[0] + q[2] + q[4] + q[6]) / 4, cy = (q[1] + q[3] + q[5] + q[7]) / 4;
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  return cx > Math.min(...xs) - 1 && cx < Math.max(...xs) + 1 && cy > Math.min(...ys) - 1 && cy < Math.max(...ys) + 1;
};

function SolarArrays({ pal }: { pal: Palette3D }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mats = useMemo(() => {
    const out: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.26, 0, 0));
    for (const arr of FLOORS.RF.solar ?? [])
      for (const [x0, y0, x1, y1] of arr.rows) {
        const nx = Math.floor((x1 - x0) / 3.6), ny = Math.max(1, Math.floor((y1 - y0) / 7));
        for (let i = 0; i < nx; i++)
          for (let j = 0; j < ny; j++) {
            const cx = x0 + (i + 0.5) * ((x1 - x0) / nx), cy = y0 + (j + 0.5) * ((y1 - y0) / ny);
            out.push(new THREE.Matrix4().compose(new THREE.Vector3(X(cx), 0.55, Z(cy)), q, new THREE.Vector3(H(3.4), 0.05, H(6.5))));
          }
      }
    return out;
  }, []);
  useEffect(() => {
    mats.forEach((m, i) => ref.current?.setMatrixAt(i, m));
    if (ref.current) ref.current.instanceMatrix.needsUpdate = true;
  }, [mats]);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(() => {
    const pv = (globalThis as { __bmsPv?: number }).__bmsPv ?? 0;
    if (mat.current) mat.current.emissiveIntensity = pv * 0.35;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, mats.length]} castShadow receiveShadow>
      <boxGeometry />
      <meshStandardMaterial ref={mat} color={pal.solar} roughness={0.35} metalness={0.4} emissive={pal.accent} emissiveIntensity={0} />
    </instancedMesh>
  );
}

function Canopies({ pal }: { pal: Palette3D }) {
  const mode = useView((s) => s.mode);
  if (mode !== "exterior") return null;
  return (
    <group>
      {BUILDING.canopies.map((c) => (
        <mesh key={c.id} position={[X((c.rect[0] + c.rect[2]) / 2), H(c.z) + H(c.t) / 2, Z((c.rect[1] + c.rect[3]) / 2)]} castShadow receiveShadow>
          <boxGeometry args={[H(c.rect[2] - c.rect[0]), H(c.t), H(c.rect[3] - c.rect[1])]} />
          <meshStandardMaterial color={pal.canopy} roughness={0.8} />
        </mesh>
      ))}
      {/* ambulance canopy columns */}
      {[[201, 21], [215, 21], [201, 39], [215, 39]].map(([x, y], i) => (
        <mesh key={i} position={[X(x), H(6.2), Z(y)]} castShadow>
          <boxGeometry args={[0.25, H(12.4), 0.25]} />
          <meshStandardMaterial color={pal.canopy} />
        </mesh>
      ))}
    </group>
  );
}

// ---------------- G3 x-ray: rooms in alarm ----------------
/**
 * every room on a floor with an active alarm in its priority colour: P1 and P2 as volumes most of the floor's height,
 * P3 and P4 as low tiles on the slab, so the urgent rooms stand out (unacknowledged ones pulse)
 */
export function XrayRooms({ f, pal }: { f: FloorId; pal: Palette3D }) {
  const alarms = useLive((s) => s.alarms);
  const hot = useMemo(() => [...roomAlarmMap(alarms)].filter(([room]) => ROOMS.get(room)?.floor === f), [alarms, f]);
  const h = f === "SITE" ? H(9) : H(FLOORS[f].height) * 0.72;
  return (
    <group>
      {hot.map(([room, a]) => (
        <XrayRoom key={room} id={room} p={a.p} unack={a.unack} pal={pal} h={h} />
      ))}
    </group>
  );
}
function XrayRoom({ id, p, unack, pal, h }: { id: string; p: Priority; unack: boolean; pal: Palette3D; h: number }) {
  const r = ROOMS.get(id)!;
  const hh = p <= 2 ? h : 0.45;
  const base = p <= 2 ? 0.28 : 0.12;
  const geo = useMemo(() => {
    const g = slabGeometry(r.poly, [], hh);
    g.translate(0, hh + 0.04, 0);
    return g;
  }, [r, hh]);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    const m = mat.current;
    if (!m) return;
    if (!unack) {
      m.emissiveIntensity = base;
      return;
    }
    markMotion(p === 1 ? 30 : 20);
    m.emissiveIntensity = base * 0.7 + (p <= 2 ? 0.45 : 0.2) * (0.5 + 0.5 * Math.sin(clock.elapsedTime * (p === 1 ? 7 : 3.2)));
  });
  const color = pal[`p${p}` as "p1"];
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    useView.getState().setHover({ kind: "room", id, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
  };
  const onOut = () => {
    const hv = useView.getState().hover;
    if (hv?.kind === "room" && hv.id === id) useView.getState().setHover(null);
  };
  return (
    <mesh geometry={geo} onPointerMove={onMove} onPointerOut={onOut} onClick={(e) => { e.stopPropagation(); if (e.delta > 6) return; useView.getState().selectRoom(id, r.floor); }}>
      <meshStandardMaterial ref={mat} color={color} emissive={color} emissiveIntensity={base} roughness={0.6} />
    </mesh>
  );
}

// ---------------- interactive room tiles ----------------
function RoomTiles({ f, pal }: { f: BF; pal: Palette3D }) {
  const rooms = useMemo(() => roomsOn(f), [f]);
  return (
    <group position={[0, 0.012, 0]}>
      {rooms.map((r, i) => (
        <RoomTile key={r.id} id={r.id} pal={pal} alt={i % 2 === 1} />
      ))}
    </group>
  );
}

export function RoomTile({ id, pal, alt }: { id: string; pal: Palette3D; alt?: boolean }) {
  const r = ROOMS.get(id)!;
  const geo = useMemo(() => flatGeometry(r.poly), [r]);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const base = useMemo(() => new THREE.Color(alt ? pal.tileAlt : pal.tile), [alt, pal]);
  const tmp = useMemo(() => new THREE.Color(), []);
  useFrame(({ clock }) => {
    const m = mat.current;
    if (!m) return;
    const v = roomVisual(id);
    const st = useView.getState();
    const selected = st.selection?.kind === "room" && st.selection.id === id;
    const hovered = st.hover?.kind === "room" && st.hover.id === id;
    m.color.copy(base);
    let em = 0;
    if (v) {
      tmp.set(v.color);
      if (v.pulse) markMotion(v.pulse === 2 ? 30 : 20);
      const pulse = v.pulse ? 0.55 + 0.45 * Math.sin(clock.elapsedTime * (v.pulse === 2 ? 7 : 3.2)) : 1;
      m.color.lerp(tmp, Math.min(1, v.mix * pulse));
      m.emissive.copy(tmp);
      em = v.glow * pulse;
    } else m.emissive.set(BLACK);
    if (selected || hovered) {
      tmp.set(pal.accent);
      m.color.lerp(tmp, selected ? 0.4 : 0.22);
      if (!v) m.emissive.copy(tmp);
      em = Math.max(em, selected ? 0.25 : 0.12);
    }
    m.emissiveIntensity = em;
  });
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    useView.getState().setHover({ kind: "room", id, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
  };
  const onOut = () => {
    const h = useView.getState().hover;
    if (h?.kind === "room" && h.id === id) useView.getState().setHover(null);
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > 6) return;
    useView.getState().selectRoom(id, r.floor);
  };
  return (
    <mesh geometry={geo} onPointerMove={onMove} onPointerOut={onOut} onClick={onClick} receiveShadow>
      <meshStandardMaterial ref={mat} color={pal.tile} roughness={0.97} />
    </mesh>
  );
}
