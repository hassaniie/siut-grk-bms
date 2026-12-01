import type { DeviceDef, PointDef, Scalar } from "@bms/shared";
import { clinicalBand, DEFAULT_SCHEDULES } from "@bms/shared";
import { clamp, hashStr, mulberry32, noise1, pick } from "../core/rng";
import { latency, type SimCtx, type SimModule, type WriteResult } from "./context";
import type { OccupancySim } from "./occupancy";
import type { WeatherSim } from "./weather";

// The HVAC plant on the tender drawings: five DX air handling units, each with an air-cooled condensing unit on the
// roof (AHU-03 has a duty and a standby unit and an electric heater), wall-mounted split ACs in the technical rooms,
// exhaust fans, and two CAV boxes with reheat for the isolation rooms. Every conditioned room keeps its own air
// temperature and water vapour; an AHU's supply air reaches its rooms in proportion to their floor area.

/** a room's air and what heats or cools it */
interface RoomTh {
  id: string;
  T: number;
  /** water vapour pressure, hPa */
  e: number;
  /** heat capacity, kWh/K */
  C: number;
  /** envelope conductance, kW/K */
  UA: number;
  /** equipment heat when occupied, kW */
  equip: number;
  area: number;
  ahu?: Ahu;
  split?: Split;
  cav?: Cav;
  /** heat the HVAC put in last step, kW (negative = cooling) */
  q: number;
}
interface Cu { d: DeviceDef; i: Record<string, number>; standby: boolean; fault?: string; kw: number }
interface Ahu {
  d: DeviceDef;
  i: Record<string, number>;
  cfm: number;
  fanKw: number;
  coolKw: number;
  heaterKw: number;
  feeder: string;
  rooms: RoomTh[];
  /** floor area of the rooms it serves, ft² */
  area: number;
  cus: Cu[];
  /** supply fan speed, % */
  fan: number;
  sat: number;
  /** the controller's supply air target (reset from the return air) */
  satSp: number;
  /** supply airflow now, m³/s */
  airflow: number;
  /** water vapour of the supply air, hPa */
  eSupply: number;
  coolKw_: number;
  heatKw_: number;
  /** electrical load on the AHU itself (fan, heater, controls), kW */
  kw: number;
  fault?: string;
  /** a broken belt or stuck damper: the fan runs but the airflow switch stays open */
  flowFault?: boolean;
  noCoolSince?: number;
  devSince?: number;
}
interface Split {
  d: DeviceDef;
  i: Record<string, number>;
  cap: number;
  room: RoomTh;
  feeder: string;
  offset: number;
  q: number;
  kw: number;
  running: boolean;
  thermoOff: boolean;
  effMode: "cool" | "heat" | "fan";
  fault?: string;
  offline?: boolean;
  starts: number[];
  runSince?: number;
  devSince?: number;
  lastRt: number[];
}
interface Ef { d: DeviceDef; i: Record<string, number>; cfm: number; feeder: string; interlock?: string; isolation: boolean; trip: boolean; noFlow: boolean; running: boolean }
interface Cav { d: DeviceDef; i: Record<string, number>; ahu: string; room?: RoomTh; flow: number; reheat: number; stuck: boolean }
/** a clinical room's own temperature and humidity sensor (F10) */
interface RoomSensor { d: DeviceDef; i: Record<string, number> }
/** an airborne-isolation room's pressure monitor (F10) */
interface IsoRoom { d: DeviceDef; i: Record<string, number>; pa: number; doorUntil: number; nextDoor: number; rnd: () => number }

/** saturation vapour pressure over water, hPa (Magnus) */
const es = (T: number) => 6.112 * Math.exp((17.62 * T) / (243.12 + T));
/** volumetric heat capacity of air, kJ/(m³·K) */
const RHO_CP = 1.2;
const CFM_TO_M3S = 0.000472;
const EQUIP_KW: Record<string, number> = { imaging: 2.2, it: 3, control: 1.5, lab: 2.2, ward: 1.8, electrical: 1.4, office: 0.3, clinical: 0.45, waiting: 0.4, store: 0.1, utility: 0.4, circulation: 0.1 };
const FAN_F: Record<string, number> = { auto: 1, high: 1, med: 0.82, low: 0.62 };
/** exhaust fans hang on the AC panel of their floor */
const FLOOR_FEEDER: Record<string, string> = { GF: "RF.LV.EN.F07", FF: "RF.LV.EN.F08", RF: "RF.LV.EN.F09" };
/** split ACs hang on the floor's sub-main boards: the left board west of the centre line, the right board east of it */
const splitFeeder = (d: DeviceDef) => {
  const east = (d.pos?.[0] ?? 0) > 100;
  if (d.floor === "GF") return east ? "RF.LV.EN.F02" : "RF.LV.EN.F01";
  if (d.floor === "FF") return east ? "RF.LV.EN.F04" : "RF.LV.EN.F03";
  return "RF.LV.EN.F04";
};

export class HvacSim implements SimModule {
  name = "hvac" as const;
  rooms = new Map<string, RoomTh>();
  ahus: Ahu[] = [];
  splits: Split[] = [];
  fans: Ef[] = [];
  cavs: Cav[] = [];
  sensors: RoomSensor[] = [];
  isoRooms: IsoRoom[] = [];
  private cus = new Map<string, Cu>();
  /** faults a scenario injected (cleared by its end or by a reset), as opposed to the plant's standing ones */
  private injected = new Set<string>();
  private lastSchedMinute = "";
  private fireZones = new Set<string>();
  lightKw: (room: string) => number = () => 0;

  constructor(private ctx: SimCtx, private wx: WeatherSim, private occ: OccupancySim) {}

  private pi(d: DeviceDef) {
    const o: Record<string, number> = {};
    for (const p of this.ctx.reg.pointsByDevice.get(d.id)!) o[p.key] = p.idx;
    return o;
  }
  private room(id: string): RoomTh {
    let r = this.rooms.get(id);
    if (!r) {
      const ri = this.ctx.rooms.get(id)!;
      r = { id, T: 24, e: 13, C: ri.area * 0.0011, UA: ri.area * 0.00028 * (ri.perimeter ? 1.4 : 1), equip: (EQUIP_KW[ri.room.type] ?? 0.2) * Math.max(0.5, ri.area / 300), area: ri.area, q: 0 };
      this.rooms.set(id, r);
    }
    return r;
  }
  /** the set point an AHU starts at: from the clinical bands of the rooms it serves */
  private defaultSp(a: Ahu) {
    const bands = a.rooms.map((r) => clinicalBand(r.id)).filter(Boolean);
    return bands.includes("imaging") ? 21 : bands.length ? 23 : 24;
  }

  init() {
    const { db, clock } = this.ctx;
    const t = clock.now();
    const eOut = (this.wx.now.rh / 100) * es(this.wx.now.temp);
    for (const d of this.ctx.devices("cu")) {
      this.cus.set(d.id, { d, i: this.pi(d), standby: Boolean((d.meta as { standby?: boolean }).standby), kw: 0 });
      db.set(this.ctx.p(d.id, "hours"), Math.round(5000 + Math.random() * 9000));
    }
    for (const d of this.ctx.devices("ahu")) {
      const m = d.meta as { cfm: number; fanKw: number; coolKw: number; heaterKw?: number; feeder: string; cus: string[]; rooms: string[] };
      const rooms = m.rooms.filter((r) => this.ctx.rooms.has(r)).map((r) => this.room(r));
      const a: Ahu = {
        d, i: this.pi(d), cfm: m.cfm, fanKw: m.fanKw, coolKw: m.coolKw, heaterKw: m.heaterKw ?? 0, feeder: m.feeder, rooms, area: rooms.reduce((s, r) => s + r.area, 0),
        cus: m.cus.map((id) => this.cus.get(id)).filter((c): c is Cu => Boolean(c)), fan: 72, sat: 14, satSp: 14, airflow: 0, eSupply: 11, coolKw_: 0, heatKw_: 0, kw: 0,
      };
      for (const r of rooms) r.ahu = a;
      this.ahus.push(a);
      const sp = this.defaultSp(a);
      a.satSp = clamp(sp - 9, 12, 16);
      a.sat = a.satSp;
      db.set(a.i.on, true);
      db.set(a.i.sp, sp);
      // filters part-way through their life; AHU-02's bag filter close to its change point
      db.set(a.i.g4, Math.round(70 + Math.random() * 45));
      db.set(a.i.f9, d.tag === "AHU-02" ? 243 : Math.round(140 + Math.random() * 60));
      db.set(a.i.smoke, "normal");
      db.set(a.i.fire, false);
      db.set(a.i.kwh, Math.round(m.fanKw * (2000 + Math.random() * 6000)));
      db.set(a.i.hours, Math.round(6000 + Math.random() * 12000));
      for (const r of rooms) {
        r.T = clamp(sp + (Math.random() - 0.5) * 1.4, 18, 28);
        r.e = clamp(eOut, 10.5, 14);
      }
    }
    for (const d of this.ctx.devices("split")) {
      const m = d.meta as { capacity: number };
      const room = this.room(d.room!);
      const u: Split = { d, i: this.pi(d), cap: m.capacity, room, feeder: splitFeeder(d), offset: noise1(hashStr(d.id), 1) * 0.3, q: 0, kw: 0, running: false, thermoOff: false, effMode: "cool", starts: [], lastRt: [] };
      room.split = u;
      room.T = clamp(23 + (Math.random() - 0.5) * 1.6, 19, 27);
      this.splits.push(u);
      // technical rooms are cooled around the clock
      db.set(u.i.on, true);
      db.set(u.i.mode, "cool");
      db.set(u.i.fan, pick(["auto", "auto", "med", "high"]));
      db.set(u.i.sp, pick([22, 22, 23, 24]));
      db.set(u.i.err, "");
      db.set(u.i.kwh, Math.round(m.capacity * (900 + Math.random() * 2400)));
      db.set(u.i.hours, Math.round(4000 + Math.random() * 9000));
      db.set(u.i.kw, 0);
      u.runSince = t - Math.random() * 6 * 3600_000;
    }
    for (const d of this.ctx.devices("ef")) {
      const m = d.meta as { cfm: number; interlock?: string; isolation?: boolean };
      this.fans.push({ d, i: this.pi(d), cfm: m.cfm, feeder: FLOOR_FEEDER[d.floor] ?? "RF.LV.EN.F09", interlock: m.interlock, isolation: Boolean(m.isolation), trip: false, noFlow: false, running: false });
      db.set(this.ctx.p(d.id, "on"), true);
      db.set(this.ctx.p(d.id, "hours"), Math.round(3000 + Math.random() * 15000));
    }
    // a standing fault the plant starts with, the same every start: EF-03 tripped on overload
    const ef3 = this.fans.find((f) => f.d.tag === "EF-03");
    if (ef3) ef3.trip = true;
    for (const d of this.ctx.devices("cav")) {
      const c: Cav = { d, i: this.pi(d), ahu: (d.meta as { ahu: string }).ahu, room: this.rooms.get(d.room ?? ""), flow: 100, reheat: 0, stuck: false };
      if (c.room) c.room.cav = c;
      this.cavs.push(c);
      db.set(c.i.sp, 23);
    }
    for (const d of this.ctx.devices("env")) this.sensors.push({ d, i: this.pi(d) });
    for (const d of this.ctx.devices("dp")) {
      const rnd = mulberry32(4103 + (hashStr(d.id) % 997));
      this.isoRooms.push({ d, i: this.pi(d), pa: -8, doorUntil: 0, nextDoor: t + rnd() * 10 * 60_000, rnd });
    }
    this.step(0.5, t, true);
  }

  step(dt: number, now: number, first = false) {
    const { db } = this.ctx;
    const dtH = dt / 3600;
    const tout = this.wx.now.temp;
    const solar = this.wx.now.solar;
    const eOut = (this.wx.now.rh / 100) * es(tout);
    // the fire interlock: every AHU and exhaust fan stops while a fire alarm is active (emergency shutdown on the AC panels)
    const fire = this.fireZones.size > 0;
    for (const a of this.ahus) this.stepAhu(a, dt, now, tout, eOut, solar, fire);
    for (const u of this.splits) this.stepSplit(u, now, dtH);
    for (const c of this.cavs) this.stepCav(c, dt, now);
    for (const r of this.rooms.values()) {
      const ri = this.ctx.rooms.get(r.id)!;
      const occ = this.occ.get(r.id);
      const people = occ?.people ?? 0;
      const sol = ri.perimeter ? (solar / 1000) * ri.area * 0.0009 : 0;
      const qEnv = r.UA * (tout - r.T);
      const qInt = people * 0.1 + r.equip * (occ?.occupied ? 1 : 0.55) + this.lightKw(r.id) * 0.85 + sol;
      const a = r.ahu;
      let qHvac = 0;
      if (a && a.airflow > 0) qHvac += RHO_CP * a.airflow * (r.area / a.area) * (r.cav ? r.cav.flow / 100 : 1) * (a.sat - r.T);
      if (r.split) qHvac += r.split.q;
      if (r.cav) qHvac += (r.cav.reheat / 100) * 1.5;
      r.q = qHvac;
      r.T = clamp(r.T + (dtH * (qEnv + qInt + qHvac)) / r.C, 6, 45);
      // water vapour: the coil-dried supply air while the AHU runs, outdoor air leaking in otherwise; people add some
      const supplied = Boolean(a && a.airflow > 0);
      let eTarget = supplied ? a!.eSupply : eOut;
      if (r.split && r.split.q < -0.05) eTarget = Math.min(eTarget, 16);
      eTarget += people * 0.05;
      r.e = first ? eTarget : r.e + (eTarget - r.e) * (1 - Math.exp(-dtH / (supplied ? 0.33 : 1)));
    }
    // split ACs read their room at the return grille
    for (const u of this.splits) {
      const rt = u.room.T + u.offset + noise1(hashStr(u.d.id), now / 120_000) * 0.15;
      db.set(u.i.rt, +rt.toFixed(1), u.offline ? "stale" : "good");
      u.lastRt.push(rt);
      if (u.lastRt.length > 1200) u.lastRt.shift();
      if (u.running && Math.abs(rt - db.num(u.i.sp, 24)) > 3) u.devSince ??= now;
      else u.devSince = undefined;
    }
    for (const f of this.fans) {
      const live = this.ctx.power.feederLive(f.feeder);
      const interlockOk = !f.interlock || this.ahuRunning(f.interlock);
      const st = f.trip ? "trip" : live && db.bool(f.i.on) && !fire && interlockOk ? "run" : "off";
      f.running = st === "run";
      db.set(f.i.status, st);
      db.set(f.i.flow, st !== "run" ? "off" : f.noFlow ? "no-flow" : "proven");
      if (f.running) db.set(f.i.hours, db.num(f.i.hours) + dtH);
    }
    this.clinical(dt, now);
    this.schedules(now);
  }

  private stepAhu(a: Ahu, dt: number, now: number, tout: number, eOut: number, solar: number, fire: boolean) {
    const { db } = this.ctx;
    const dtH = dt / 3600;
    const on = db.bool(a.i.on);
    const sp = db.num(a.i.sp, 24);
    const live = this.ctx.power.feederLive(a.feeder);
    const status = fire ? "fire-stop" : !live ? "stopped" : a.fault ? "fault" : on ? "run" : "stopped";
    const running = status === "run";
    // return air: the served rooms, area-weighted, picking up a little heat in the ceiling void
    const rat = a.area ? a.rooms.reduce((s, r) => s + r.T * r.area, 0) / a.area + 0.3 : 24;
    const eRet = a.area ? a.rooms.reduce((s, r) => s + r.e * r.area, 0) / a.area : eOut;
    // the supply fan on its drive: about 72 %, trimmed a little by the return air error; ramps in a few seconds
    const fanTarget = running ? 72 + clamp((rat - sp) * 3, -4, 8) + noise1(hashStr(a.d.id), now / 300_000) * 2 : 0;
    a.fan += (fanTarget - a.fan) * (1 - Math.exp(-dt / 4));
    if (a.fan < 0.5) a.fan = 0;
    // loaded filters choke the airflow a little
    const g4 = db.num(a.i.g4), f9 = db.num(a.i.f9);
    const choke = 1 - clamp((g4 - 120) / 600, 0, 0.08) - clamp((f9 - 200) / 800, 0, 0.1);
    const spinning = running && a.fan > 15;
    const proven = spinning && !a.flowFault;
    a.airflow = proven ? a.cfm * CFM_TO_M3S * (a.fan / 75) * choke : 0;
    const damper = running ? 30 : 0;
    const mat = (damper / 100) * tout + (1 - damper / 100) * rat;
    // supply air reset: the controller trims its supply air target to hold the return air at the set point
    if (running) a.satSp = clamp(a.satSp + (dt / 60) * 0.6 * (sp - rat), 11.5, 21);
    else a.satSp = clamp(sp - 9, 12, 16);
    // DX cooling from the duty condensing unit; AHU-03 changes over to its standby unit when the duty unit fails
    const duty = a.cus.find((c) => !c.fault && !c.standby) ?? a.cus.find((c) => !c.fault);
    const derate = 1 - clamp((tout - 35) * 0.012, 0, 0.25); // air-cooled condensers lose capacity on hot days
    const maxDT = a.airflow > 0.05 && duty && live ? (a.coolKw * derate) / (RHO_CP * a.airflow) : 0;
    const wantDT = mat + 0.6 - a.satSp;
    const dT = clamp(wantDT, 0, maxDT);
    a.coolKw_ = RHO_CP * a.airflow * dT;
    // AHU-03's heater: once the supply air reset is at the top and the rooms are still below set point
    let heat = 0;
    if (a.heaterKw && a.airflow > 0) {
      const need = sp - 0.3 - rat;
      heat = a.satSp >= 20.5 && need > 0 ? clamp(need * 80, 0, 100) : 0;
    }
    a.heatKw_ = (heat / 100) * a.heaterKw;
    const heatDT = a.airflow > 0 ? a.heatKw_ / (RHO_CP * a.airflow) : 0;
    // the supply air sensor: coil and heater while air moves; still air in the duct drifts to the plant room's temperature
    const satTarget = a.airflow > 0 ? mat + 0.6 - dT + heatDT : rat - 0.5 + (tout - rat) * 0.08;
    a.sat += (satTarget - a.sat) * (1 - Math.exp(-dt / (a.airflow > 0 ? 25 : 300)));
    // the coil condenses water out of the air above its dew point (the supply air leaves it nearly saturated)
    const eMix = (damper / 100) * eOut + (1 - damper / 100) * eRet;
    a.eSupply = dT > 0.3 ? Math.min(eMix, es(a.sat - 1)) : eMix;
    // "no cooling": the controller asks the coil for cooling and gets less than a third of it for 90 s (its condensing
    // unit has tripped, or there is no power to it)
    const starved = a.airflow > 0 && wantDT > 1.5 && dT < 0.3 * wantDT;
    if (starved) a.noCoolSince ??= now;
    else a.noCoolSince = undefined;
    const cool = !running ? "off" : starved && now - (a.noCoolSince ?? now) > 90_000 ? "no-cooling" : dT > 0.3 ? "cooling" : "idle";
    if (running && Math.abs(rat - sp) > 2) a.devSince ??= now;
    else a.devSince = undefined;
    // electrical load: fan (cube law), heater and controls on the AHU; the compressor on its condensing unit
    const fanKw = running ? a.fanKw * (a.fan / 100) ** 3 * 1.15 + 0.15 : 0;
    a.kw = fanKw + a.heatKw_;
    const cuKw = a.coolKw_ > 0.2 ? a.coolKw_ / (3.1 * derate) + 0.9 : 0;
    db.set(a.i.status, status);
    db.set(a.i.fan, Math.round(a.fan));
    db.set(a.i.pr, proven ? Math.round(a.fan * 4 * choke + noise1(hashStr(a.d.id) + 3, now / 30_000) * 6) : 0);
    db.set(a.i.flow, !spinning ? "off" : proven ? "proven" : "no-flow");
    db.set(a.i.damper, damper);
    db.set(a.i.sat, +a.sat.toFixed(1));
    db.set(a.i.sah, Math.round(clamp((100 * a.eSupply) / es(a.sat), 5, 100)));
    db.set(a.i.rat, +rat.toFixed(1));
    db.set(a.i.rah, Math.round(clamp((100 * eRet) / es(rat), 5, 100)));
    db.set(a.i.coil, maxDT > 0 ? Math.round(clamp(dT / maxDT, 0, 1) * 100) : 0);
    db.set(a.i.cool, cool);
    if (a.i.heater !== undefined) db.set(a.i.heater, Math.round(heat));
    if (a.i.duty !== undefined) db.set(a.i.duty, duty?.d.tag ?? "none");
    db.set(a.i.fire, fire);
    db.set(a.i.kw, +a.kw.toFixed(1));
    if (running) {
      db.set(a.i.kwh, db.num(a.i.kwh) + a.kw * dtH);
      db.set(a.i.hours, db.num(a.i.hours) + dtH);
      db.set(a.i.g4, +(g4 + dtH * 0.25).toFixed(2));
      db.set(a.i.f9, +(f9 + dtH * 0.35).toFixed(2));
    }
    for (const c of a.cus) {
      const isDuty = c === duty;
      const st = c.fault ? "fault" : !live ? "off" : isDuty && running ? (a.coolKw_ > 0.2 ? "run" : "standby") : c.standby && !isDuty ? "standby" : "off";
      c.kw = st === "run" ? cuKw : st === "standby" ? 0.1 : 0;
      db.set(c.i.status, st);
      db.set(c.i.cap, st === "run" && maxDT > 0 ? Math.round(clamp(dT / maxDT, 0, 1) * 100) : 0);
      db.set(c.i.kw, +c.kw.toFixed(1));
      db.set(c.i.ambient, +(tout + 1.5 + (solar / 1000) * 2.5).toFixed(1));
      if (st === "run") db.set(c.i.hours, db.num(c.i.hours) + dtH);
    }
  }

  private stepSplit(u: Split, now: number, dtH: number) {
    const { db } = this.ctx;
    const room = u.room;
    const on = db.bool(u.i.on);
    const sp = db.num(u.i.sp, 24);
    const mode = db.str(u.i.mode);
    const fan = db.str(u.i.fan);
    let status: string;
    let q = 0;
    if (u.offline || !this.ctx.power.feederLive(u.feeder)) status = "offline";
    else if (u.fault) status = "fault";
    else if (!on) status = "off";
    else {
      if (mode === "cool" || mode === "dry") u.effMode = "cool";
      else if (mode === "heat") u.effMode = "heat";
      else if (mode === "fan") u.effMode = "fan";
      else if (room.T > sp + 0.6) u.effMode = "cool";
      else if (room.T < sp - 0.6) u.effMode = "heat";
      const err = room.T - sp;
      if (u.effMode === "cool") u.thermoOff = u.thermoOff ? err < 0.5 : err < -0.4;
      else if (u.effMode === "heat") u.thermoOff = u.thermoOff ? err > -0.5 : err > 0.4;
      else u.thermoOff = true;
      if (!u.thermoOff) {
        const mod = clamp(Math.abs(err) / 1.2, 0.12, 1);
        q = u.cap * mod * (FAN_F[fan] ?? 1) * (u.effMode === "cool" ? -1 : 1) * (mode === "dry" ? 0.35 : 1);
      }
      status = u.thermoOff ? "standby" : "run";
    }
    const wasRunning = u.running;
    u.running = status === "run" || status === "standby";
    if (status === "run" && !wasRunning) u.starts.push(now);
    if (u.running && !u.runSince) u.runSince = now;
    if (!u.running) u.runSince = undefined;
    u.starts = u.starts.filter((s) => now - s < 3600_000);
    u.q = q;
    const cop = u.effMode === "heat" ? 3.3 : 3.4;
    u.kw = (u.running ? 0.03 + 0.04 * (FAN_F[fan] ?? 1) : status === "off" ? 0.003 : 0) + Math.abs(q) / cop;
    db.set(u.i.status, status, status === "offline" ? "bad" : "good");
    db.set(u.i.err, u.fault ?? (status === "offline" ? "E0 · no response" : ""));
    db.set(u.i.kw, +u.kw.toFixed(3));
    if (status !== "offline") {
      db.set(u.i.kwh, db.num(u.i.kwh) + u.kw * dtH);
      if (status === "run") db.set(u.i.hours, db.num(u.i.hours) + dtH);
    }
  }

  private stepCav(c: Cav, dt: number, now: number) {
    const { db } = this.ctx;
    const a = this.ahus.find((x) => x.d.id === c.ahu);
    const supply = Boolean(a && a.airflow > 0);
    const target = !supply ? 0 : c.stuck ? 30 : 100 + noise1(hashStr(c.d.id), now / 60_000) * 3;
    c.flow += (target - c.flow) * (1 - Math.exp(-dt / 8));
    const sp = db.num(c.i.sp, 23);
    const T = c.room?.T ?? 23;
    // the reheat coil holds the room at its own set point
    c.reheat = supply ? clamp(c.reheat + (dt / 60) * 25 * (sp - T), 0, 100) : 0;
    db.set(c.i.flow, Math.round(c.flow));
    db.set(c.i.damper, supply ? (c.stuck ? 18 : 62) : 0);
    db.set(c.i.reheat, Math.round(c.reheat));
    db.set(c.i.rt, +(T + noise1(hashStr(c.d.id) + 1, now / 90_000) * 0.1).toFixed(1));
    db.set(c.i.status, !supply ? "off" : c.flow < 50 ? "low-flow" : "ok");
  }

  /**
   * Clinical room conditions (F10).
   * - Temperature: the room's air at 1.5 m, a little below the return air at the ceiling.
   * - Humidity: from the room's water vapour (the coil-dried supply air while its AHU runs).
   * - Isolation pressure: exhaust fan EF-07 holds both rooms near −8 Pa while AHU-05 supplies them (about −11 Pa
   *   without supply). A door opening lifts a room to about −1 Pa for a few seconds; a stopped fan lets it drift
   *   positive.
   */
  private clinical(dt: number, now: number) {
    const { db } = this.ctx;
    for (const s of this.sensors) {
      const room = this.rooms.get(s.d.room!);
      const T = (room?.T ?? 23) - 0.3 + noise1(hashStr(s.d.id), now / 150_000) * 0.12;
      const e = room?.e ?? (this.wx.now.rh / 100) * es(this.wx.now.temp);
      db.set(s.i.temp, +T.toFixed(1));
      db.set(s.i.rh, Math.round(clamp((100 * e) / es(T), 5, 100)));
    }
    const ef = this.fans.find((f) => f.isolation);
    const fan = !ef ? "run" : ef.trip ? "fault" : ef.running ? "run" : "off";
    for (const x of this.isoRooms) {
      if (now >= x.nextDoor) {
        x.doorUntil = now + (6 + x.rnd() * 8) * 1000;
        x.nextDoor = now + (8 + x.rnd() * 17) * 60_000;
      }
      const door = now < x.doorUntil;
      const supplied = this.rooms.get(x.d.room ?? "")?.cav ? (this.rooms.get(x.d.room ?? "")!.cav!.flow > 50) : this.ahuRunning("RF.AHU3.HV.AHU05");
      const target = fan !== "run" ? 0.6 : door ? -0.8 : supplied ? -8 : -11.5;
      const tau = door ? 2 : fan !== "run" ? 12 : 6;
      x.pa += (target - x.pa) * (1 - Math.exp(-dt / tau));
      db.set(x.i.pa, +(x.pa + noise1(hashStr(x.d.id), now / 20_000) * 0.3).toFixed(1));
      db.set(x.i.door, door);
      db.set(x.i.fan, fan);
    }
  }

  private schedules(now: number) {
    const hm = this.ctx.hhmm(now);
    if (hm === this.lastSchedMinute) return;
    this.lastSchedMinute = hm;
    const wd = this.ctx.clock.weekday(now);
    for (const s of DEFAULT_SCHEDULES) {
      if (s.system !== "hvac" || !s.enabled || !s.days.includes(wd)) continue;
      const targets = this.targets(s.target);
      if (s.time === hm) {
        if (s.action === "on") targets.forEach((x) => this.ctx.db.set(x.i.on, true));
        else if (s.action.startsWith("sp:")) targets.forEach((x) => this.ctx.db.set(x.i.sp, Number(s.action.slice(3))));
        this.ctx.log("hvac", `Schedule "${s.title}" applied to ${targets.map((x) => x.d.tag).join(", ") || "no units"}`, "scheduler");
      } else if (s.end === hm && s.action === "on") {
        // AHUs carry the fresh air and split ACs cool technical rooms: a schedule never switches either off
        this.ctx.log("hvac", `Schedule "${s.title}" ended — units kept running`, "scheduler");
      }
    }
  }
  private targets(t: string): { d: DeviceDef; i: Record<string, number> }[] {
    const [k, v = ""] = t.split(":");
    const units = [...this.ahus, ...this.splits];
    if (k === "dev") { const ids = v.split(","); return units.filter((x) => ids.includes(x.d.id)); }
    if (k === "zone") return units.filter((x) => x.d.zone === v);
    if (k === "type") return this.splits.filter((u) => this.ctx.rooms.get(u.d.room ?? "")?.room.type === v);
    return [];
  }

  async write(p: PointDef, v: Scalar, user: string): Promise<WriteResult> {
    const d = this.ctx.device(p.device);
    const { db } = this.ctx;
    // cause & effect records its switching as one step, not one event per unit
    const log = (text: string) => { if (user !== "automation") this.ctx.log("hvac", text, user, "command"); };
    if (d.kind === "ahu" && (p.key === "on" || p.key === "sp")) {
      await latency();
      if (p.key === "on") { db.set(p.idx, Boolean(v)); log(`${d.tag} ${v ? "started" : "stopped"}`); }
      else { db.set(p.idx, clamp(Number(v), 18, 28)); log(`${d.tag} set point → ${Number(v)} °C`); }
      return { ok: true };
    }
    if (d.kind === "split" && ["on", "mode", "fan", "sp"].includes(p.key)) {
      const u = this.splits.find((x) => x.d.id === d.id)!;
      if (u.offline) return { ok: false, reason: "Split AC is offline" };
      await latency();
      db.set(p.idx, p.key === "sp" ? clamp(Number(v), 16, 30) : v);
      log(`${d.tag} ${p.name} → ${String(v)}`);
      return { ok: true };
    }
    if (d.kind === "ef" && p.key === "on") {
      await latency();
      db.set(p.idx, Boolean(v));
      log(`${d.tag} ${v ? "started" : "stopped"}`);
      return { ok: true };
    }
    if (d.kind === "cav" && p.key === "sp") {
      await latency();
      db.set(p.idx, clamp(Number(v), 20, 26));
      log(`${d.tag} room set point → ${Number(v)} °C`);
      return { ok: true };
    }
    return { ok: false, reason: "Point not controllable" };
  }

  async action(_d: DeviceDef | undefined, action: string, args: Record<string, unknown>, user: string): Promise<WriteResult> {
    const { db } = this.ctx;
    if (action === "group") {
      // group control of split ACs and exhaust fans (the HMI's group bar, and Start all / Stop all for the fans)
      const ids = (args.devices as string[]) ?? [];
      const key = String(args.key);
      await latency();
      let n = 0;
      for (const id of ids) {
        const u = this.splits.find((x) => x.d.id === id);
        const f = this.fans.find((x) => x.d.id === id);
        if (u && !u.offline && u.i[key] !== undefined) { db.set(u.i[key], key === "sp" ? clamp(Number(args.value), 16, 30) : (args.value as Scalar)); n++; }
        else if (f && key === "on") { db.set(f.i.on, Boolean(args.value)); n++; }
      }
      this.ctx.log("hvac", `Group control: ${key} → ${String(args.value)} on ${n} units`, user, "command");
      return { ok: true };
    }
    if (action === "fansAll") {
      // Start all / Stop all exhaust fans (supervisor; stopping them all is select-before-operate)
      const on = Boolean(args.on);
      await latency();
      for (const f of this.fans) db.set(f.i.on, on);
      this.ctx.log("hvac", `Exhaust fans: all ${this.fans.length} ${on ? "started" : "stopped"}`, user, "command");
      return { ok: true };
    }
    if (action === "clearFault") {
      this.clearFault(String(args.device));
      return { ok: true };
    }
    return { ok: false, reason: "Unknown action" };
  }
  private clearFault(id: string) {
    const a = this.ahus.find((x) => x.d.id === id);
    if (a) { a.fault = undefined; a.flowFault = false; }
    const c = this.cus.get(id);
    if (c) c.fault = undefined;
    const u = this.splits.find((x) => x.d.id === id);
    if (u) { u.fault = undefined; u.offline = false; }
    const f = this.fans.find((x) => x.d.id === id);
    if (f) { f.trip = false; f.noFlow = false; }
    this.injected.delete(id);
  }

  // ---- automation & scenarios ----
  /** zones where the fire response is active: every AHU and exhaust fan is held stopped (the fire interlock) */
  setFireZones(zones: Iterable<string>) {
    this.fireZones = new Set(zones);
  }
  ahuRunning(id: string) {
    return this.ctx.db.str(this.ctx.p(id, "status")) === "run";
  }
  /** a scenario trips a condensing unit (cu-trip) */
  tripCu(id: string, on: boolean, code = "P1 · high pressure") {
    const c = this.cus.get(id);
    if (!c) return;
    c.fault = on ? code : undefined;
    if (on) this.injected.add(id);
    else this.injected.delete(id);
  }
  /** a scenario trips an exhaust fan (isolation-loss) */
  tripFan(id: string, on: boolean) {
    const f = this.fans.find((x) => x.d.id === id);
    if (!f) return;
    f.trip = on;
    if (on) this.injected.add(id);
    else this.injected.delete(id);
  }
  clearScenarioFaults() {
    for (const id of [...this.injected]) this.clearFault(id);
  }
  /** HVAC load on an AC panel feeder: AHUs, their condensing units and the floor's exhaust fans, kW */
  feederKw(feeder: string) {
    let kw = 0;
    for (const a of this.ahus) if (a.feeder === feeder) kw += a.kw + a.cus.reduce((s, c) => s + c.kw, 0);
    for (const f of this.fans) if (f.feeder === feeder && f.running) kw += 0.06 + f.cfm * 0.00028;
    return kw;
  }
  /** split AC load on a sub-main board feeder, kW */
  splitKw(feeder: string) {
    return this.splits.reduce((s, u) => s + (u.feeder === feeder ? u.kw : 0), 0);
  }
  /** the split ACs' feeder (for the consequential-alarm rule on comms loss) */
  splitFeederOf(d: DeviceDef) {
    return splitFeeder(d);
  }

  /** rule-based findings (Midea-style IDA, adapted to the AHUs and split ACs) */
  ida(now = this.ctx.clock.now()) {
    const { db } = this.ctx;
    const out: { type: string; device: string; tag: string; room: string; detail: string; priority: number }[] = [];
    for (const a of this.ahus) {
      const base = { device: a.d.id, tag: a.d.tag, room: String((a.d.meta as { area?: string }).area ?? "") };
      const sp = db.num(a.i.sp, 24), rat = db.num(a.i.rat, 24), sat = db.num(a.i.sat, 14);
      if (a.devSince && now - a.devSince > 20 * 60_000) out.push({ type: "Abnormal environment", ...base, detail: `Return air ${rat.toFixed(1)} °C vs set ${sp} °C for ${Math.round((now - a.devSince) / 60_000)} min`, priority: 2 });
      if (a.noCoolSince && now - a.noCoolSince > 5 * 60_000) out.push({ type: "Abnormal running", ...base, detail: `Supply air ${sat.toFixed(1)} °C, target ${a.satSp.toFixed(1)} °C for ${Math.round((now - a.noCoolSince) / 60_000)} min`, priority: 2 });
      const g4 = db.num(a.i.g4), f9 = db.num(a.i.f9);
      if (g4 >= 135 && g4 < 150) out.push({ type: "Filter loading", ...base, detail: `G4 pre-filter at ${Math.round(g4)} Pa (change at 150 Pa)`, priority: 4 });
      if (f9 >= 225 && f9 < 250) out.push({ type: "Filter loading", ...base, detail: `F9 bag filter at ${Math.round(f9)} Pa (change at 250 Pa)`, priority: 4 });
      if (sp <= 19 || sp >= 27) out.push({ type: "Abnormal set temperature", ...base, detail: `Set point ${sp} °C`, priority: 3 });
    }
    for (const u of this.splits) {
      const sp = db.num(u.i.sp, 24), rt = db.num(u.i.rt, 24);
      const base = { device: u.d.id, tag: u.d.tag, room: this.ctx.roomName(u.d.room) };
      if (u.devSince && now - u.devSince > 20 * 60_000) out.push({ type: "Abnormal environment", ...base, detail: `Room ${rt.toFixed(1)} °C vs set ${sp} °C for ${Math.round((now - u.devSince) / 60_000)} min`, priority: 2 });
      if (u.lastRt.length > 40) {
        const x = u.lastRt[u.lastRt.length - 40], y = u.lastRt[u.lastRt.length - 1];
        if (Math.abs(y - x) > 2) out.push({ type: "Sudden change in temperature", ...base, detail: `${(y - x > 0 ? "+" : "") + (y - x).toFixed(1)} °C in 20 s window`, priority: 2 });
      }
      if (sp <= 18 || sp >= 28) out.push({ type: "Abnormal set temperature", ...base, detail: `Set point ${sp} °C`, priority: 3 });
      if (u.starts.length >= 6) out.push({ type: "Frequent start", ...base, detail: `${u.starts.length} starts in the last hour`, priority: 3 });
      if (u.running && u.runSince && now - u.runSince > 2 * 3600_000 && Math.abs(rt - sp) > 2.5) out.push({ type: "Inefficient running", ...base, detail: `Not reaching set point after ${Math.round((now - u.runSince) / 3600_000)} h`, priority: 3 });
      if (u.fault) out.push({ type: "Abnormal running", ...base, detail: u.fault, priority: 2 });
    }
    return out;
  }
}
