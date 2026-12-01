"use client";
// G4: a 3D benchmark for the site's own machines. It flies the main view through the same route on every device
// (whole building, front elevation, exploded floors, a floor cut open, the plan, back outside), asks for every
// frame meanwhile, and measures how long frames take. The result says whether the chosen preset suits the machine,
// and goes to the gateway so the control-room PCs and tablets can be compared in one list (Settings).
import { create } from "zustand";
import type { Bench3D } from "@bms/shared";
import { api } from "@/data/gateway";
import { useView, type Quality } from "@/state/view";
import { markMotion } from "./frames";

/** filled by the frame driver while a run is on */
export const benchRec = { active: false, times: [] as number[], renderer: "", canvas: [0, 0] as [number, number], dpr: 1 };

interface BenchUi {
  running: boolean;
  left: number;
  step: string;
  last: Bench3D | null;
}
const LAST_KEY = "bms.bench.last";
const loadLast = (): Bench3D | null => {
  try {
    const s = localStorage.getItem(LAST_KEY);
    return s ? (JSON.parse(s) as Bench3D) : null;
  } catch {
    return null;
  }
};
export const useBench = create<BenchUi>(() => ({ running: false, left: 0, step: "", last: typeof window === "undefined" ? null : loadLast() }));

const STEPS: { label: string; run: () => void }[] = [
  { label: "Whole building", run: () => { const v = useView.getState(); v.selectFloor(null); v.camera("iso"); } },
  { label: "Front elevation", run: () => useView.getState().camera("front") },
  { label: "Exploded floors", run: () => useView.getState().setMode("exploded") },
  { label: "First floor, cut open", run: () => useView.getState().selectFloor("FF") },
  { label: "Plan", run: () => useView.getState().setMode("plan") },
  { label: "Back outside", run: () => useView.getState().selectFloor(null) },
];
const STEP_MS = 4000;
export const BENCH_SECONDS = (STEPS.length * STEP_MS) / 1000;

let cancelled = false;
export const stopBench = () => {
  cancelled = true;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

/** smooth: 95 % of frames within 20 ms at 50 fps or more; acceptable: within 34 ms at 28 fps or more */
export function verdictOf(fps: number, p95: number): Bench3D["verdict"] {
  if (fps >= 50 && p95 <= 20) return "smooth";
  if (fps >= 28 && p95 <= 34) return "ok";
  return "slow";
}

/** run the benchmark in the main 3D view; resolves with the result (or null if stopped or the window was hidden) */
export async function runBench(device: string): Promise<Bench3D | null> {
  if (useBench.getState().running) return null;
  const v = useView.getState();
  const prev = { floor: v.floor, mode: v.mode, selection: v.selection };
  v.openWorkspace(null); // the main view, not the locator
  cancelled = false;
  benchRec.times = [];
  benchRec.renderer = "";
  useBench.setState({ running: true, left: BENCH_SECONDS, step: "Getting ready" });
  // let the canvas grow from the locator to the main view before timing anything
  markMotion(60, 1000);
  await sleep(900);
  benchRec.active = true;
  const start = performance.now();
  let hidden = false;
  for (const step of STEPS) {
    if (cancelled) break;
    step.run();
    useBench.setState({ step: step.label });
    const end = performance.now() + STEP_MS;
    while (performance.now() < end && !cancelled) {
      markMotion(60, 600); // every frame, for as long as the run lasts
      if (document.hidden) hidden = true;
      useBench.setState({ left: Math.max(0, Math.ceil(BENCH_SECONDS - (performance.now() - start) / 1000)) });
      await sleep(200);
    }
  }
  benchRec.active = false;
  useBench.setState({ running: false, left: 0, step: "" });
  // put the view back as it was, then reopen Settings where the run was started
  const after = useView.getState();
  if (prev.floor) after.selectFloor(prev.floor);
  else after.selectFloor(null);
  if (prev.mode !== useView.getState().mode) after.setMode(prev.mode);
  if (prev.selection) after.setSelection(prev.selection);
  after.setTool("settings");
  if (cancelled || hidden) return null;

  const t = benchRec.times;
  const gaps: number[] = [];
  for (let i = 1; i < t.length; i++) {
    const d = t[i] - t[i - 1];
    if (d < 1000) gaps.push(d);
  }
  if (gaps.length < 30) return null;
  const sorted = [...gaps].sort((a, b) => a - b);
  const span = (t[t.length - 1] - t[0]) / 1000;
  const fps = (t.length - 1) / span;
  const p50 = pct(sorted, 50), p95 = pct(sorted, 95), p99 = pct(sorted, 99);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const result: Bench3D = {
    id: `B-${Date.now().toString(36)}`,
    at: Date.now(),
    device: device.trim().slice(0, 60),
    preset: useView.getState().quality as Quality,
    seconds: r1(span),
    frames: t.length,
    fps: r1(fps),
    p50: r1(p50),
    p95: r1(p95),
    p99: r1(p99),
    slow: gaps.filter((g) => g > 50).length,
    renderer: benchRec.renderer.slice(0, 120),
    canvas: benchRec.canvas,
    dpr: r1(benchRec.dpr),
    screen: [Math.round(window.screen.width * (window.devicePixelRatio || 1)), Math.round(window.screen.height * (window.devicePixelRatio || 1))],
    ua: navigator.userAgent.slice(0, 160),
    verdict: verdictOf(fps, p95),
  };
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify(result));
  } catch {
    /* kept for this session only */
  }
  useBench.setState({ last: result });
  await api("/api/bench", { method: "POST", body: JSON.stringify(result) }).catch(() => undefined);
  return result;
}
