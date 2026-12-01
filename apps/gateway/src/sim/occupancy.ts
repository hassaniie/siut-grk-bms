import type { RoomType } from "@bms/shared";
import { clamp, hashStr, noise1 } from "../core/rng";
import type { SimCtx, SimModule } from "./context";

/** Expected occupancy fraction for a room type at local hour h / weekday wd (0 = Sun). */
export function expectedOccupancy(type: RoomType, roomId: string, h: number, wd: number): number {
  const workday = wd >= 1 && wd <= 6; // Mon–Sat
  const opd = workday && h >= 8 && h < 16;
  const dialysisSession = workday && ((h >= 7 && h < 11.5) || (h >= 12 && h < 16.5) || (h >= 17 && h < 21.5));
  const day = h >= 7 && h < 21;
  switch (type) {
    case "clinical": return opd ? 0.85 : workday && h >= 16 && h < 20 ? 0.3 : roomId === "GF-TRI" ? 0.45 : 0.04;
    case "imaging": return workday && h >= 8 && h < 20 ? 0.6 : 0.15;
    case "lab": return h >= 7 && h < 21 ? 0.8 : 0.3;
    case "office": return wd >= 1 && wd <= 5 && h >= 9 && h < 17 ? 0.8 : wd === 6 && h >= 9 && h < 13 ? 0.45 : 0.03;
    case "ward":
      if (roomId.startsWith("FF-BAY")) return dialysisSession ? 0.92 : workday && day ? 0.3 : 0.05;
      if (roomId.startsWith("FF-ISO")) return 0.55;
      return 0.72; // emergency & resuscitation are staffed 24/7
    case "waiting": return roomId === "GF-EHL" ? (day ? 0.7 : 0.4) : opd ? 0.9 : day ? 0.35 : 0.06;
    case "circulation": return day ? (opd ? 0.85 : 0.55) : 0.2;
    case "toilet": return day ? 0.4 : 0.06;
    case "utility":
    case "store": return day ? 0.25 : 0.04;
    case "control": return roomId === "RF-CC" ? 1 : 0.15;
    case "it":
    case "electrical":
    case "plant": return workday && h >= 10 && h < 11 ? 0.25 : 0.02;
    case "stair": return day ? 0.25 : 0.03;
    case "terrace": return day && h < 18 ? 0.12 : 0.01;
    default: return 0;
  }
}
const DENSITY: Partial<Record<RoomType, number>> = { waiting: 18, ward: 55, office: 110, clinical: 80, lab: 90, imaging: 120, circulation: 220, toilet: 60, control: 60 };

export interface RoomOcc {
  occupied: boolean;
  people: number;
  motion: boolean;
  lastMotion: number;
}

/** Stochastic occupancy with dwell times, driven by room-type schedules. */
export class OccupancySim implements SimModule {
  name = "occupancy" as const;
  readonly state = new Map<string, RoomOcc>();
  constructor(private ctx: SimCtx) {}
  init() {
    const t = this.ctx.clock.now();
    for (const r of this.ctx.rooms.values()) {
      const f = expectedOccupancy(r.room.type, r.id, this.ctx.clock.hourOfDay(t), this.ctx.clock.weekday(t));
      const occ = Math.random() < f;
      this.state.set(r.id, { occupied: occ, people: occ ? this.people(r.id, f) : 0, motion: occ, lastMotion: occ ? t : t - 3600_000 });
    }
  }
  private people(roomId: string, f: number) {
    const r = this.ctx.rooms.get(roomId)!;
    const cap = Math.max(1, Math.round(r.area / (DENSITY[r.room.type] ?? 150)));
    return Math.max(1, Math.round(cap * f * (0.6 + Math.random() * 0.6)));
  }
  step(dt: number, now: number) {
    const h = this.ctx.clock.hourOfDay(now), wd = this.ctx.clock.weekday(now);
    const minutes = dt / 60;
    for (const r of this.ctx.rooms.values()) {
      const s = this.state.get(r.id)!;
      const f = clamp(expectedOccupancy(r.room.type, r.id, h, wd) + noise1(hashStr(r.id), now / 1800_000) * 0.08, 0, 1);
      if (s.occupied) {
        if (Math.random() < (1 - f) * 0.18 * minutes) s.occupied = false;
      } else if (Math.random() < f * 0.4 * minutes) s.occupied = true;
      if (s.occupied) {
        if (Math.random() < 0.05 * minutes || s.people === 0) s.people = this.people(r.id, f);
        s.motion = Math.random() < 0.75;
        if (s.motion) s.lastMotion = now;
      } else {
        s.people = 0;
        s.motion = false;
      }
    }
  }
  get(roomId?: string): RoomOcc | undefined {
    return roomId ? this.state.get(roomId) : undefined;
  }
  /** building activity 0..1 (for lifts, water, sockets) */
  activity(): number {
    let n = 0, o = 0;
    for (const s of this.state.values()) {
      n++;
      if (s.occupied) o++;
    }
    return n ? o / n : 0;
  }
}
