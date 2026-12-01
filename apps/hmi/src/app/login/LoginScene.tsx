"use client";
// Sign-in hero: the real hospital model, lit by the sun over Gujjar Khan at site time, on a slow guided tour.
import { AdaptiveDpr, PerformanceMonitor } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, N8AO } from "@react-three/postprocessing";
import { Suspense, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { FT } from "@bms/shared";
import { Building } from "@/scene/Building";
import { X, Z } from "@/scene/geo";
import { Lights } from "@/scene/Lights";
import { env, publishEnv, updateSun } from "@/scene/overlay";
import { PALETTES } from "@/scene/palette";
import { Site } from "@/scene/Site";
import { useView } from "@/state/view";
import { BEATS } from "./beats";
import type { LiveRef } from "./useSiteStatus";

/** Screen rectangle (CSS px, viewport coordinates) the model is framed in. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  beat: number;
  frame: Frame | null;
  live: LiveRef;
  reduced: boolean;
  leaving: boolean;
  onReady: () => void;
}

export default function LoginScene({ beat, frame, live, reduced, leaving, onReady }: Props) {
  const theme = useView((s) => s.theme);
  // the sign-in tour treats the control-room preset as high (it is shown briefly, not all day)
  const quality = useView((s) => (s.quality === "control" ? "high" : s.quality));
  const [degraded, setDegraded] = useState(false);
  const pal = PALETTES[theme];
  const q = degraded ? (quality === "high" ? "medium" : "low") : quality;
  return (
    <Canvas
      shadows={q !== "low"}
      dpr={q === "high" ? [1, 2] : q === "medium" ? [1, 1.5] : [0.75, 1]}
      camera={{ position: [90, 70, 190], fov: 34, near: 0.5, far: 1800 }}
      gl={{ antialias: q !== "high", powerPreference: "high-performance" }}
      className="pointer-events-none"
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
        gl.domElement.setAttribute("aria-hidden", "true"); // backdrop only
      }}
    >
      <PerformanceMonitor onDecline={() => setDegraded(true)} />
      <AdaptiveDpr pixelated={false} />
      <color attach="background" args={[pal.bg]} />
      <fog attach="fog" args={[pal.fog, 170, 520]} />
      <Lights pal={pal} shadows={q !== "low"} theme={theme} />
      <SiteEnvironment live={live} />
      <TourCamera beat={beat} frame={frame} reduced={reduced} leaving={leaving} />
      <Suspense fallback={null}>
        <Site pal={pal} />
        <Building pal={pal} />
        <FirstFrames onReady={onReady} />
      </Suspense>
      {q !== "low" && (
        <EffectComposer multisampling={q === "high" ? 4 : 0} enableNormalPass={false}>
          <N8AO aoRadius={2.2} distanceFalloff={1.2} intensity={theme === "dark" ? 2.2 : 1.6} quality={q === "high" ? "medium" : "low"} halfRes={q !== "high"} />
          <Bloom mipmapBlur luminanceThreshold={0.82} luminanceSmoothing={0.2} intensity={theme === "dark" ? 0.75 : 0.35} />
        </EffectComposer>
      )}
    </Canvas>
  );
}

/** Sun, night look, interior light and solar glint from the gateway's public summary (or the wall clock). */
function SiteEnvironment({ live }: { live: LiveRef }) {
  const last = useRef(-1);
  useFrame(({ clock }) => {
    if (last.current >= 0 && clock.elapsedTime - last.current < 0.5) return;
    last.current = clock.elapsedTime;
    const { summary: s, at } = live.current;
    updateSun(s ? s.time + (Date.now() - at) * s.speed : Date.now());
    const lvl = s ? s.lighting.level / 100 : 0.5;
    env.floorLight = { GF: lvl, FF: lvl, RF: lvl * 0.6 };
    env.pv = s ? s.solarKw / s.solarKwp : 0.4;
    publishEnv();
  });
  return null;
}

const box = new THREE.Box3();
const goal = new THREE.Vector3();
const dir = new THREE.Vector3();
const fwd = new THREE.Vector3();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const rel = new THREE.Vector3();
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** camera distance at which every corner of the box fits the frame, looking at its centre from (az, polar) */
function fitDistance(b: THREE.Box3, c: THREE.Vector3, az: number, polar: number, tanH: number, tanV: number) {
  dir.set(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az));
  fwd.copy(dir).negate();
  right.crossVectors(fwd, WORLD_UP).normalize();
  up.crossVectors(right, fwd);
  let d = 0;
  for (let i = 0; i < 8; i++) {
    rel.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).sub(c);
    const z = rel.dot(dir);
    d = Math.max(d, z + Math.abs(rel.dot(right)) / tanH, z + Math.abs(rel.dot(up)) / tanV);
  }
  return d;
}

/**
 * Frames the current tour stop inside `frame` (the free area beside the sign-in panel), drifts slowly around it
 * and leans a little towards the pointer. Reduced motion: cuts straight to the framing and holds still.
 */
function TourCamera({ beat, frame, reduced, leaving }: { beat: number; frame: Frame | null; reduced: boolean; leaving: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const scene = useThree((s) => s.scene);
  const cur = useRef<{ c: THREE.Vector3; az: number; polar: number; dist: number } | null>(null);
  const since = useRef(0);
  const ptr = useRef({ x: 0, y: 0, sx: 0, sy: 0 });

  useEffect(() => {
    since.current = 0;
  }, [beat]);
  useEffect(() => {
    if (reduced) return;
    const move = (e: PointerEvent) => {
      ptr.current.x = (e.clientX / window.innerWidth) * 2 - 1;
      ptr.current.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [reduced]);
  // shift the projection centre onto the frame, so the model sits beside the panel rather than under it
  useEffect(() => {
    const f = frame ?? { x: 0, y: 0, w: size.width, h: size.height };
    camera.setViewOffset(size.width, size.height, size.width / 2 - (f.x + f.w / 2), size.height / 2 - (f.y + f.h / 2), size.width, size.height);
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height, frame]);
  useEffect(() => () => camera.clearViewOffset(), [camera]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.1);
    since.current += dt;
    const f = frame ?? { x: 0, y: 0, w: size.width, h: size.height };
    const b = BEATS[beat];
    box.min.set(X(b.box[0]), b.h[0] * FT, Z(b.box[3]));
    box.max.set(X(b.box[2]), b.h[1] * FT, Z(b.box[1]));
    box.getCenter(goal);
    const t = Math.tan((camera.fov * Math.PI) / 360) / b.margin;
    const az = b.az + (reduced ? 0 : since.current * 0.022);
    let polar = b.polar;
    let dist = fitDistance(box, goal, az, polar, Math.max((t * f.w) / size.height, 0.02), Math.max((t * f.h) / size.height, 0.02));
    if (leaving) {
      dist *= 0.6;
      polar -= 0.08;
    }
    if (!cur.current) {
      // open slightly wide and swing in, so the first thing on screen is the building settling into view
      cur.current = reduced ? { c: goal.clone(), az, polar, dist } : { c: goal.clone(), az: az - 0.5, polar: polar - 0.16, dist: dist * 1.45 };
    }
    const c = cur.current;
    const k = reduced ? 1 : 1 - Math.exp(-dt * (leaving ? 2.6 : 1.2));
    c.c.lerp(goal, k);
    c.az += wrap(az - c.az) * k;
    c.polar += (polar - c.polar) * k;
    c.dist += (dist - c.dist) * k;

    const p = ptr.current;
    p.sx += (p.x - p.sx) * Math.min(1, dt * 2.5);
    p.sy += (p.y - p.sy) * Math.min(1, dt * 2.5);
    const A = c.az + p.sx * 0.07;
    const P = THREE.MathUtils.clamp(c.polar + p.sy * 0.035, 0.25, 1.38);
    camera.position.set(c.c.x + c.dist * Math.sin(P) * Math.sin(A), c.c.y + c.dist * Math.cos(P), c.c.z + c.dist * Math.sin(P) * Math.cos(A));
    camera.lookAt(c.c);
    // keep the haze proportional to the viewing distance, so wide shots don't drown in fog
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.near = c.dist * 0.9;
      scene.fog.far = c.dist * 3.2;
    }
  });
  return null;
}

/** tells the page the model is on screen (after a few rendered frames), so it can fade the canvas in */
function FirstFrames({ onReady }: { onReady: () => void }) {
  const n = useRef(0);
  useFrame(() => {
    if (n.current < 0) return;
    if (++n.current >= 3) {
      n.current = -1;
      onReady();
    }
  });
  return null;
}
