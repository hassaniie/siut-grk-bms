"use client";
import { useFrame, useThree } from "@react-three/fiber";
import { useRef } from "react";
import * as THREE from "three";
import { env } from "./overlay";
import type { Palette3D } from "./palette";

const NIGHT_SKY = new THREE.Color("#c9ccd2");
/** the night key light comes from high in the south-west, so the roof and the south faces still read */
const MOON = new THREE.Vector3(-60, 110, 70).normalize();
/** sine of the key light's lowest altitude (25°): a low sun cannot throw the model into long shadows */
const MIN_ALT = Math.sin((25 * Math.PI) / 180);
const WHITE = new THREE.Color("#ffffff");
const WARM = new THREE.Color("#ffd6a8");
/** moonlight: pale enough to keep about 85 % of daylight's brightness, cool enough to read as night */
const MOON_LIGHT = new THREE.Color("#e8eef7");

/**
 * Sun from the real solar position at Gujjar Khan (simulated clock). An operator display has to read the same at any
 * hour, so dusk and night only tint the key light (warm low sun, cool moon), shade the light theme's sky and light the
 * windows: the model keeps about 85 % of its daytime light at night (it had 15 %).
 */
export function Lights({ pal, shadows, theme }: { pal: Palette3D; shadows: boolean; theme: "dark" | "light" }) {
  const sun = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const scene = useThree((s) => s.scene);
  const bg = useRef(new THREE.Color());
  const dir = useRef(new THREE.Vector3());
  useFrame(() => {
    const night = env.night;
    const s = sun.current;
    if (s) {
      // the real sun by day, the moon by night, swung across during twilight and kept above MIN_ALT
      const d = dir.current.set(...env.sunDir).lerp(MOON, night).normalize();
      if (d.y < MIN_ALT) {
        const k = Math.sqrt(1 - MIN_ALT * MIN_ALT) / (Math.hypot(d.x, d.z) || 1);
        d.set(d.x * k, MIN_ALT, d.z * k);
      }
      s.position.copy(d).multiplyScalar(140);
      // full strength from 28° up, about 5 % less at MIN_ALT
      s.intensity = (theme === "dark" ? 1.5 : 2.3) * Math.min(1, 0.35 + d.y * 1.4) + 0.15;
      const low = Math.max(0, Math.min(1, (15 - env.sunAlt) / 15));
      s.color.copy(WHITE).lerp(WARM, 0.5 * low * (1 - night)).lerp(MOON_LIGHT, night);
    }
    if (hemi.current) hemi.current.intensity = (theme === "dark" ? 0.75 : 1.1) * (1 - 0.08 * night);
    // light theme: dusk and night shade the sky a little
    if (theme === "light" && scene.background instanceof THREE.Color) {
      bg.current.set(pal.bg).lerp(NIGHT_SKY, night * 0.35);
      scene.background.copy(bg.current);
    }
  });
  return (
    <>
      <hemisphereLight ref={hemi} args={[theme === "dark" ? "#9aa6b8" : "#ffffff", theme === "dark" ? "#141619" : "#c9c9c2", 0.6]} />
      <ambientLight intensity={theme === "dark" ? 0.32 : 0.35} />
      <directionalLight
        ref={sun}
        castShadow={shadows}
        position={[60, 90, 50]}
        intensity={1.6}
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-90}
        shadow-camera-right={90}
        shadow-camera-top={90}
        shadow-camera-bottom={-90}
        shadow-camera-near={1}
        shadow-camera-far={420}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
    </>
  );
}
