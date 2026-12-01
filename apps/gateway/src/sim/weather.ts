import * as SunCalc from "suncalc";
import { clamp, hashStr, noise1 } from "../core/rng";
import type { SimCtx, SimModule } from "./context";

// Gujjar Khan (Potohar plateau) monthly normals, °C
const HI = [17, 19, 24, 30, 36, 38, 35, 33, 33, 30, 24, 19];
const LO = [3, 6, 11, 16, 21, 25, 25, 24, 21, 15, 9, 4];
const LAT = 33.2559, LON = 73.3043;
const K = hashStr("weather");
// suncalc v2 returns degrees (v1 returned radians). Probe once: equinox noon at 0°/0° is ~90° high.
const SUNCALC_DEG = Math.abs(SunCalc.getPosition(new Date(Date.UTC(2024, 2, 20, 12)), 0, 0).altitude) > 2;

export interface WeatherNow {
  temp: number; rh: number; wind: number; windDir: number; rain: number; solar: number; cloud: number; aqi: number; pm25: number; co2: number; pressure: number; sunAlt: number;
}

/** Deterministic weather model: same function drives live values and synthetic history. */
export function weatherAt(t: number): WeatherNow {
  const d = new Date(t + 5 * 3600_000);
  const m = d.getUTCMonth();
  const frac = (d.getUTCDate() - 1) / 30;
  const m2 = (m + 1) % 12;
  const hi = HI[m] + (HI[m2] - HI[m]) * frac, lo = LO[m] + (LO[m2] - LO[m]) * frac;
  const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  const mean = (hi + lo) / 2, amp = (hi - lo) / 2;
  const diurnal = Math.sin(((h - 9) / 24) * Math.PI * 2);
  const hours = t / 3600_000;
  const cloud = clamp(25 + noise1(K + 1, hours / 9) * 45 + noise1(K + 2, hours / 2) * 12, 0, 100);
  const temp = mean + amp * diurnal - cloud * 0.03 + noise1(K + 3, hours / 3) * 1.1;
  const rh = clamp(88 - ((temp - lo) / Math.max(1, hi - lo)) * 50 + noise1(K + 4, hours / 4) * 6 + cloud * 0.08, 18, 98);
  const sun = SunCalc.getPosition(new Date(t), LAT, LON);
  const alt = SUNCALC_DEG ? (sun.altitude * Math.PI) / 180 : sun.altitude; // radians
  const solar = Math.max(0, Math.sin(alt)) * 1020 * (1 - 0.72 * (cloud / 100) ** 1.4);
  const wind = clamp(1.6 + Math.abs(noise1(K + 5, hours / 2)) * 4.5, 0, 14);
  const windDir = (300 + noise1(K + 6, hours / 6) * 70 + 360) % 360;
  const rain = cloud > 82 && noise1(K + 7, hours) > 0.45 ? +(1 + Math.abs(noise1(K + 8, hours * 3)) * 4).toFixed(1) : 0;
  // winter smog season (Nov–Jan) raises AQI in Punjab
  const season = [1.3, 1.1, 0.8, 0.7, 0.75, 0.7, 0.55, 0.55, 0.65, 0.95, 1.45, 1.5][m];
  const aqi = clamp((95 + noise1(K + 9, hours / 8) * 35 + (h > 6 && h < 10 ? 25 : 0) - wind * 4) * season, 25, 400);
  return {
    temp, rh, wind, windDir, rain, solar, cloud, aqi, pm25: aqi * 0.42, co2: 425 + noise1(K + 10, hours / 5) * 18,
    pressure: 1012 - (m >= 4 && m <= 8 ? 9 : 0) + noise1(K + 11, hours / 12) * 4, sunAlt: (alt * 180) / Math.PI,
  };
}

export class WeatherSim implements SimModule {
  name = "weather" as const;
  now!: WeatherNow;
  private id = "RF.ROOF.ST.WX01";
  constructor(private ctx: SimCtx) {}
  init() {
    this.step();
  }
  step() {
    const w = weatherAt(this.ctx.clock.now());
    this.now = w;
    const { db } = this.ctx;
    const p = (k: string) => this.ctx.p(this.id, k);
    db.set(p("temp"), +w.temp.toFixed(1));
    db.set(p("rh"), Math.round(w.rh));
    db.set(p("wind"), +w.wind.toFixed(1));
    db.set(p("windDir"), Math.round(w.windDir));
    db.set(p("rain"), w.rain);
    db.set(p("solar"), Math.round(w.solar));
    db.set(p("aqi"), Math.round(w.aqi));
    db.set(p("pm25"), Math.round(w.pm25));
    db.set(p("co2"), Math.round(w.co2));
    db.set(p("pressure"), Math.round(w.pressure));
    db.set(p("cloud"), Math.round(w.cloud));
  }
}
