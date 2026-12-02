"use client";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { BUILDING, roomsOn } from "@/data/building";
import { tags } from "@/data/tags";
import { useView } from "@/state/view";
import { CUT } from "./floorState";
import { markMotion } from "./frames";
import { flatGeometry, H, prismsGeometry, rect, ringGeometry, shapeOf, X, Z } from "./geo";
import { FT } from "@bms/shared";
import { merge } from "./models/kit";
import type { Palette3D } from "./palette";
import { FloorPins } from "./Pins";
import { Ghost, RoomTile, XrayRooms } from "./Building";
import { UG_PIT, UG_ROOMS, UgTanks, WaterPipes } from "./WaterPlant";
import { EnergyCables } from "./EnergyPlant";

const SF = BUILDING.siteFeatures;

export function Site({ pal, xray = false }: { pal: Palette3D; xray?: boolean }) {
  const sys = useView((s) => s.system);
  const floor = useView((s) => s.floor);
  const mode = useView((s) => s.mode);
  const onSite = floor === "SITE";
  const hideSite = (mode === "floor" || mode === "plan") && floor !== "SITE" && floor !== null;
  const groundMat = useRef<THREE.MeshStandardMaterial>(null);
  const waterView = sys === "water";
  const groundGeo = useMemo(() => {
    // 220 x 150 m around the site; the open version has the tank pit cut out
    const hx = 110 / FT, hy = 75 / FT;
    const outer: [number, number][] = [[110 - hx, 45 - hy], [110 + hx, 45 - hy], [110 + hx, 45 + hy], [110 - hx, 45 + hy]];
    return { whole: new THREE.ShapeGeometry(shapeOf(outer)), open: new THREE.ShapeGeometry(shapeOf(outer, [rect(UG_PIT)])) };
  }, []);
  useEffect(() => () => { groundGeo.whole.dispose(); groundGeo.open.dispose(); }, [groundGeo]);
  return (
    <group>
      {/* ground; in the Water view it opens over the underground tank pit */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} geometry={waterView ? groundGeo.open : groundGeo.whole} receiveShadow>
        <meshStandardMaterial ref={groundMat} color={pal.ground} roughness={1} />
      </mesh>
      {!hideSite && (
        <>
          <Roads pal={pal} />
          <Boundary pal={pal} />
          <Trees pal={pal} />
          <ExteriorLights pal={pal} />
          <Equipment pal={pal} />
          {SF.buildings.map((b) =>
            b.id === "SUP" ? <SupportBlock key={b.id} pal={pal} cut={onSite || waterView} xray={xray && !onSite && !waterView} pit={waterView} /> : (
              <mesh key={b.id} position={[X((b.rect[0] + b.rect[2]) / 2), H(b.height) / 2, Z((b.rect[1] + b.rect[3]) / 2)]} castShadow={!xray} receiveShadow raycast={xray ? () => null : undefined}>
                <boxGeometry args={[H(b.rect[2] - b.rect[0]), H(b.height), H(b.rect[3] - b.rect[1])]} />
                {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={pal.clad} roughness={0.9} />}
              </mesh>
            ),
          )}
          {xray && !onSite && <XrayRooms f="SITE" pal={pal} />}
          <FloorPins floor="SITE" />
        </>
      )}
      {waterView && !hideSite && <UgTanks pal={pal} />}
      {waterView && !hideSite && <WaterPipes pal={pal} />}
      {sys === "energy" && !hideSite && <Trench pal={pal} />}
      {sys === "energy" && !hideSite && <EnergyCables pal={pal} />}
    </group>
  );
}

function Roads({ pal }: { pal: Palette3D }) {
  const geos = useMemo(() => SF.roads.map((r) => flatGeometry(r.poly)), []);
  const lines = useMemo(() => {
    const m: THREE.Matrix4[] = [];
    for (const p of SF.parking)
      for (let i = 0; i <= p.bays; i++) {
        const x = p.x0 + ((p.x1 - p.x0) * i) / p.bays;
        m.push(new THREE.Matrix4().compose(new THREE.Vector3(X(x), 0.035, Z(p.y + p.depth / 2)), new THREE.Quaternion(), new THREE.Vector3(0.09, 0.01, H(p.depth))));
      }
    for (let x = -70; x < 330; x += 14) m.push(new THREE.Matrix4().compose(new THREE.Vector3(X(x), 0.035, Z(-55.5)), new THREE.Quaternion(), new THREE.Vector3(H(7), 0.01, 0.12)));
    return m;
  }, []);
  const ref = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    lines.forEach((m, i) => ref.current?.setMatrixAt(i, m));
    if (ref.current) ref.current.instanceMatrix.needsUpdate = true;
  }, [lines]);
  return (
    <group>
      {geos.map((g, i) => (
        <mesh key={i} geometry={g} position={[0, 0.01 + i * 0.002, 0]} receiveShadow>
          <meshStandardMaterial color={SF.roads[i].id === "forecourt" ? pal.grass : pal.road} roughness={1} />
        </mesh>
      ))}
      <instancedMesh ref={ref} args={[undefined, undefined, lines.length]} raycast={() => null}>
        <boxGeometry />
        <meshBasicMaterial color={pal.roadLine} />
      </instancedMesh>
    </group>
  );
}

function Boundary({ pal }: { pal: Palette3D }) {
  const geo = useMemo(() => {
    const b = SF.boundary;
    const quads: number[][] = [];
    for (let i = 0; i < b.length; i++) {
      const p = b[i], q = b[(i + 1) % b.length];
      if ((p[0] === 204 && q[0] === 204) || (p[0] === 251 && q[0] === 251) || (p[1] === -48 && q[1] === -48)) continue; // gate opening
      const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy);
      const nx = (-dy / L) * 0.8, ny = (dx / L) * 0.8;
      quads.push([p[0], p[1], q[0], q[1], q[0] + nx, q[1] + ny, p[0] + nx, p[1] + ny]);
    }
    return prismsGeometry(quads, H(7), 0);
  }, []);
  return (
    <mesh geometry={geo} castShadow receiveShadow>
      <meshStandardMaterial color={pal.wall} roughness={0.95} />
    </mesh>
  );
}

function Trees({ pal }: { pal: Palette3D }) {
  const crown = useRef<THREE.InstancedMesh>(null);
  const trunk = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    SF.trees.forEach(([x, y], i) => {
      const s = 1.6 + ((i * 37) % 10) / 10;
      crown.current?.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(X(x), 3.6 + s * 0.6, Z(y)), new THREE.Quaternion(), new THREE.Vector3(s * 1.5, s * 1.3, s * 1.5)));
      trunk.current?.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(X(x), 1.6, Z(y)), new THREE.Quaternion(), new THREE.Vector3(0.18, 3.2, 0.18)));
    });
    if (crown.current) crown.current.instanceMatrix.needsUpdate = true;
    if (trunk.current) trunk.current.instanceMatrix.needsUpdate = true;
  }, []);
  return (
    <group>
      <instancedMesh ref={crown} args={[undefined, undefined, SF.trees.length]} castShadow raycast={() => null}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial color={pal.tree} roughness={1} flatShading />
      </instancedMesh>
      <instancedMesh ref={trunk} args={[undefined, undefined, SF.trees.length]} raycast={() => null}>
        <cylinderGeometry args={[1, 1, 1, 6]} />
        <meshStandardMaterial color={pal.trunk} roughness={1} />
      </instancedMesh>
    </group>
  );
}

/** bollards + car-park poles driven by the exterior lighting circuits (EXT-03 / EXT-04) */
function ExteriorLights({ pal }: { pal: Palette3D }) {
  const bollards = useMemo(() => { const o: [number, number][] = []; for (let x = 2; x < 198; x += 16) o.push([x, -3.5]); for (let x = 205; x < 250; x += 12) o.push([x, -38]); return o; }, []);
  const poles = useMemo(() => { const o: [number, number][] = []; for (let x = -25; x < 200; x += 36) o.push([x, -40]); return o; }, []);
  const bRef = useRef<THREE.InstancedMesh>(null), pRef = useRef<THREE.InstancedMesh>(null), headRef = useRef<THREE.InstancedMesh>(null);
  const headMat = useRef<THREE.MeshBasicMaterial>(null), bMat = useRef<THREE.MeshStandardMaterial>(null);
  useEffect(() => {
    bollards.forEach(([x, y], i) => bRef.current?.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(X(x), 0.45, Z(y)), new THREE.Quaternion(), new THREE.Vector3(0.14, 0.9, 0.14))));
    poles.forEach(([x, y], i) => {
      pRef.current?.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(X(x), 3.5, Z(y)), new THREE.Quaternion(), new THREE.Vector3(0.1, 7, 0.1)));
      headRef.current?.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(X(x), 7, Z(y)), new THREE.Quaternion(), new THREE.Vector3(0.7, 0.12, 0.3)));
    });
    [bRef, pRef, headRef].forEach((r) => r.current && (r.current.instanceMatrix.needsUpdate = true));
  }, [bollards, poles]);
  useFrame(() => {
    const b = tags.bool("SITE.EXT.LT.EXT3.on"), p = tags.bool("SITE.EXT.LT.EXT4.on");
    if (bMat.current) { bMat.current.emissiveIntensity = b ? 1.6 : 0; }
    if (headMat.current) headMat.current.color.set(p ? pal.light : pal.equip);
  });
  return (
    <group>
      <instancedMesh ref={bRef} args={[undefined, undefined, bollards.length]} raycast={() => null}>
        <cylinderGeometry args={[1, 1, 1, 8]} />
        <meshStandardMaterial ref={bMat} color={pal.equip} emissive={pal.light} emissiveIntensity={0} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={pRef} args={[undefined, undefined, poles.length]} raycast={() => null}>
        <cylinderGeometry args={[1, 1, 1, 6]} />
        <meshStandardMaterial color={pal.equip} />
      </instancedMesh>
      <instancedMesh ref={headRef} args={[undefined, undefined, poles.length]} raycast={() => null}>
        <boxGeometry />
        <meshBasicMaterial ref={headMat} color={pal.equip} toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Equipment({ pal }: { pal: Palette3D }) {
  return (
    <group>
      {SF.equipment.map((e) => <Machine key={e.id} id={e.id} kind={e.kind} r={e.rect} pal={pal} />)}
    </group>
  );
}
function Machine({ id, kind, r, pal }: { id: string; kind: string; r: [number, number, number, number]; pal: Palette3D }) {
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const ref = useRef<THREE.Mesh>(null);
  const h = kind === "genset" ? 7.5 : kind === "transformer" ? 8 : 7;
  const dev = kind === "genset" ? `SITE.GEN.EN.${id}` : kind === "transformer" ? "SITE.TX.EN.TX01" : null;
  useFrame(({ clock }) => {
    if (!mat.current || !dev) return;
    if (kind === "genset") {
      const st = tags.str(`${dev}.status`);
      const run = st === "running" || st === "on-load" || st === "cranking" || st === "cooldown";
      mat.current.emissive.set(st === "fault" ? pal.p1 : pal.accent);
      if (run) markMotion(30);
      mat.current.emissiveIntensity = st === "fault" ? 0.6 : run ? 0.25 + 0.15 * Math.sin(clock.elapsedTime * 20) : 0;
      if (ref.current) ref.current.position.x = X((r[0] + r[2]) / 2) + (run ? Math.sin(clock.elapsedTime * 60) * 0.008 : 0);
    } else {
      const load = tags.num(`${dev}.load`);
      mat.current.emissive.set(load > 90 ? pal.p2 : pal.accent);
      mat.current.emissiveIntensity = load > 90 ? 0.4 : (load / 100) * 0.22;
    }
  });
  const W = H(r[2] - r[0]), L = H(r[3] - r[1]), Hm = H(h);
  // detail that says what the box is: a transformer's radiator fins and bushings, a genset's exhaust stack and louvres
  const detail = useMemo(() => {
    const parts: THREE.BufferGeometry[] = [];
    if (kind === "transformer") {
      const n = 9;
      for (const side of [-1, 1]) for (let i = 0; i < n; i++) parts.push(new THREE.BoxGeometry(0.05, Hm * 0.7, 0.5).translate(side * (W / 2 + 0.25), -Hm * 0.05, -L * 0.4 + (L * 0.8 * i) / (n - 1)));
      for (let i = -1; i <= 1; i++) parts.push(new THREE.CylinderGeometry(0.08, 0.11, 0.55, 10).translate(i * W * 0.22, Hm / 2 + 0.27, -L * 0.25));
    } else if (kind === "genset") {
      parts.push(new THREE.CylinderGeometry(0.16, 0.16, 1.4, 12).translate(W * 0.3, Hm / 2 + 0.7, L * 0.3));
      for (let i = 0; i < 6; i++) parts.push(new THREE.BoxGeometry(0.02, Hm * 0.08, L * 0.5).translate(-W / 2 - 0.01, -Hm * 0.25 + i * Hm * 0.1, 0));
    }
    return parts.length ? merge(...parts) : null;
  }, [kind, W, L, Hm]);
  useEffect(() => () => detail?.dispose(), [detail]);
  return (
    <mesh ref={ref} position={[X((r[0] + r[2]) / 2), Hm / 2, Z((r[1] + r[3]) / 2)]} castShadow receiveShadow onClick={(e) => { if (e.delta > 6 || !dev) return; e.stopPropagation(); useView.getState().selectDevice(dev, "SITE"); }}>
      <boxGeometry args={[H(r[2] - r[0]), H(h), H(r[3] - r[1])]} />
      <meshStandardMaterial ref={mat} color={kind === "genset" ? pal.canopy : pal.equip} roughness={0.7} metalness={0.2} />
      {detail && <mesh geometry={detail} castShadow raycast={() => null}><meshStandardMaterial color={pal.devDark} roughness={0.6} metalness={0.3} /></mesh>}
    </mesh>
  );
}

function SupportBlock({ pal, cut, xray, pit }: { pal: Palette3D; cut: boolean; xray: boolean; pit: boolean }) {
  const b = SF.buildings.find((x) => x.id === "SUP")!;
  const ring = useMemo(() => ringGeometry(rect(b.rect), 0.9, cut ? CUT : H(b.height), 0), [b, cut]);
  const inner = useMemo(() => {
    const qs: number[][] = [];
    for (const r of b.rooms ?? []) for (const q of ringQuads(r.rect!)) qs.push(q);
    return prismsGeometry(qs, CUT, 0);
  }, [b]);
  const rooms = useMemo(() => roomsOn("SITE"), []);
  return (
    <group>
      <mesh geometry={ring} castShadow={!xray} receiveShadow raycast={xray ? () => null : undefined}>
        {xray ? <Ghost key="g" color={pal.clad} /> : <meshStandardMaterial key="s" color={pal.clad} roughness={0.9} />}
      </mesh>
      {cut ? (
        <>
          <mesh geometry={inner}><meshStandardMaterial color={pal.wallCut} roughness={0.9} /></mesh>
          <group position={[0, 0.015, 0]}>{rooms.map((r, i) => (pit && UG_ROOMS.has(r.id) ? null : <RoomTile key={r.id} id={r.id} pal={pal} alt={i % 2 === 1} />))}</group>
        </>
      ) : (
        <mesh position={[X((b.rect[0] + b.rect[2]) / 2), H(b.height) - 0.15, Z((b.rect[1] + b.rect[3]) / 2)]} castShadow={!xray} receiveShadow raycast={xray ? () => null : undefined} onClick={(e) => { if (xray || e.delta > 6) return; e.stopPropagation(); useView.getState().selectFloor("SITE"); }}>
          <boxGeometry args={[H(b.rect[2] - b.rect[0]), 0.3, H(b.rect[3] - b.rect[1])]} />
          {xray ? <Ghost key="g" color={pal.roof} opacity={0.24} /> : <meshStandardMaterial key="s" color={pal.roof} roughness={0.95} />}
        </mesh>
      )}
    </group>
  );
}
const ringQuads = (r: [number, number, number, number]) => {
  const t = 0.4;
  return [
    [r[0], r[1], r[2], r[1], r[2], r[1] + t, r[0], r[1] + t],
    [r[2] - t, r[1], r[2], r[1], r[2], r[3], r[2] - t, r[3]],
    [r[0], r[3] - t, r[2], r[3] - t, r[2], r[3], r[0], r[3]],
    [r[0], r[1], r[0] + t, r[1], r[0] + t, r[3], r[0], r[3]],
  ];
};

/** animated power pulses along the cable trench from the generator pad (Energy view) */
function Trench({ pal }: { pal: Palette3D }) {
  const path = useMemo(() => new THREE.CatmullRomCurve3([...SF.trench.map(([x, y]) => new THREE.Vector3(X(x), 0.25, Z(y))).reverse(), new THREE.Vector3(X(118), 0.25, Z(92))], false, "catmullrom", 0.01), []);
  const tube = useMemo(() => new THREE.TubeGeometry(path, 64, 0.06, 6, false), [path]);
  const dots = useRef<THREE.InstancedMesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  const N = 18;
  useFrame(({ clock }) => {
    const onGen = tags.str("RF.LV.EN.ACBI2.state") === "closed";
    if (onGen) markMotion(30); // power flowing from the generators
    if (mat.current) mat.current.color.set(onGen ? pal.p2 : pal.accent);
    const m = dots.current;
    if (!m) return;
    for (let i = 0; i < N; i++) {
      const u = onGen ? (clock.elapsedTime * 0.12 + i / N) % 1 : 2;
      const p = u <= 1 ? path.getPointAt(u) : new THREE.Vector3(0, -50, 0);
      m.setMatrixAt(i, new THREE.Matrix4().compose(p, new THREE.Quaternion(), new THREE.Vector3(0.22, 0.22, 0.22)));
    }
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <group>
      <mesh geometry={tube} raycast={() => null}>
        <meshBasicMaterial ref={mat} color={pal.accent} toneMapped={false} />
      </mesh>
      <instancedMesh ref={dots} args={[undefined, undefined, N]} raycast={() => null} frustumCulled={false}>
        <sphereGeometry args={[1, 10, 8]} />
        <meshBasicMaterial color={pal.p2} toneMapped={false} />
      </instancedMesh>
    </group>
  );
}
