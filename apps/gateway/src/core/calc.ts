import type { Registry } from "@bms/shared";
import { GENSET_FUEL, MDI_TARGET_KW } from "@bms/shared";
import type { TagDB } from "./tagdb";

/**
 * Gateway-computed points (source "calc"): forecasts and autonomy figures, written into the point database like any
 * field value, so every console, faceplate, trend and alarm rule sees the same number whatever the field driver.
 * - tank `eta`: minutes until the level trend reaches low-low (F11);
 * - meter `eta`: minutes until the load trend reaches 100 % (F11);
 * - main incomer `demandUse`: 15-min demand as a share of the month's MDI target (F8);
 * - genset `fuelL` and `autonomy`: litres in the day tank and hours of running left (F8).
 * A forecast is empty (null) unless the trend is steady enough to trust: a straight-line fit over the last minutes
 * whose fit (r²) and slope clear a threshold, so noise never turns into an alarm.
 */
export interface Trend {
  /** change per minute */
  slope: number;
  /** goodness of fit, 0–1 */
  r2: number;
  /** minutes covered by the samples */
  span: number;
}

/** least-squares straight line through (time, value) samples */
export function trend(samples: { t: number; v: number }[]): Trend | null {
  const n = samples.length;
  if (n < 6) return null;
  const t0 = samples[0].t;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (const s of samples) {
    const x = (s.t - t0) / 60_000;
    sx += x;
    sy += s.v;
    sxx += x * x;
    sxy += x * s.v;
    syy += s.v * s.v;
  }
  const dx = n * sxx - sx * sx;
  if (dx <= 0) return null;
  const cov = n * sxy - sx * sy;
  const dy = n * syy - sy * sy;
  return { slope: cov / dx, r2: dy <= 1e-12 ? 0 : (cov * cov) / (dx * dy), span: (samples[n - 1].t - t0) / 60_000 };
}

const TANK_WINDOW = 15 * 60_000;
const LOAD_WINDOW = 10 * 60_000;
const LOW_LOW = 10;

export class CalcEngine {
  private samples = new Map<string, { t: number; v: number }[]>();
  constructor(private reg: Registry, private db: TagDB, private now: () => number) {}

  private has(id: string) {
    return this.reg.pointById.has(id);
  }
  private num(id: string): number | null {
    const v = this.db.get(id);
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  /**
   * Keep the last `window` ms of a point's values and return them. A jump bigger than `jump` between two samples is
   * a step (a pump set, a scanner switched on, a sensor reset), not a trend: the fit restarts from it.
   */
  private window(id: string, t: number, windowMs: number, jump: number) {
    const v = this.num(id);
    let arr = this.samples.get(id);
    if (!arr) this.samples.set(id, (arr = []));
    if (v !== null) {
      const last = arr.at(-1);
      if (last && Math.abs(v - last.v) > jump) arr.length = 0;
      arr.push({ t, v });
    }
    while (arr.length && t - arr[0].t > windowMs) arr.shift();
    return arr;
  }
  private write(id: string, v: number | null) {
    if (this.has(id)) this.db.set(id, v);
  }

  /** recompute every calc point (call every few seconds) */
  tick() {
    const t = this.now();
    const supplyKw = (this.num("RF.LV.EN.EMI1.kw") ?? 0) + (this.num("RF.LV.EN.EMI2.kw") ?? 0);
    const gensets = this.reg.devices.filter((d) => d.kind === "genset");
    const usable = Math.max(1, gensets.filter((g) => this.db.str(`${g.id}.status`) !== "fault").length);
    for (const d of this.reg.devices) {
      if (d.kind === "tank") {
        const lvl = this.num(`${d.id}.level`);
        const tr = trend(this.window(`${d.id}.level`, t, TANK_WINDOW, 5));
        // already at low-low: the low-low alarm speaks for itself, the forecast steps aside
        const eta = lvl !== null && lvl > LOW_LOW && tr && tr.span >= 3 && tr.slope < -0.03 && tr.r2 > 0.5 ? (lvl - LOW_LOW) / -tr.slope : null;
        this.write(`${d.id}.eta`, eta === null || eta > 24 * 60 ? null : Math.round(eta));
      } else if (d.kind === "meter" && this.has(`${d.id}.eta`)) {
        const load = this.num(`${d.id}.load`);
        const tr = trend(this.window(`${d.id}.load`, t, LOAD_WINDOW, 15));
        const eta = load !== null && load < 100 && tr && tr.span >= 3 && tr.slope > 0.15 && tr.r2 > 0.6 ? (100 - load) / tr.slope : null;
        this.write(`${d.id}.eta`, eta === null || eta > 240 ? null : Math.round(eta));
        if (this.has(`${d.id}.demandUse`)) {
          const demand = this.num(`${d.id}.demand`);
          this.write(`${d.id}.demandUse`, demand === null ? null : Math.round((demand / MDI_TARGET_KW) * 100));
        }
      } else if (d.kind === "genset") {
        const pct = this.num(`${d.id}.fuel`);
        if (pct === null) continue;
        const litres = (pct / 100) * GENSET_FUEL.tankL;
        const status = this.db.str(`${d.id}.status`);
        const running = status === "running" || status === "on-load" || status === "cooldown";
        // running: at its own load; on standby: at its share of the building's load if WAPDA failed now
        const kw = running ? this.num(`${d.id}.kw`) ?? 0 : supplyKw / usable;
        const lph = GENSET_FUEL.idleLph + GENSET_FUEL.perKwLph * kw;
        this.write(`${d.id}.fuelL`, Math.round(litres));
        this.write(`${d.id}.autonomy`, +(litres / lph).toFixed(1));
      }
    }
  }
}
