"use client";
import { AdaptiveDpr } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Bloom, EffectComposer, N8AO } from "@react-three/postprocessing";
import { RotateCcw } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { useView } from "@/state/view";
import { Button } from "@/ui";
import { Building } from "./Building";
import { Beacons } from "./Beacons";
import { CameraRig } from "./CameraRig";
import { FrameDriver } from "./frames";
import { CadUnderlay, FloorBadges, labelPortal, RoomLabels } from "./Labels";
import { WaterLabels } from "./WaterPlant";
import { Lights } from "./Lights";
import { OverlayController } from "./overlay";
import { PALETTES } from "./palette";
import { Site } from "./Site";

export default function HospitalScene({ pip }: { pip?: boolean }) {
  const theme = useView((s) => s.theme);
  const quality = useView((s) => s.quality);
  // G3: x-ray only means something from outside, where the shell hides the rooms
  const xray = useView((s) => s.xray && s.mode === "exterior");
  const [degraded, setDegraded] = useState(false);
  const pal = PALETTES[theme];
  // "high" steps down once on a slow GPU; "control" never changes under the operator (G4)
  const q = degraded && quality === "high" ? "medium" : quality;
  const full = q === "high" || q === "control";
  // control room: one fixed pixel density, capped for large monitors running all day (the UI text is HTML and stays sharp)
  const dpr: number | [number, number] = q === "control" ? Math.min(1.25, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1) : q === "high" ? [1, 2] : q === "medium" ? [1, 1.5] : [0.75, 1];
  // G2: the GPU can drop the WebGL context (driver update, GPU reset, too many tabs). The scene is rebuilt on a fresh
  // canvas when the context comes back, or at once if the operator restarts it; live data never stops meanwhile.
  const [epoch, setEpoch] = useState(0);
  const [lost, setLost] = useState<null | { at: number }>(null);
  const lostTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** the canvas whose context events count: a replaced canvas loses its context on purpose as it is disposed */
  const live = useRef<HTMLCanvasElement | null>(null);
  const restart = () => {
    if (lostTimer.current) clearTimeout(lostTimer.current);
    live.current = null;
    setLost(null);
    setEpoch((e) => e + 1);
  };
  useEffect(() => () => { if (lostTimer.current) clearTimeout(lostTimer.current); }, []);
  return (
    <>
    {/* stable host for 3D labels — mounted before the canvas so its ref exists when labels mount */}
    <div ref={(el) => { labelPortal.current = el; }} className="pointer-events-none absolute inset-0 z-canvas overflow-hidden" />
    <Canvas
      key={epoch}
      frameloop="demand"
      shadows={q !== "low"}
      dpr={dpr}
      camera={{ position: [52, 38, 76], fov: 34, near: 0.3, far: 1400 }}
      gl={{ antialias: !full, powerPreference: "high-performance", preserveDrawingBuffer: false }}
      onPointerMissed={() => useView.getState().setHover(null)}
      className="touch-none"
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
        const el = gl.domElement;
        // a picture to assistive tech: the floor stack, room list and system cards carry the same information as controls
        el.setAttribute("role", "img");
        el.setAttribute("aria-label", "3D view of the hospital building");
        live.current = el;
        el.addEventListener("webglcontextlost", (e) => {
          if (live.current !== el) return; // the old canvas being disposed after a restart
          e.preventDefault(); // lets the browser hand the context back
          setLost({ at: Date.now() });
          // no context back within 4 s: build a new canvas (a new context) rather than wait
          if (lostTimer.current) clearTimeout(lostTimer.current);
          lostTimer.current = setTimeout(restart, 4000);
        });
        el.addEventListener("webglcontextrestored", () => {
          if (live.current !== el) return;
          restart(); // rebuild every GPU resource on a fresh canvas
        });
      }}
    >
      <FrameDriver onDecline={() => setDegraded(true)} />
      {q !== "control" && <AdaptiveDpr pixelated={false} />}
      <color attach="background" args={[pal.bg]} />
      <fog attach="fog" args={[pal.fog, 170, 520]} />
      <Lights pal={pal} shadows={q !== "low"} theme={theme} />
      <CameraRig pip={pip} />
      <OverlayController pal={pal} />
      <Suspense fallback={null}>
        <Site pal={pal} xray={xray} />
        <Building pal={pal} xray={xray} />
        <CadUnderlay pal={pal} />
      </Suspense>
      <FloorBadges hidden={pip} />
      <WaterLabels hidden={pip} />
      <Beacons pal={pal} pip={pip} />
      <RoomLabels hidden={pip} />
      {q !== "low" && (
        <EffectComposer multisampling={full ? 4 : 0} enableNormalPass={false}>
          <N8AO aoRadius={2.2} distanceFalloff={1.2} intensity={theme === "dark" ? 2.2 : 1.6} quality={q === "high" ? "medium" : "low"} halfRes={q !== "high"} />
          <Bloom mipmapBlur luminanceThreshold={0.82} luminanceSmoothing={0.2} intensity={theme === "dark" ? 0.75 : 0.35} />
        </EffectComposer>
      )}
    </Canvas>
    {lost && (
      <div role="status" className="absolute inset-0 z-canvas-ui grid place-items-center bg-bg-2/80 p-4">
        <div className="panel max-w-sm p-4 text-center shadow-elev-3">
          <div className="text-sm font-medium">3D view paused</div>
          <div className="mt-1 text-xs text-ink-2">The graphics driver reset the 3D view. Live values, alarms and controls keep working; the model is being rebuilt.</div>
          <Button className="mt-3" icon={RotateCcw} onClick={restart}>Restart 3D view now</Button>
        </div>
      </div>
    )}
    </>
  );
}
