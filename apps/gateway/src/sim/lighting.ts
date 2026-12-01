import type { DeviceDef, FloorId, PointDef, Scalar } from "@bms/shared";
import { DEFAULT_SCHEDULES } from "@bms/shared";
import { clamp, mulberry32, pick } from "../core/rng";
import { latency, type SimCtx, type SimModule, type WriteResult } from "./context";
import type { OccupancySim } from "./occupancy";
import type { WeatherSim } from "./weather";

const SCENE_LEVEL: Record<string, number> = { off: 0, eco: 50, normal: 80, full: 100, night: 30 };
const KEEP_LIT = new Set(["ward", "waiting", "circulation", "stair", "control"]);

interface Fixture { d: DeviceDef; level: number; fail: boolean; override?: number }
interface Group {
  d: DeviceDef;
  i: Record<string, number>;
  room: string;
  type: string;
  floor: FloorId;
  feeder: string;
  watts: number;
  fixtures: Fixture[];
  lastOn: boolean;
  manualUntil?: number;
  nextSource?: string;
}
export interface SwitchRecord { t: number; group: string; tag: string; room: string; on: boolean; level: number; source: "manual" | "schedule" | "auto" | "gang" | "emergency" }

export class LightingSim implements SimModule {
  name = "lighting" as const;
  groups: Group[] = [];
  readonly switching: SwitchRecord[] = [];
  private emergencyFloors = new Set<FloorId>();
  private lastSched = "";
  constructor(private ctx: SimCtx, private wx: WeatherSim, private occ: OccupancySim) {}

  private feederFor(d: DeviceDef): string {
    const r = this.ctx.rooms.get(d.room!)!;
    if (d.floor === "SITE") return "RF.LV.EN.F12";
    if (d.floor === "RF") return "RF.LV.EN.F04";
    const ls = r.c[0] < 100;
    return d.floor === "GF" ? (ls ? "RF.LV.EN.F01" : "RF.LV.EN.F02") : ls ? "RF.LV.EN.F03" : "RF.LV.EN.F04";
  }

  init() {
    const { db } = this.ctx;
    const fixturesByGroup = new Map<string, Fixture[]>();
    for (const f of this.ctx.devices("fixture")) {
      const g = (f.meta as { group: string }).group;
      if (!fixturesByGroup.has(g)) fixturesByGroup.set(g, []);
      fixturesByGroup.get(g)!.push({ d: f, level: 0, fail: false });
    }
    for (const d of this.ctx.devices("lt-group")) {
      const i: Record<string, number> = {};
      for (const p of this.ctx.reg.pointsByDevice.get(d.id)!) i[p.key] = p.idx;
      const r = this.ctx.rooms.get(d.room!)!;
      const g: Group = { d, i, room: d.room!, type: r.room.type, floor: d.floor, feeder: this.feederFor(d), watts: (d.meta as { watts: number }).watts, fixtures: fixturesByGroup.get(d.id) ?? [], lastOn: false };
      this.groups.push(g);
      db.set(i.mode, r.room.type === "circulation" ? "schedule" : "auto");
      db.set(i.scene, r.room.type === "plant" || r.room.type === "store" ? "normal" : pick(["normal", "normal", "eco"]));
      db.set(i.level, 0);
      db.set(i.on, false);
      db.set(i.fails, 0);
    }
    // a handful of failed lamps for realism, the same ones every start (they stay failed across a gateway restart)
    const all = this.groups.flatMap((g) => g.fixtures);
    const rnd = mulberry32(4102);
    for (let k = 0; k < 6; k++) all[Math.floor(rnd() * all.length)].fail = true;
    for (const d of this.ctx.devices("lt-ext")) {
      db.set(this.ctx.p(d.id, "mode"), "astro");
      db.set(this.ctx.p(d.id, "on"), false);
    }
    for (const d of this.ctx.devices("dali-line")) {
      db.set(this.ctx.p(d.id, "status"), "online");
      db.set(this.ctx.p(d.id, "devices"), this.ctx.reg.devices.filter((x) => x.parent === d.id || (x.kind === "fixture" && (x.meta as { group: string }).group && this.ctx.reg.deviceById.get((x.meta as { group: string }).group)?.parent === d.id)).length);
    }
    this.step(0.5, this.ctx.clock.now());
  }

  step(dt: number, now: number) {
    const { db } = this.ctx;
    const h = this.ctx.clock.hourOfDay(now);
    const night = h >= 22 || h < 6;
    const solar = this.wx.now.solar;
    for (const g of this.groups) {
      const ri = this.ctx.rooms.get(g.room)!;
      const occ = this.occ.get(g.room);
      const mode = db.str(g.i.mode);
      const scene = db.str(g.i.scene);
      const live = this.ctx.power.feederLive(g.feeder);
      const daylight = ri.perimeter && g.type !== "toilet" && g.floor !== "SITE" ? solar * (ri.room.doubleHeight ? 1.15 : 0.85) * (g.type === "circulation" ? 0.5 : 1) : 0;
      let level = db.num(g.i.level);
      let source: SwitchRecord["source"] = "auto";
      if (g.manualUntil && now > g.manualUntil && mode === "manual") {
        db.set(g.i.mode, g.type === "circulation" ? "schedule" : "auto");
        g.manualUntil = undefined;
      }
      const recent = occ && now - occ.lastMotion < 10 * 60_000;
      const effMode = db.str(g.i.mode);
      if (this.emergencyFloors.has(g.floor) && (KEEP_LIT.has(g.type) || g.type === "clinical")) {
        level = 100;
        source = "emergency";
      } else if (effMode === "auto" || effMode === "schedule") {
        let target = SCENE_LEVEL[scene] ?? 80;
        if (effMode === "schedule" && night) target = SCENE_LEVEL.night;
        if (occ?.occupied || recent) {
          if (daylight > 250) target = Math.max(25, target - (daylight - 250) / 6);
          level = target;
        } else {
          level = KEEP_LIT.has(g.type) ? Math.min(target, g.type === "circulation" ? 20 : 30) : 0;
        }
        source = effMode === "schedule" ? "schedule" : "auto";
        // occasional wall (gang) switch use in offices / clinical rooms during the day
        if ((g.type === "office" || g.type === "clinical") && occ?.occupied && Math.random() < dt * 0.00003) {
          db.set(g.i.mode, "manual");
          g.manualUntil = now + 30 * 60_000;
          level = level > 0 ? 0 : 80;
          source = "gang";
        }
      } else {
        source = g.nextSource as SwitchRecord["source"] ?? "manual";
      }
      if (!live) level = 0;
      level = Math.round(clamp(level, 0, 100));
      db.set(g.i.level, level);
      const on = level > 0;
      db.set(g.i.on, on);
      if (on !== g.lastOn) {
        this.switching.push({ t: now, group: g.d.id, tag: g.d.tag, room: this.ctx.roomName(g.room), on, level, source: g.nextSource as SwitchRecord["source"] ?? source });
        if (this.switching.length > 4000) this.switching.splice(0, 1000);
        g.lastOn = on;
      }
      g.nextSource = undefined;
      let kw = 0, fails = 0;
      for (const f of g.fixtures) {
        f.level = f.fail ? 0 : f.override ?? level;
        if (f.fail) fails++;
        kw += (g.watts * f.level) / 100 / 1000 + 0.0005;
        db.set(this.ctx.p(f.d.id, "level"), f.level);
        db.set(this.ctx.p(f.d.id, "fail"), f.fail);
      }
      db.set(g.i.kw, +kw.toFixed(3));
      db.set(g.i.fails, fails);
      db.set(g.i.occupied, Boolean(occ?.occupied));
      db.set(g.i.lux, Math.round(daylight * 0.9 + level * 4.6));
    }
    for (const d of this.ctx.devices("occ")) {
      const o = this.occ.get(d.room);
      db.set(this.ctx.p(d.id, "occupied"), Boolean(o?.occupied));
      db.set(this.ctx.p(d.id, "motion"), Boolean(o?.motion));
    }
    for (const d of this.ctx.devices("lux")) {
      const g = this.groups.find((x) => x.room === d.room);
      db.set(this.ctx.p(d.id, "lux"), g ? db.num(g.i.lux) : 0);
    }
    const dark = this.wx.now.sunAlt < -1 || (this.wx.now.sunAlt < 4 && this.wx.now.cloud > 80);
    for (const d of this.ctx.devices("lt-ext")) {
      const mode = db.str(this.ctx.p(d.id, "mode"));
      let on = db.bool(this.ctx.p(d.id, "on"));
      if (mode === "astro") on = dark;
      if (mode === "schedule") on = h >= 18 || h < 6;
      if (!this.ctx.power.feederLive("RF.LV.EN.F01")) on = false;
      db.set(this.ctx.p(d.id, "on"), on);
      db.set(this.ctx.p(d.id, "kw"), on ? Number((d.meta as { kw: number }).kw) : 0);
    }
    this.schedules(now);
  }

  private schedules(now: number) {
    const hm = this.ctx.hhmm(now);
    if (hm === this.lastSched) return;
    this.lastSched = hm;
    for (const s of DEFAULT_SCHEDULES) if (s.system === "lighting" && s.enabled && (s.time === hm || s.end === hm) && s.action.startsWith("scene"))
      this.ctx.log("lighting", `Schedule "${s.title}" ${s.time === hm ? "started" : "ended"}`, "scheduler");
  }

  roomKw(room: string): number {
    const g = this.groups.find((x) => x.room === room);
    return g ? this.ctx.db.num(g.i.kw) : 0;
  }
  /** kW by sub-board / feeder */
  feederKw(feeder: string, filter?: (g: Group) => boolean): number {
    let kw = 0;
    for (const g of this.groups) if (g.feeder === feeder && (!filter || filter(g))) kw += this.ctx.db.num(g.i.kw);
    return kw;
  }
  extKw(): number {
    return this.ctx.devices("lt-ext").reduce((a, d) => a + this.ctx.db.num(this.ctx.p(d.id, "kw")), 0);
  }

  async write(p: PointDef, v: Scalar, user: string): Promise<WriteResult> {
    const { db } = this.ctx;
    const d = this.ctx.device(p.device);
    await latency();
    if (d.kind === "lt-group") {
      const g = this.groups.find((x) => x.d.id === d.id)!;
      if (p.key === "on" || p.key === "level") {
        const level = p.key === "on" ? (v ? Math.max(db.num(g.i.level), SCENE_LEVEL[db.str(g.i.scene)] ?? 80) : 0) : clamp(Number(v), 0, 100);
        db.set(g.i.mode, "manual");
        db.set(g.i.level, level);
        g.manualUntil = this.ctx.clock.now() + 4 * 3600_000;
        g.nextSource = "manual";
        for (const f of g.fixtures) f.override = undefined;
      } else if (p.key === "scene") {
        db.set(g.i.scene, String(v));
        if (db.str(g.i.mode) === "manual") db.set(g.i.level, SCENE_LEVEL[String(v)] ?? 80);
      } else if (p.key === "mode") {
        db.set(g.i.mode, String(v));
        g.manualUntil = undefined;
      }
      this.ctx.log("lighting", `${d.tag} ${p.name} → ${String(v)}`, user, "command");
      return { ok: true };
    }
    if (d.kind === "fixture") {
      const g = this.groups.find((x) => x.d.id === d.parent);
      const f = g?.fixtures.find((x) => x.d.id === d.id);
      if (!f || !g) return { ok: false, reason: "Unknown luminaire" };
      if (f.fail) return { ok: false, reason: "Lamp failure — driver not responding" };
      f.override = clamp(Number(v), 0, 100);
      db.set(g.i.mode, "manual");
      g.manualUntil = this.ctx.clock.now() + 4 * 3600_000;
      this.ctx.log("lighting", `${d.tag} level → ${String(v)} %`, user, "command");
      return { ok: true };
    }
    if (d.kind === "lt-ext") {
      if (p.key === "on") db.set(this.ctx.p(d.id, "mode"), "manual");
      db.set(p.idx, v);
      this.ctx.log("lighting", `${d.tag} ${p.name} → ${String(v)}`, user, "command");
      return { ok: true };
    }
    return { ok: false, reason: "Point not controllable" };
  }

  async action(_d: DeviceDef | undefined, action: string, args: Record<string, unknown>, user: string): Promise<WriteResult> {
    const { db } = this.ctx;
    if (action === "scene") {
      const scene = String(args.scene);
      const scope = String(args.scope ?? "all");
      const target = String(args.target ?? "");
      await latency();
      let n = 0;
      for (const g of this.groups) {
        if (scope === "floor" && g.floor !== target) continue;
        if (scope === "zone" && g.d.zone !== target) continue;
        if (scope === "room" && g.room !== target) continue;
        db.set(g.i.scene, scene);
        if (scene === "off") { db.set(g.i.mode, "manual"); db.set(g.i.level, 0); g.manualUntil = this.ctx.clock.now() + 2 * 3600_000; }
        else if (db.str(g.i.mode) === "manual") { db.set(g.i.mode, g.type === "circulation" ? "schedule" : "auto"); }
        n++;
      }
      this.ctx.log("lighting", `Scene "${scene}" recalled for ${n} groups (${scope}${target ? " " + target : ""})`, user, "command");
      return { ok: true };
    }
    if (action === "emergency") {
      // escape lighting to 100 % on a floor (on) or released (off: one floor, or all of them)
      const floor = typeof args.floor === "string" ? (args.floor as FloorId) : undefined;
      if (args.on && !floor) return { ok: false, reason: "Escape lighting needs a floor" };
      await latency();
      if (args.on) this.emergency(floor!, true);
      else if (floor) this.emergency(floor, false);
      else this.clearEmergency();
      if (user !== "automation") this.ctx.log("lighting", `Escape lighting ${args.on ? "100 % on" : "released on"} ${floor ?? "every floor"}`, user, "command");
      return { ok: true };
    }
    if (action === "auto") {
      for (const g of this.groups) if (!args.floor || g.floor === args.floor) { db.set(g.i.mode, g.type === "circulation" ? "schedule" : "auto"); g.manualUntil = undefined; }
      this.ctx.log("lighting", `All groups returned to automatic control`, user, "command");
      return { ok: true };
    }
    return { ok: false, reason: "Unknown action" };
  }

  emergency(floor: FloorId, on: boolean) {
    if (on) this.emergencyFloors.add(floor);
    else this.emergencyFloors.delete(floor);
  }
  clearEmergency() {
    this.emergencyFloors.clear();
  }
}
