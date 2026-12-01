"use client";
import { CameraControls } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { FLOORS, ROOMS } from "@/data/building";
import { useLive } from "@/data/live";
import { useView } from "@/state/view";
import { CUT, ELEV, EXPLODE } from "./floorState";
import { H, X, Z } from "./geo";

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
/** honour the OS "reduce motion" setting: camera moves cut instead of flying */
const smooth = () => !(typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

function lookAtBox(c: CameraControls, box: THREE.Box3, az: number, polar: number, pad = 1.08) {
  const cam = c.camera as THREE.PerspectiveCamera;
  const center = box.getCenter(v1).clone();
  const r = (box.getSize(v2).length() / 2) * pad;
  const fov = (cam.fov * Math.PI) / 180;
  const fit = cam.aspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * cam.aspect) : fov;
  const dist = r / Math.sin(fit / 2);
  const pos = new THREE.Vector3(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az)).multiplyScalar(dist).add(center);
  void c.setLookAt(pos.x, pos.y, pos.z, center.x, center.y, center.z, smooth());
}
const floorY = (f: "GF" | "FF" | "RF") => ELEV[f] + (useView.getState().mode === "exploded" ? EXPLODE[f] : 0);

export function CameraRig({ pip }: { pip?: boolean }) {
  const ref = useRef<CameraControls>(null);
  const cam = useView((s) => s.cam);
  const size = useThree((s) => s.size);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const { mode, floor } = useView.getState();
    const plan = mode === "plan";
    const az = plan ? 0 : 0.42, polar = plan ? 0.0001 : 0.9;
    switch (cam.cmd) {
      case "iso":
      case "reset":
        lookAtBox(c, new THREE.Box3(new THREE.Vector3(X(-5), 0, Z(97)), new THREE.Vector3(X(205), mode === "exploded" ? 26 : 14, Z(-10))), 0.55, 1.0, 0.98);
        break;
      case "front":
        void c.setLookAt(0, 9, 92, 0, 6, 0, smooth());
        break;
      case "top": {
        const f = (cam.target ?? floor ?? "GF") as "GF" | "FF" | "RF";
        const y = floorY(f in ELEV ? f : "GF");
        lookAtBox(c, new THREE.Box3(new THREE.Vector3(X(-2), y, Z(94)), new THREE.Vector3(X(202), y + CUT, Z(-2))), 0, 0.0001, 0.92);
        break;
      }
      case "fit-floor": {
        const f = (cam.target ?? floor ?? "GF") as "GF" | "FF" | "RF";
        if (!(f in ELEV)) break;
        const y = floorY(f);
        const o = FLOORS[f].outline;
        const xs = o.map((p) => p[0]), ys = o.map((p) => p[1]);
        lookAtBox(c, new THREE.Box3(new THREE.Vector3(X(Math.min(...xs)), y, Z(Math.max(...ys))), new THREE.Vector3(X(Math.max(...xs)), y + CUT, Z(Math.min(...ys)))), az, plan ? 0.0001 : 0.82, 0.9);
        break;
      }
      case "fit-room": {
        const r = ROOMS.get(cam.target ?? "");
        if (!r) break;
        const y = r.floor === "SITE" ? 0 : floorY(r.floor);
        const m = 10;
        lookAtBox(c, new THREE.Box3(new THREE.Vector3(X(r.bb[0] - m), y, Z(r.bb[3] + m)), new THREE.Vector3(X(r.bb[2] + m), y + CUT, Z(r.bb[1] - m))), az, plan ? 0.0001 : 0.78, 1);
        break;
      }
      case "fit-device": {
        const d = useLive.getState().registry?.deviceById.get(cam.target ?? "");
        if (!d?.pos) break;
        const y = d.floor === "SITE" ? 0 : floorY(d.floor);
        const m = 16;
        lookAtBox(c, new THREE.Box3(new THREE.Vector3(X(d.pos[0] - m), y, Z(d.pos[1] + m)), new THREE.Vector3(X(d.pos[0] + m), y + H(Math.max(4, d.pos[2])), Z(d.pos[1] - m))), az, plan ? 0.0001 : 0.8, 1);
        break;
      }
      case "site":
        lookAtBox(c, new THREE.Box3(new THREE.Vector3(X(-40), 0, Z(155)), new THREE.Vector3(X(275), 6, Z(-60))), 0.5, 0.86, 0.92);
        break;
    }
  }, [cam.nonce, cam.cmd, cam.target]);
  // keep framing sensible when the viewport is resized (drawers, PiP, rotation)
  const last = useRef(size.width);
  useEffect(() => {
    if (Math.abs(size.width - last.current) > 120) {
      last.current = size.width;
      useView.getState().camera(useView.getState().cam.cmd, useView.getState().cam.target);
    }
  }, [size.width]);
  return <CameraControls ref={ref} makeDefault minDistance={4} maxDistance={pip ? 400 : 320} maxPolarAngle={Math.PI * 0.48} smoothTime={smooth() ? 0.42 : 0} draggingSmoothTime={0.12} dollySpeed={0.7} />;
}
