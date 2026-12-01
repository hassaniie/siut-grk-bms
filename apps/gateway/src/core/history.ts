import type { DeviceDef, PointDef, Registry, Scalar } from "@bms/shared";
import { CONTRACT_DEMAND_KW, SLD_NODES } from "@bms/shared";
import { weatherAt } from "../sim/weather";
import type { SimClock } from "./clock";
import { hashStr, noise1 } from "./rng";
import { type HistoryBackend, stepBuckets } from "./store";
import type { TagDB } from "./tagdb";

export interface Series {
  from: number;
  to: number;
  step: number;
  t: number[];
  series: Record<string, (number | null)[]>;
  enums: Record<string, string[] | undefined>;
}

/** Typical peak kW per meter for synthetic (pre-demo) history */
const PEAK: Record<string, number> = {
  "RF.LV.EN.EMI1": 410, "RF.LV.EN.F01": 52, "RF.LV.EN.F02": 46, "RF.LV.EN.F03": 58, "RF.LV.EN.F04": 55, "RF.LV.EN.F05": 4.6, "RF.LV.EN.F06": 3.1,
  "RF.LV.EN.F07": 26, "RF.LV.EN.F08": 7, "RF.LV.EN.F09": 95, "RF.LV.EN.F10": 2.4, "RF.LV.EN.F11": 2.2, "RF.LV.EN.F12": 6,
};
const hospitalShape = (t: number) => {
  const d = new Date(t + 5 * 3600_000);
  const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  const wd = d.getUTCDay();
  const day = Math.max(0, Math.sin(((h - 6) / 15) * Math.PI));
  const season = [1.0, 0.98, 1.05, 1.2, 1.45, 1.6, 1.55, 1.5, 1.4, 1.2, 1.02, 1.0][d.getUTCMonth()];
  return (0.55 + 0.45 * day * (wd === 0 ? 0.6 : 1)) * season;
};

export function synthKw(meterId: string, t: number, ratingA?: number): number {
  if (meterId === "RF.LV.EN.EMPV") return -(Math.min(1, weatherAt(t).solar / 1000) * 120 * 0.83);
  if (/EMI2|EMG/.test(meterId)) return outageAt(t) ? (/EMI2/.test(meterId) ? 380 : 190) * hospitalShape(t) : 0;
  const peak = PEAK[meterId.replace("EMF", "F").replace("RF.LV.EN.F", "RF.LV.EN.F")] ?? PEAK[meterId] ?? (ratingA ? ratingA * 0.693 * 0.3 * 0.9 : 5);
  const n = 1 + noise1(hashStr(meterId), t / 1800_000) * 0.08;
  if (meterId === "RF.LV.EN.EMI1") return outageAt(t) ? 0 : peak * hospitalShape(t) * n - Math.min(1, weatherAt(t).solar / 1000) * 99;
  return peak * hospitalShape(t) * n;
}
/** Two load-shedding events in the past month (common in Pakistan) */
export function outageAt(t: number): boolean {
  const day = Math.floor(t / 86400_000);
  const k = hashStr("outage" + day) % 100;
  if (k > 7) return false;
  const h = new Date(t + 5 * 3600_000).getUTCHours() + new Date(t + 5 * 3600_000).getUTCMinutes() / 60;
  const start = 9 + (k % 8);
  return h >= start && h < start + 1.2;
}

/**
 * The historian: a live 12-hour ring buffer of 30-second samples in memory, backed by the durable store (S9) for
 * everything older and across restarts. The demo makes up a deterministic past only for times before the store has
 * anything; with demo mode off, there is no made-up history.
 */
export class History {
  private cap: number;
  private times: Float64Array;
  private head = 0;
  private count = 0;
  private cols = new Map<number, Float32Array>();
  private points: PointDef[];
  private res: Float64Array;
  private lastHour = -1;
  private lastPrune = 0;
  /** writes to the store, one after another (a network database must not reorder a rewind and the next sample) */
  private writes: Promise<unknown> = Promise.resolve();
  private write(fn: () => Promise<unknown>) {
    this.writes = this.writes.then(fn).catch((e) => console.error("[bms-gateway] history write failed:", (e as Error).message));
    return this.writes;
  }
  /** every write handed to the store so far has been carried out (tests, shutdown) */
  flushed() {
    return this.writes;
  }
  constructor(private reg: Registry, private db: TagDB, private clock: SimClock, sampleSec: number, keepHours: number, readonly store?: HistoryBackend, private demo = true) {
    this.cap = Math.ceil((keepHours * 3600) / sampleSec);
    this.times = new Float64Array(this.cap);
    this.points = reg.points.filter((p) => p.history);
    for (const p of this.points) this.cols.set(p.idx, new Float32Array(this.cap).fill(NaN));
    // a stored row is written when a value moves by more than its display resolution (enums and booleans: any change)
    this.res = new Float64Array(this.points.map((p) => (p.type === "number" ? Math.pow(10, -(p.decimals ?? 1)) : 0.5)));
  }
  private num(p: PointDef, v: Scalar): number {
    if (v == null) return NaN;
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (p.enum) return p.enum.indexOf(String(v));
    return NaN;
  }
  sample() {
    const t = this.clock.now();
    // Scenario time jumps (day / night / reset) break the timeline: start a fresh, contiguous live window
    // so the buffer stays monotonic and never interleaves samples from different "timelines".
    if (this.count) {
      const last = this.times[(this.head - 1 + this.cap) % this.cap];
      if (t <= last && this.store) {
        // the clock went back: what was stored "after" it is withdrawn
        const s = this.store;
        void this.write(() => s.rewind(t));
        this.sinceCache.clear();
      }
      if (t <= last || t - last > Math.max(15 * 60_000, 40_000 * Math.max(1, this.clock.speed))) {
        this.count = 0;
        this.lastHour = -1;
      }
    }
    // an hour has ended: its average, minimum and maximum go to the store, from the complete live samples
    const hour = Math.floor(t / 3600_000);
    if (this.store && this.lastHour >= 0 && hour > this.lastHour) this.rollup(this.lastHour * 3600_000);
    this.lastHour = hour;
    this.times[this.head] = t;
    for (const p of this.points) this.cols.get(p.idx)![this.head] = this.num(p, this.db.get(p.idx));
    if (this.store) {
      const h = this.head, s = this.store;
      const rows = this.points.map((p, i) => ({ key: p.id, v: this.cols.get(p.idx)![h], res: this.res[i] }));
      void this.write(() => s.record(t, rows));
      if (Date.now() - this.lastPrune > 6 * 3600_000) {
        this.lastPrune = Date.now();
        void this.write(() => s.prune(t));
      }
    }
    this.head = (this.head + 1) % this.cap;
    this.count = Math.min(this.cap, this.count + 1);
  }
  private rollup(from: number) {
    const to = from + 3600_000;
    const phys = (j: number) => (this.head - this.count + j + this.cap) % this.cap;
    const rows: { key: string; avg: number; min: number; max: number; n: number }[] = [];
    for (const p of this.points) {
      const col = this.cols.get(p.idx)!;
      let sum = 0, n = 0, min = Infinity, max = -Infinity;
      for (let j = 0; j < this.count; j++) {
        const k = phys(j), ti = this.times[k];
        if (ti < from || ti >= to) continue;
        const v = col[k];
        if (Number.isNaN(v)) continue;
        sum += v;
        n++;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (n) rows.push({ key: p.id, avg: sum / n, min, max, n });
    }
    const s = this.store!;
    void this.write(() => s.rollupHour(from, rows));
  }
  private oldest() {
    return this.count ? this.times[(this.head - this.count + this.cap) % this.cap] : Infinity;
  }

  synth(p: PointDef, d: DeviceDef, t: number): number | null {
    if (p.source?.driver === "calc") return null; // a forecast has no past to make up: it starts when the gateway does
    const now = this.clock.now();
    const cur = this.num(p, this.db.get(p.idx));
    const k = hashStr(p.id);
    const w = () => weatherAt(t);
    const shape = hospitalShape(t);
    const hour = new Date(t + 5 * 3600_000).getUTCHours();
    switch (d.kind) {
      case "weather": {
        const v = w()[p.key as keyof ReturnType<typeof weatherAt>];
        return typeof v === "number" ? v : null;
      }
      case "meter": {
        const rating = Number((d.meta as { rating?: number })?.rating ?? 100);
        const kw = Math.abs(synthKw(d.id, t, rating));
        if (p.key === "kw" || p.key === "demand") return d.id === "RF.LV.EN.EMPV" ? -kw : kw;
        if (p.key === "vll") return kw > 0 || !/EMI2|EMG/.test(d.id) ? 400 - shape * 6 + noise1(k, t / 600_000) * 2 : 0;
        if (p.key === "pf") return 0.94 + noise1(k, t / 900_000) * 0.025;
        if (p.key === "load") return ((kw * 1000) / (1.732 * 400 * 0.93) / rating) * 100;
        if (p.key === "kwh") return Math.max(0, cur - (now - t) / 3600_000 * Math.abs(synthKw(d.id, now, rating)) * 0.78);
        return cur;
      }
      case "transformer":
        if (p.key === "load") return (Math.max(0, synthKw("RF.LV.EN.EMI1", t)) / 1000) * 105;
        if (p.key === "kva") return Math.max(0, synthKw("RF.LV.EN.EMI1", t)) * 1.05;
        if (p.key === "oilT") return w().temp + 22 + shape * 14;
        return cur;
      case "inverter":
        if (p.key === "kw") return Math.min(60, (w().solar / 1000) * 60 * 0.83);
        if (p.key === "kwhDay") {
          let e = 0;
          const midnight = t - (((t + 5 * 3600_000) % 86400_000) as number);
          for (let s = midnight; s < t; s += 900_000) e += Math.min(60, (weatherAt(s).solar / 1000) * 60 * 0.83) * 0.25;
          return e;
        }
        return cur;
      case "genset":
        if (p.key === "kw") return outageAt(t) ? 190 * shape : 0;
        if (p.key === "status") return outageAt(t) ? 3 : 0;
        if (p.key === "engT") return outageAt(t) ? 84 : 34;
        if (p.key === "bearT") return outageAt(t) ? 58 : 30;
        if (p.key === "oilP") return outageAt(t) ? 4.1 : 0;
        if (p.key === "fuel") return Math.min(100, cur + ((now - t) / 86400_000) * 1.2);
        if (p.key === "hours") return Math.max(0, cur - (now - t) / 3600_000 * 0.06);
        return cur;
      case "grid":
        if (p.key === "status") return outageAt(t) ? 1 : 0;
        if (p.key === "kv") return outageAt(t) ? 0 : 11.05 + noise1(k, t / 600_000) * 0.1;
        return cur;
      // split ACs: technical rooms held around the clock
      case "split": {
        const sp = 22 + (k % 3);
        if (p.key === "rt") return sp + 0.3 + noise1(k, t / 1200_000) * 0.6;
        if (p.key === "sp") return sp;
        if (p.key === "on") return 1;
        if (p.key === "status") return noise1(k, t / 900_000) > 0.2 ? 1 : 0;
        if (p.key === "kwh") return Math.max(0, cur - (now - t) / 3600_000 * 0.8);
        if (p.key === "hours") return Math.max(0, cur - (now - t) / 3600_000 * 0.7);
        return cur;
      }
      // clinical room sensors (F10): held in band, a little humidity swing with the day
      case "env":
        if (p.key === "temp") return (d.meta as { band?: string })?.band === "imaging" ? 20.8 + noise1(k, t / 1500_000) * 0.5 : 22.3 + noise1(k, t / 1500_000) * 0.6;
        if (p.key === "rh") return 41 + noise1(k + 1, t / 3600_000) * 4;
        return cur;
      case "dp":
        if (p.key === "pa") return -8 + noise1(k, t / 60_000) * 0.4;
        if (p.key === "fan") return 0;
        if (p.key === "door") return 0;
        return cur;
      // AHUs run around the clock: supply air follows the cooling load, return air holds its set point
      case "ahu": {
        const sp = 23 + (k % 2);
        const sat = 13.5 + (1 - shape) * 2.5 + noise1(k, t / 900_000) * 0.6;
        if (p.key === "sat") return sat;
        if (p.key === "rat") return sp + 0.2 + noise1(k + 1, t / 900_000) * 0.6;
        if (p.key === "sah") return 86 + noise1(k + 2, t / 1800_000) * 4;
        if (p.key === "rah") return 46 + noise1(k + 3, t / 3600_000) * 5;
        if (p.key === "sp") return sp;
        if (p.key === "fan") return 72 + noise1(k + 4, t / 1200_000) * 3;
        if (p.key === "pr") return 280 + noise1(k + 5, t / 1200_000) * 12;
        if (p.key === "coil") return 40 + 45 * shape;
        if (p.key === "heater") return 0;
        if (p.key === "kw") return 3.4 + noise1(k + 6, t / 1200_000) * 0.3;
        if (p.key === "g4" || p.key === "f9") return Math.max(60, cur - (now - t) / 3600_000 * (p.key === "g4" ? 0.25 : 0.35));
        if (p.key === "kwh") return Math.max(0, cur - (now - t) / 3600_000 * 3.4);
        if (p.key === "hours") return Math.max(0, cur - (now - t) / 3600_000);
        if (p.key === "on") return 1;
        if (p.key === "status" || p.key === "flow" || p.key === "cool") return 0;
        return cur;
      }
      case "cu": {
        const standby = Boolean((d.meta as { standby?: boolean })?.standby);
        if (standby) return p.key === "status" ? 1 : p.key === "kw" ? 0.1 : p.key === "cap" ? 0 : cur;
        if (p.key === "kw") return 12 + 16 * shape + noise1(k, t / 900_000) * 1.5;
        if (p.key === "cap") return 40 + 45 * shape;
        if (p.key === "status") return 0;
        if (p.key === "ambient") return w().temp + 1.5;
        if (p.key === "hours") return Math.max(0, cur - (now - t) / 3600_000 * 0.8);
        return cur;
      }
      case "ef":
        if (p.key === "on") return 1;
        if (p.key === "status" || p.key === "flow") return 0;
        if (p.key === "hours") return Math.max(0, cur - (now - t) / 3600_000);
        return cur;
      case "cav":
        if (p.key === "flow") return 100 + noise1(k, t / 600_000) * 3;
        if (p.key === "reheat") return 12 + noise1(k + 1, t / 1800_000) * 8;
        if (p.key === "rt") return 23 + noise1(k + 2, t / 1500_000) * 0.4;
        if (p.key === "sp") return 23;
        if (p.key === "damper") return 62;
        if (p.key === "status") return 0;
        return cur;
      case "lt-group": {
        const lvl = hour >= 7 && hour < 21 ? 70 * shape : 18;
        if (p.key === "level") return lvl;
        if (p.key === "on") return lvl > 0 ? 1 : 0;
        if (p.key === "kw") return (cur || 0.1) * (lvl / 70);
        if (p.key === "occupied") return hour >= 8 && hour < 18 ? 1 : 0;
        if (p.key === "lux") return w().solar * 0.6 + lvl * 4.6;
        return cur;
      }
      case "lt-ext":
        if (p.key === "on") return w().sunAlt < -1 ? 1 : 0;
        if (p.key === "kw") return w().sunAlt < -1 ? Number((d.meta as { kw?: number })?.kw ?? 1) : 0;
        return cur;
      case "tank": {
        const ph = ((t / 3600_000) % 5) / 5;
        if (p.key === "level") return d.id.includes("OHWT") ? 92 - 50 * ph + noise1(k, t / 300_000) * 2 : 62 + 18 * Math.sin((t / 86400_000) * Math.PI * 2 + k);
        return cur;
      }
      case "flowmeter":
        if (p.key === "flow") return d.id.includes("FM01") ? 10 + 30 * shape : hour >= 6 && hour < 10 ? 115 : hour >= 17 && hour < 20 ? 115 : 0;
        if (p.key === "today") return (hour + new Date(t + 5 * 3600_000).getUTCMinutes() / 60) * 1450;
        return cur;
      case "ptx": return 2.0 + noise1(k, t / 600_000) * 0.15;
      case "ro":
        if (p.key === "cond") return 8.6 + noise1(k, t / 3600_000) * 2;
        if (p.key === "permeate") return hour >= 6 && hour < 22 ? 1750 : 0;
        return cur;
      case "pump":
        if (p.key === "run") return ((t / 3600_000) % 5) / 5 > 0.85 ? 1 : 0;
        if (p.key === "status") return ((t / 3600_000) % 5) / 5 > 0.85 ? 0 : 1;
        return cur;
      case "busbar":
        if (p.key === "v") return 400 - shape * 6 + noise1(k, t / 600_000) * 2;
        return cur;
      case "pfi":
        if (p.key === "kvar") return 100 + 150 * shape;
        return cur;
      default:
        return Number.isNaN(cur) ? null : cur;
    }
  }

  async query(ids: string[], from: number, to: number, step: number): Promise<Series> {
    step = Math.max(10_000, step);
    const n = Math.min(4000, Math.floor((to - from) / step) + 1);
    const t: number[] = [];
    for (let i = 0; i < n; i++) t.push(from + i * step);
    const series: Record<string, (number | null)[]> = {};
    const enums: Record<string, string[] | undefined> = {};
    const oldest = this.oldest();
    const phys = (j: number) => (this.head - this.count + j + this.cap) % this.cap;
    /** first logical index whose time is >= x (buffer is contiguous and monotonic) */
    const lowerBound = (x: number) => {
      let lo = 0, hi = this.count;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (this.times[phys(mid)] < x) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const now = this.clock.now();
    for (const id of ids) {
      const p = this.reg.pointById.get(id);
      if (!p) continue;
      const d = this.reg.deviceById.get(p.device)!;
      enums[id] = p.enum;
      const col = this.cols.get(p.idx);
      const out: (number | null)[] = [];
      // older than the live window: the durable store (step values time-weighted per bucket; hourly figures beyond 7 days)
      const until = Math.min(this.count ? oldest : Infinity, now);
      // a store that cannot answer (a database that is down) leaves the older part to the demo's past, or a gap
      const stored = this.store && p.history && from < until ? await this.fromStore(id, t, step, until, Boolean(p.enum) || p.type === "bool").catch(() => null) : null;
      const since = stored ? await this.storedSince(id).catch(() => null) : null;
      for (const [k, ti] of t.entries()) {
        if (col && this.count && ti + step > oldest) {
          // live window: average the samples in the bucket, else interpolate between neighbours
          let s = 0, c = 0;
          const j0 = lowerBound(ti);
          for (let j = j0; j < this.count && this.times[phys(j)] < ti + step; j++) { const v = col[phys(j)]; if (!Number.isNaN(v)) { s += v; c++; } }
          if (c) { out.push(p.enum ? Math.round(s / c) : s / c); continue; }
          if (j0 > 0 && j0 < this.count) {
            const a = phys(j0 - 1), b = phys(j0);
            const va = col[a], vb = col[b];
            if (!Number.isNaN(va) && !Number.isNaN(vb)) {
              const f = (ti + step / 2 - this.times[a]) / Math.max(1, this.times[b] - this.times[a]);
              out.push(p.enum ? (f < 0.5 ? va : vb) : va + (vb - va) * Math.max(0, Math.min(1, f)));
              continue;
            }
          }
          if (j0 >= this.count && ti <= this.clock.now()) {
            // after the newest sample: hold the last value
            const v = col[phys(this.count - 1)];
            if (!Number.isNaN(v)) { out.push(v); continue; }
          }
        }
        if (ti > now) { out.push(null); continue; }
        const sv = stored?.[k];
        if (sv != null && Number.isFinite(sv)) { out.push(+sv.toFixed(3)); continue; }
        // nothing recorded: the demo makes up a plausible past; a real installation shows a gap
        if (!this.demo || (stored && since !== null && ti >= since)) { out.push(null); continue; }
        const v = this.synth(p, d, ti);
        out.push(v == null || Number.isNaN(v) ? null : +v.toFixed(3));
      }
      series[id] = out;
    }
    return { from, to, step, t, series, enums };
  }

  private sinceCache = new Map<string, number | null>();
  private async storedSince(id: string): Promise<number | null> {
    if (!this.store) return null;
    if (!this.sinceCache.has(id)) this.sinceCache.set(id, await this.store.first(id));
    return this.sinceCache.get(id)!;
  }
  private async fromStore(id: string, t: number[], step: number, until: number, enumLike: boolean): Promise<(number | null)[]> {
    const s = this.store!;
    const from = t[0], to = Math.min(t[t.length - 1] + step, until);
    // a point first recorded since the last look gets its start re-read
    if (this.sinceCache.get(id) === null) this.sinceCache.delete(id);
    if (to - from <= 7 * 86400_000 || step < 3600_000) return stepBuckets(await s.raw(id, from, to), t, step, until, enumLike);
    const rows = await s.hourly(id, from, to);
    let i = 0;
    return t.map((ti) => {
      let sum = 0, n = 0, last: number | null = null;
      while (i < rows.length && rows[i].t < ti) i++;
      for (let j = i; j < rows.length && rows[j].t < ti + step; j++) { sum += rows[j].avg; n++; last = rows[j].avg; }
      return n ? (enumLike ? Math.round(last!) : sum / n) : null;
    });
  }
  /** a point's value at a moment, from the store (or the live value for now and later) */
  private async valueAt(id: string, t: number): Promise<number | null> {
    if (t >= this.clock.now()) {
      const v = this.db.get(id);
      return typeof v === "number" ? v : null;
    }
    const rows = this.store ? await this.store.raw(id, t, t).catch(() => []) : [];
    return rows.length ? rows[rows.length - 1].v : null;
  }

  /** energy per bucket (kWh): from the meters' stored energy counters where recorded, else (demo) a synthetic profile */
  async consumption(meterIds: string[], from: number, to: number, bucket: "hour" | "day" | "month") {
    const buckets: { start: number; label: string }[] = [];
    const lt = (t: number) => new Date(t + 5 * 3600_000);
    let cur = from;
    while (cur < to && buckets.length < 400) {
      const d = lt(cur);
      let next: number;
      if (bucket === "hour") next = cur + 3600_000;
      else if (bucket === "day") next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - 5 * 3600_000;
      else next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 5 * 3600_000;
      buckets.push({ start: cur, label: bucket === "month" ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}` : bucket === "day" ? `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}` : `${String(d.getUTCHours()).padStart(2, "0")}:00` });
      cur = next;
    }
    const rows: Record<string, number[]> = {};
    for (const id of meterIds) {
      const d = this.reg.deviceById.get(id);
      const rating = Number((d?.meta as { rating?: number })?.rating ?? 100);
      // the meter's energy counter: the device's own, or the analyser on a feeder
      const counter = this.reg.pointById.has(`${id}.kwh`) ? `${id}.kwh` : SLD_NODES.find((n) => n.id === id)?.meter ? `${SLD_NODES.find((n) => n.id === id)!.meter}.kwh` : null;
      const since = counter ? await this.storedSince(counter).catch(() => null) : null;
      const out: number[] = [];
      for (const [i, b] of buckets.entries()) {
        const end = Math.min(i + 1 < buckets.length ? buckets[i + 1].start : to, to);
        if (counter && since !== null && b.start >= since) {
          const a = await this.valueAt(counter, b.start), z = await this.valueAt(counter, end);
          if (a !== null && z !== null && z >= a) { out.push(Math.round((z - a) * 10) / 10); continue; }
        }
        if (!this.demo) { out.push(0); continue; }
        const stepMs = bucket === "month" ? 6 * 3600_000 : bucket === "day" ? 3600_000 : 900_000;
        let e = 0;
        for (let s = b.start; s < end; s += stepMs) e += Math.abs(synthKw(id, s + stepMs / 2, rating)) * (Math.min(stepMs, end - s) / 3600_000);
        out.push(Math.round(e * 10) / 10);
      }
      rows[id] = out;
    }
    return { buckets: buckets.map((b) => ({ start: b.start, label: b.label })), rows, contractDemand: CONTRACT_DEMAND_KW };
  }
}
