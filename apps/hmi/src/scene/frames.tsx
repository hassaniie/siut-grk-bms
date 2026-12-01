"use client";
// Render on demand (G1). The canvas draws only when something needs it, at the lowest rate that keeps it right:
// - every display frame while the operator interacts, the camera flies or floors move;
// - 10–30 fps while something animates (an unacknowledged alarm blinking, a PA broadcast, smoke, a genset running);
// - 4 fps otherwise, enough for live values (the overlay itself recomputes at 4 Hz).
// A wall display or a tablet showing a calm plant then costs a fraction of the GPU time, heat and battery.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { useView } from "@/state/view";
import { benchRec } from "./bench";

const IDLE_FPS = 4;
/** how long after a view change (selection, floor, mode, hover, theme…) the canvas renders at full rate */
const BUSY_MS = 1500;
const until = new Map<number, number>();
// QA: which rates are being asked for, and until when (performance.now() ms)
(globalThis as { __bmsMotion?: Map<number, number> }).__bmsMotion = until;

/** an animated part asks for `fps` frames per second for the next `ms` (call it from useFrame while it animates) */
export function markMotion(fps: number, ms = 400) {
  const t = performance.now() + ms;
  if ((until.get(fps) ?? 0) < t) until.set(fps, t);
}
function wantedFps(now: number) {
  let best = IDLE_FPS;
  for (const [fps, t] of until) if (t > now && fps > best) best = fps;
  return best;
}

export function FrameDriver({ onDecline }: { onDecline: () => void }) {
  const invalidate = useThree((s) => s.invalidate);
  const clock = useThree((s) => s.clock);
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    // the first frame after an idle gap would otherwise carry the whole gap as its time step and jump a camera
    // flight most of the way at once: cap every step at 1/30 s (elapsed time, used by pulses and blinks, stays real)
    const getDelta = clock.getDelta.bind(clock);
    clock.getDelta = () => Math.min(getDelta(), 1 / 30);
    const unsub = useView.subscribe(() => {
      markMotion(60, BUSY_MS);
      invalidate();
    });
    markMotion(60, BUSY_MS);
    let raf = 0, last = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const fps = wantedFps(now);
      if (now - last >= 1000 / fps - 3) {
        last = now;
        invalidate();
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      unsub();
      clock.getDelta = getDelta;
    };
  }, [invalidate, clock]);

  // Quality step-down for slow GPUs: measured only while the canvas is asked for full rate (a low frame count when
  // idle is by design, not slowness). Three seconds in a row below 40 fps lowers the quality once.
  const perf = useRef({ t0: 0, n: 0, low: 0, prev: 0, done: false });
  useFrame(() => {
    // rendered-frame counter for QA: read window.__bmsFrames twice, a second apart
    const g = globalThis as { __bmsFrames?: number };
    g.__bmsFrames = (g.__bmsFrames ?? 0) + 1;
    // G4 benchmark: the time of every rendered frame, and what draws them
    if (benchRec.active) {
      benchRec.times.push(performance.now());
      if (!benchRec.renderer) {
        const ctx = gl.getContext();
        const ext = ctx.getExtension("WEBGL_debug_renderer_info");
        benchRec.renderer = String(ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER));
      }
      benchRec.canvas = [gl.domElement.width, gl.domElement.height];
      benchRec.dpr = gl.getPixelRatio();
    }
    const p = perf.current;
    if (p.done) return;
    const now = performance.now();
    const gap = now - p.prev;
    p.prev = now;
    // not asked for full rate, or the page was hidden (no frames at all): start a fresh window
    if (wantedFps(now) < 60 || gap > 250) {
      p.t0 = 0;
      return;
    }
    if (!p.t0) {
      p.t0 = now;
      p.n = 0;
      return;
    }
    p.n++;
    if (now - p.t0 >= 1000) {
      p.low = (p.n * 1000) / (now - p.t0) < 40 ? p.low + 1 : 0;
      p.t0 = now;
      p.n = 0;
      if (p.low >= 3) {
        p.done = true;
        onDecline();
      }
    }
  });
  return null;
}
