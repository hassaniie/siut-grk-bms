"use client";
// Every device of one model on a floor, drawn as one instanced mesh per part (body, details, state part, moving part,
// effect): placed once from the device positions (and the way each faces), refreshed from live points about 8 times
// a second like the pins. Fans turn and halos or sound rings pulse only while something is active, through
// markMotion, so a calm floor keeps the canvas at its idle rate.
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { DeviceDef } from "@bms/shared";
import { useView } from "@/state/view";
import { CUT } from "../floorState";
import { markMotion } from "../frames";
import { H, X, Z } from "../geo";
import type { Palette3D } from "../palette";
import { fxMaterial } from "./kit";
import { models, type ModelDef, type ModelKey } from "./library";
import { newVis, visual, type VisCtx } from "./states";
import { WHITE as WHITE_HEX } from "../physical";

const tmpM = new THREE.Matrix4();
const tmpR = new THREE.Matrix4();
const tmpS = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const tmpC = new THREE.Color();
const mixC = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);
const NOQ = new THREE.Quaternion();
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const WHITE = new THREE.Color(WHITE_HEX);
const noPick = () => null;

interface Place {
  p: THREE.Vector3;
  q: THREE.Quaternion;
}

/** where a device's model stands in the floor's group, and which way it faces */
function placement(d: DeviceDef, def: ModelDef, key: ModelKey, interior: boolean): Place {
  const [x, y, z = 0] = d.pos!;
  const p = new THREE.Vector3(X(x), 0, Z(y));
  if (def.mount === "ground") p.y = 0;
  else if (d.floor === "SITE") p.y = Math.max(0.6, H(z)); // the support block keeps true heights, as the pins did
  else if (!interior) p.y = H(z);
  else if (def.mount === "ceiling") p.y = CUT + (def.lift ?? 0.2); // just above the cut walls, face up
  else if (def.mount === "wall") p.y = CUT + 0.01; // on the cut wall, facing into the room
  const m = (d.meta ?? {}) as { face?: number; axis?: string };
  let yaw = 0;
  if (typeof m.face === "number") {
    // `face` is a plan direction (degrees from +x, plan y north); plan (cos, sin) is world (x, −z); models face +z
    const a = (m.face * Math.PI) / 180;
    yaw = Math.atan2(Math.cos(a), -Math.sin(a));
  } else if (m.axis === "y") yaw = Math.PI / 2;
  else if (key === "horn") yaw = Math.atan2(p.x, p.z); // outdoor horns face away from the building
  return { p, q: new THREE.Quaternion().setFromAxisAngle(UP, yaw) };
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function ModelSet({ model, devices, pal, dark, interior, motion, ctx }: {
  model: ModelKey;
  devices: DeviceDef[];
  pal: Palette3D;
  dark: boolean;
  interior: boolean;
  /** fans may turn (floor view, a quality that allows it, no reduced motion) */
  motion: boolean;
  ctx: Omit<VisCtx, "t">;
}) {
  const def = models()[model];
  const n = devices.length;
  const body = useRef<THREE.InstancedMesh>(null);
  const det = useRef<THREE.InstancedMesh>(null);
  const state = useRef<THREE.InstancedMesh>(null);
  const move = useRef<THREE.InstancedMesh>(null);
  const fx = useRef<THREE.InstancedMesh>(null);

  const places = useMemo(() => devices.map((d) => placement(d, def, model, interior)), [devices, def, model, interior]);
  const vis = useMemo(() => devices.map(() => newVis()), [devices]);
  const world = useMemo(() => devices.map(() => new THREE.Matrix4()), [devices]); // each model's matrix at the last refresh
  const angle = useMemo(() => new Float32Array(n), [n]);
  const allowMotion = useMemo(() => motion && !reducedMotion(), [motion]);

  const mats = useMemo(() => ({
    body: new THREE.MeshStandardMaterial({ color: WHITE_HEX, roughness: 0.72 }),
    dark: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.85 }),
    state: new THREE.MeshBasicMaterial({ color: WHITE_HEX, toneMapped: false }),
    blades: new THREE.MeshStandardMaterial({ color: pal.devDark, roughness: 0.55, metalness: 0.25 }),
  }), [pal]);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);

  // the effect gets its own copy of the geometry, to carry this set's per-instance opacity
  const fxSet = useMemo(() => {
    if (!def.fx) return null;
    const geo = def.fx.geo.clone();
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("fxAlpha", alpha);
    return { geo, alpha, kind: def.fx.kind, mat: fxMaterial(dark, def.fx.kind === "air") };
  }, [def, n, dark]);
  useEffect(() => () => { fxSet?.geo.dispose(); fxSet?.mat.dispose(); }, [fxSet]);

  const pivot = useMemo(() => {
    if (!def.move) return null;
    const [px, py, pz] = def.move.pivot;
    return { t: new THREE.Matrix4().makeTranslation(px, py, pz), ti: new THREE.Matrix4().makeTranslation(-px, -py, -pz), axis: new THREE.Vector3(...def.move.axis).normalize() };
  }, [def]);

  // colour attributes exist from the first draw (so the shaders are built with instance colours), effects start hidden
  useLayoutEffect(() => {
    for (const m of [body.current, det.current, state.current, move.current, fx.current]) {
      if (!m) continue;
      for (let i = 0; i < n; i++) m.setColorAt(i, WHITE);
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    if (fx.current && fxSet) {
      for (let i = 0; i < n; i++) { fx.current.setMatrixAt(i, HIDDEN); fxSet.alpha.setX(i, 0); }
      fx.current.instanceMatrix.needsUpdate = true;
      fxSet.alpha.needsUpdate = true;
    }
  }, [n, mats, fxSet]);

  const last = useRef(-1);
  const prevT = useRef(0);
  const fxLive = useRef(false);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const dt = Math.min(0.25, Math.max(0, t - prevT.current));
    prevT.current = t;
    const b = body.current;
    if (!b) return;
    const tick = t - last.current >= 0.12;
    if (tick) {
      last.current = t;
      const st = useView.getState();
      const selId = st.selection?.kind === "device" ? st.selection.id : null;
      const hovId = st.hover?.kind === "device" ? st.hover.id : null;
      const on = Math.sin(t * 9) > 0;
      const c: VisCtx = { ...ctx, t };
      let fps = 0;
      for (let i = 0; i < n; i++) {
        const d = devices[i];
        const v = visual(d, c, vis[i]);
        tmpS.setScalar(d.id === selId ? 1.3 : d.id === hovId ? 1.15 : 1);
        world[i].compose(places[i].p, places[i].q, tmpS);
        b.setMatrixAt(i, world[i]);
        det.current?.setMatrixAt(i, world[i]);
        state.current?.setMatrixAt(i, world[i]);
        // body: dimmed when off or disabled, greyed when offline, the accent when hovered or selected
        tmpC.set(pal.dev);
        if (v.body === 1) tmpC.lerp(mixC.set(pal.devOff), 0.4);
        else if (v.body === 2) tmpC.lerp(mixC.set(pal.devOffline), 0.55);
        if (d.id === selId) tmpC.lerp(mixC.set(pal.accent), 0.5);
        else if (d.id === hovId) tmpC.lerp(mixC.set(pal.accent), 0.25);
        b.setColorAt(i, tmpC);
        tmpC.copy(v.c);
        if (v.blink && !on) tmpC.multiplyScalar(0.25);
        state.current?.setColorAt(i, tmpC);
        if (def.move?.tinted) move.current?.setColorAt(i, tmpC);
        if (v.fps > fps) fps = v.fps;
      }
      for (const m of [b, det.current, state.current]) {
        if (!m) continue;
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }
      if (def.move?.tinted && move.current?.instanceColor) move.current.instanceColor.needsUpdate = true;
      if (fps) markMotion(fps);
    }

    // moving parts: a louvre follows its unit at every refresh; blades turn every frame while they may move
    const mv = move.current;
    if (mv && pivot && def.move) {
      const spin = def.move.kind === "spin";
      let moving = false;
      if (spin && allowMotion) for (let i = 0; i < n; i++) if (vis[i].spin > 0) { angle[i] = (angle[i] + dt * vis[i].spin * Math.PI * 2) % (Math.PI * 2); moving = true; }
      if (tick || moving) {
        for (let i = 0; i < n; i++) {
          const a = spin ? angle[i] : vis[i].open * (def.move.max ?? 1);
          tmpM.copy(world[i]).multiply(pivot.t).multiply(tmpR.makeRotationAxis(pivot.axis, a)).multiply(pivot.ti);
          mv.setMatrixAt(i, tmpM);
        }
        mv.instanceMatrix.needsUpdate = true;
      }
      if (moving) markMotion(12);
    }

    // effects: the air stream is still (redrawn at each refresh); halos and sound rings move while active
    const f = fx.current;
    if (f && fxSet && (tick || (fxLive.current && fxSet.kind !== "air"))) {
      let live = false;
      for (let i = 0; i < n; i++) {
        const v = vis[i];
        if (v.fx <= 0) { f.setMatrixAt(i, HIDDEN); fxSet.alpha.setX(i, 0); continue; }
        live = true;
        const p = places[i].p;
        let alpha: number;
        if (fxSet.kind === "air") {
          tmpM.copy(world[i]).multiply(tmpR.makeScale(v.fx, v.fx, v.fx));
          alpha = dark ? 0.13 : 0.26;
        } else if (fxSet.kind === "halo") {
          const k = 1 + 0.18 * Math.sin(t * 5);
          tmpM.compose(tmpV.set(p.x, 0.04, p.z), NOQ, tmpS.set(k, 1, k));
          alpha = v.fx * (0.42 + 0.25 * Math.sin(t * 5));
        } else {
          const ph = (t * 0.9 + i * 0.37) % 1;
          const r = 0.3 + ph * 2.4;
          tmpM.compose(tmpV.set(p.x, p.y + 0.12, p.z), NOQ, tmpS.set(r, 1, r));
          alpha = v.fx * (1 - ph) * 0.7;
        }
        f.setMatrixAt(i, tmpM);
        f.setColorAt(i, v.fxC);
        fxSet.alpha.setX(i, alpha);
      }
      fxLive.current = live;
      f.instanceMatrix.needsUpdate = true;
      if (f.instanceColor) f.instanceColor.needsUpdate = true;
      fxSet.alpha.needsUpdate = true;
    }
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
  const pick = { onPointerMove: onMove, onPointerOut: onOut, onClick };
  if (!n) return null;
  return (
    <group>
      <instancedMesh ref={body} args={[def.body, mats.body, n]} frustumCulled={false} {...pick} />
      {def.dark && <instancedMesh ref={det} args={[def.dark, mats.dark, n]} frustumCulled={false} {...pick} />}
      {def.state && <instancedMesh ref={state} args={[def.state, mats.state, n]} frustumCulled={false} {...pick} />}
      {def.move && <instancedMesh ref={move} args={[def.move.geo, def.move.tinted ? mats.state : mats.blades, n]} frustumCulled={false} raycast={noPick} />}
      {fxSet && <instancedMesh ref={fx} args={[fxSet.geo, fxSet.mat, n]} frustumCulled={false} raycast={noPick} renderOrder={2} />}
    </group>
  );
}
