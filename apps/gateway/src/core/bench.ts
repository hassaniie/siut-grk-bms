import type { Bench3D } from "@bms/shared";

/**
 * 3D benchmark results (G4), from every console that ran the HMI's benchmark: the site compares its control-room
 * PCs and tablets in one list. Kept in the restart state (the last 50), not the audit journal: they are measurements
 * of the screens, not records of the plant.
 */
const KEEP = 50;
const PRESETS = ["low", "medium", "high", "control"] as const;
const VERDICTS = ["smooth", "ok", "slow"] as const;

export class BenchLog {
  list: Bench3D[] = [];
  private listeners: (() => void)[] = [];
  onChange(l: () => void) {
    this.listeners.push(l);
  }
  /** a result as sent by a console, checked field by field; null when it is not one */
  static parse(b: unknown, user: string, now: number): Bench3D | null {
    if (!b || typeof b !== "object") return null;
    const o = b as Record<string, unknown>;
    const num = (k: string, max: number) => (typeof o[k] === "number" && Number.isFinite(o[k]) && (o[k] as number) >= 0 && (o[k] as number) <= max ? (o[k] as number) : null);
    const str = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).slice(0, max) : "");
    const pair = (k: string, max: number): [number, number] | null => {
      const v = o[k];
      return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= max) ? [Math.round(v[0]), Math.round(v[1])] : null;
    };
    const preset = PRESETS.find((p) => p === o.preset);
    const verdict = VERDICTS.find((v) => v === o.verdict);
    const fps = num("fps", 1000), p50 = num("p50", 10_000), p95 = num("p95", 10_000), p99 = num("p99", 10_000), seconds = num("seconds", 600), frames = num("frames", 1e6), slow = num("slow", 1e6), dpr = num("dpr", 8);
    const canvas = pair("canvas", 20_000), screen = pair("screen", 20_000);
    if (!preset || !verdict || fps === null || p50 === null || p95 === null || p99 === null || seconds === null || frames === null || slow === null || dpr === null || !canvas || !screen) return null;
    return { id: `B-${now.toString(36)}`, at: now, user, device: str("device", 60).trim(), preset, seconds, frames, fps, p50, p95, p99, slow, renderer: str("renderer", 120), canvas, dpr, screen, ua: str("ua", 160), verdict };
  }
  add(r: Bench3D) {
    this.list = [r, ...this.list].slice(0, KEEP);
    for (const l of this.listeners) l();
  }
  restore(saved: Bench3D[] | undefined) {
    if (Array.isArray(saved)) this.list = saved.filter((r) => r && typeof r.id === "string").slice(0, KEEP);
  }
}
