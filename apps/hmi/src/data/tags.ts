// Real-time tag store. Values are indexed by registry idx (the wire id).
// Components subscribe to individual points, so a 4 Hz delta stream never re-renders the whole HMI.
import { useCallback, useSyncExternalStore } from "react";
import type { Quality, Registry, Scalar, WirePoint } from "@bms/shared";
import { QUALITY_CODES } from "@bms/shared";

type Listener = () => void;

class TagStore {
  reg: Registry | null = null;
  values: Scalar[] = [];
  quality: Uint8Array = new Uint8Array(0);
  ts: Float64Array = new Float64Array(0);
  version = 0;
  stale = false; // gateway link lost → everything displayed as stale
  private listeners = new Map<number, Set<Listener>>();
  private global = new Set<Listener>();

  init(reg: Registry) {
    this.reg = reg;
    const n = reg.points.length;
    this.values = new Array(n).fill(null);
    this.quality = new Uint8Array(n).fill(QUALITY_CODES.indexOf("init"));
    this.ts = new Float64Array(n);
    this.version++;
  }
  idx(id: string | number): number {
    if (typeof id === "number") return id;
    return this.reg?.pointById.get(id)?.idx ?? -1;
  }
  apply(points: WirePoint[]) {
    const changed: number[] = [];
    for (const [i, v, q, t] of points) {
      if (i >= this.values.length) continue;
      this.values[i] = v;
      this.quality[i] = q;
      this.ts[i] = t;
      changed.push(i);
    }
    this.version++;
    for (const i of changed) this.listeners.get(i)?.forEach((l) => l());
    this.global.forEach((l) => l());
  }
  setStale(stale: boolean) {
    if (this.stale === stale) return;
    this.stale = stale;
    this.version++;
    this.listeners.forEach((set) => set.forEach((l) => l()));
    this.global.forEach((l) => l());
  }
  get(id: string | number): Scalar {
    const i = this.idx(id);
    return i < 0 ? null : this.values[i];
  }
  num(id: string | number, d = 0): number {
    const v = this.get(id);
    return typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : d;
  }
  bool(id: string | number) {
    return Boolean(this.get(id));
  }
  str(id: string | number) {
    const v = this.get(id);
    return v == null ? "" : String(v);
  }
  q(id: string | number): Quality {
    const i = this.idx(id);
    if (i < 0) return "bad";
    if (this.stale) return "stale";
    return QUALITY_CODES[this.quality[i]] ?? "bad";
  }
  subscribe(i: number, l: Listener) {
    if (!this.listeners.has(i)) this.listeners.set(i, new Set());
    this.listeners.get(i)!.add(l);
    return () => this.listeners.get(i)?.delete(l);
  }
  subscribeAll(l: Listener) {
    this.global.add(l);
    return () => this.global.delete(l);
  }
}

export const tags = new TagStore();

// Server snapshots: the store is empty while a page renders on the server (the component gallery at /ui), so points
// read as no value and bad quality until the client hydrates and subscribes.
const serverValue = (): Scalar => null;
const serverQuality = (): Quality => "bad";
const serverVersion = () => 0;

/** Subscribe to one point. Returns [value, quality]. */
export function useTag(id: string | undefined | null): [Scalar, Quality] {
  const i = id ? tags.idx(id) : -1;
  const sub = useCallback((l: Listener) => (i >= 0 ? tags.subscribe(i, l) : () => {}), [i]);
  const v = useSyncExternalStore(sub, () => (i >= 0 ? tags.values[i] : null), serverValue);
  const q = useSyncExternalStore(sub, () => (i >= 0 ? tags.q(i) : "bad"), serverQuality);
  return [v, q];
}
export const useNum = (id?: string | null, d = 0) => {
  const [v] = useTag(id);
  return typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : d;
};
export const useStr = (id?: string | null) => {
  const [v] = useTag(id);
  return v == null ? "" : String(v);
};
export const useBool = (id?: string | null) => Boolean(useTag(id)[0]);

/** Re-render at most every `ms` while any tag changes (for aggregates over many points). */
export function useTagVersion(ms = 500): number {
  const sub = useCallback(
    (l: Listener) => {
      let t: ReturnType<typeof setTimeout> | null = null;
      const un = tags.subscribeAll(() => {
        if (t) return;
        t = setTimeout(() => {
          t = null;
          l();
        }, ms);
      });
      return () => {
        un();
        if (t) clearTimeout(t);
      };
    },
    [ms],
  );
  return useSyncExternalStore(sub, () => tags.version, serverVersion);
}
