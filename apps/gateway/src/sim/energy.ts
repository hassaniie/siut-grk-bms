import type { AtsTimers, DeviceDef, PointDef, Scalar } from "@bms/shared";
import { ATS_TIMERS, SLD_NODES, SUB_DBS } from "@bms/shared";
import { clamp, hashStr, noise1 } from "../core/rng";
import { latency, type SimCtx, type SimModule, type WriteResult } from "./context";
import type { HvacSim } from "./hvac";
import type { LightingSim } from "./lighting";
import type { OccupancySim } from "./occupancy";
import type { WeatherSim } from "./weather";

const SQ3 = Math.sqrt(3);
const ID = {
  grid: "SITE.WAPDA.EN.GRID", vcb: "SITE.WAPDA.EN.VCB01", tx: "SITE.TX.EN.TX01",
  acbI1: "RF.LV.EN.ACBI1", acbI2: "RF.LV.EN.ACBI2", acbG1: "SITE.GEN.EN.ACBG1", acbG2: "SITE.GEN.EN.ACBG2",
  gen1: "SITE.GEN.EN.GEN1", gen2: "SITE.GEN.EN.GEN2", busG: "SITE.GEN.EN.BUSG", busLV: "RF.LV.EN.BUSLV",
  inv1: "RF.LV.EN.INV1", inv2: "RF.LV.EN.INV2", pvCb: "RF.LV.EN.MCCBPV", pfi: "RF.LV.EN.PFI",
  emI1: "RF.LV.EN.EMI1", emI2: "RF.LV.EN.EMI2", emG1: "SITE.GEN.EN.EMG1", emG2: "SITE.GEN.EN.EMG2", emPV: "RF.LV.EN.EMPV",
  upsGF: "GF.UPS.EN.UPS1", upsFF: "FF.IT.EN.UPS2",
};
const FEEDERS = SLD_NODES.filter((n) => /\.F\d\d$/.test(n.id));
const ATS = "RF.LV.EN.ATS01";

interface Meter { id: string; i: Record<string, number>; rating: number; demand: number; imb: [number, number, number]; tripTimer: number }
interface Gen { id: string; acb: string; meter: string; phase: string; t: number; fuelL: number; engT: number; bearT: number }

type AtsPhase = "grid" | "detect" | "starting" | "closing" | "on-gen" | "retransfer";

export class EnergySim implements SimModule {
  name = "energy" as const;
  meters = new Map<string, Meter>();
  gens: Gen[] = [];
  ats: { phase: AtsPhase; t: number; gridOkSince: number } = { phase: "grid", t: 0, gridOkSince: 0 };
  private med = { ctUntil: 0, ctNext: Date.now() + 90_000, ctKw: 0, xrUntil: 0, xrNext: Date.now() + 45_000, ltUntil: 0, ltNext: Date.now() + 600_000, lift1: 0, lift2: 0 };
  overload = false;
  roKw: () => number = () => 0;
  pumpKw: () => number = () => 0;
  private month = -1;
  private day = -1;
  readonly loads = new Map<string, { kw: number; pf: number }>();
  /** last time each feeder (and "BUS") was without supply — used for consequential-alarm suppression */
  private deadAt = new Map<string, number>();
  recentlyDead(feeder: string, withinMs: number) {
    // check the live state too: other modules step (and raise alarms) before this module records it
    if (feeder === "BUS" ? !this.busLive() : !this.feederLive(feeder)) return true;
    const t = this.deadAt.get(feeder);
    return t !== undefined && this.ctx.clock.now() - t < withinMs;
  }
  constructor(private ctx: SimCtx, private wx: WeatherSim, private occ: OccupancySim, private hvac: HvacSim, private lt: LightingSim, private timers: AtsTimers = ATS_TIMERS.demo) {}
  /** an ATS timer in ms: the controller's own setting (its point), else the configured one (S10) */
  private ms(key: "tDetect" | "tStart" | "tClose" | "tRetransfer" | "tNeutral" | "tCooldown", dflt: number) {
    const id = this.ctx.p(ATS, key);
    return this.ctx.db.num(id, dflt) * 1000;
  }

  private pmap(id: string) {
    const o: Record<string, number> = {};
    for (const p of this.ctx.reg.pointsByDevice.get(id)!) o[p.key] = p.idx;
    return o;
  }
  private st(id: string) {
    return this.ctx.db.str(this.ctx.p(id, "state"));
  }
  private closed(id: string) {
    return this.st(id) === "closed";
  }
  private setState(id: string, s: "open" | "closed" | "tripped") {
    this.ctx.db.set(this.ctx.p(id, "state"), s);
  }

  init() {
    const { db } = this.ctx;
    const now = this.ctx.clock.now();
    const month = new Date(now + 5 * 3600_000).getUTCMonth();
    this.month = month;
    this.day = new Date(now + 5 * 3600_000).getUTCDate();
    const mdiDay = Math.max(1, Math.min(this.day - 1, 6));
    const mdiAt = (() => { const d = new Date(now + 5 * 3600_000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(mdiDay).padStart(2, "0")} 11:45`; })();
    for (const d of this.ctx.devices("meter")) {
      const rating = Number((d.meta as { rating: number }).rating);
      const k = hashStr(d.id);
      const m: Meter = { id: d.id, i: this.pmap(d.id), rating, demand: 0, imb: [1 + noise1(k, 1) * 0.06, 1 + noise1(k, 2) * 0.06, 1 + noise1(k, 3) * 0.06], tripTimer: 0 };
      this.meters.set(d.id, m);
      const base = d.id === ID.emI1 ? 2_184_000 : d.id === ID.emI2 ? 41_200 : d.id === ID.emG1 ? 22_400 : d.id === ID.emG2 ? 18_900 : d.id === ID.emPV ? 251_000 : rating * 1150;
      db.set(m.i.kwh, Math.round(base * (0.9 + (k % 100) / 500)));
      const mdi = d.id === ID.emI1 ? 512.4 : rating * 0.693 * 0.4 * 0.42;
      db.set(m.i.mdi, +mdi.toFixed(1));
      db.set(m.i.mdiAt, mdiAt);
    }
    // breakers: everything closed except generator side
    for (const n of SLD_NODES) if (["acb", "mccb", "vcb"].includes(n.kind)) this.setState(n.id, n.id === ID.acbI2 || n.id === ID.acbG1 || n.id === ID.acbG2 ? "open" : "closed");
    for (const s of SUB_DBS) this.setState(`${s.id}CB`, "closed");
    db.set(this.ctx.p(ID.acbI1, "mode"), "auto");
    db.set(this.ctx.p(ID.acbI2, "mode"), "auto");
    db.set(this.ctx.p(ID.grid, "status"), "available");
    // S10: the transfer controller's timers, as configured (a connected controller reports its own)
    const t = this.timers;
    db.set(this.ctx.p(ATS, "tDetect"), t.detectS);
    db.set(this.ctx.p(ATS, "tStart"), t.startMaxS);
    db.set(this.ctx.p(ATS, "tClose"), t.closeS);
    db.set(this.ctx.p(ATS, "tRetransfer"), t.retransferS);
    db.set(this.ctx.p(ATS, "tNeutral"), t.neutralS);
    db.set(this.ctx.p(ATS, "tCooldown"), t.cooldownS);
    db.set(this.ctx.p(ATS, "phase"), "grid");
    this.gens = [
      { id: ID.gen1, acb: ID.acbG1, meter: ID.emG1, phase: "standby", t: 0, fuelL: 1020, engT: 34, bearT: 30 },
      { id: ID.gen2, acb: ID.acbG2, meter: ID.emG2, phase: "standby", t: 0, fuelL: 870, engT: 33, bearT: 29 },
    ];
    db.set(this.ctx.p(ID.gen1, "priority"), "active");
    db.set(this.ctx.p(ID.gen2, "priority"), "standby");
    db.set(this.ctx.p(ID.gen1, "hours"), 1842.6);
    db.set(this.ctx.p(ID.gen2, "hours"), 1795.3);
    db.set(this.ctx.p(ID.gen1, "service"), 158);
    db.set(this.ctx.p(ID.gen2, "service"), 22);
    db.set(this.ctx.p(ID.gen1, "run"), false);
    db.set(this.ctx.p(ID.gen2, "run"), false);
    db.set(this.ctx.p(ID.pfi, "mode"), "auto");
    for (const id of [ID.inv1, ID.inv2]) {
      db.set(this.ctx.p(id, "kwhMonth"), Math.round(6200 + Math.random() * 900));
      db.set(this.ctx.p(id, "kwhTotal"), +(118 + Math.random() * 10).toFixed(2));
      db.set(this.ctx.p(id, "kwhDay"), 0);
      db.set(this.ctx.p(id, "grid"), "connected");
    }
    this.ctx.power.feederLive = (f: string) => this.feederLive(f);
    this.step(0.5, now);
  }

  gridOk() {
    return this.ctx.db.str(this.ctx.p(ID.grid, "status")) === "available" && this.closed(ID.vcb);
  }
  genBusLive() {
    return this.gens.some((g) => g.phase === "on-load" && this.closed(g.acb));
  }
  busLive() {
    return (this.closed(ID.acbI1) && this.gridOk()) || (this.closed(ID.acbI2) && this.genBusLive());
  }
  feederLive(f: string) {
    if (!this.busLive()) return false;
    const st = this.ctx.reg.pointById.get(`${f}.state`) ? this.st(f) : "closed";
    return st === "closed";
  }
  private subLive(id: string) {
    const s = SUB_DBS.find((x) => x.id === id)!;
    return this.feederLive(s.feeder) && this.closed(`${id}CB`);
  }

  private medical(now: number, dt: number) {
    const h = this.ctx.clock.hourOfDay(now);
    const busy = h >= 8 && h < 20;
    const m = this.med;
    const r = Math.random;
    if (now > m.ctNext) { m.ctUntil = now + (20 + r() * 25) * 1000; m.ctNext = now + (busy ? 300 + r() * 420 : 1500 + r() * 2400) * 1000; m.ctKw = 52 + r() * 14; }
    if (now > m.xrNext) { m.xrUntil = now + 3000; m.xrNext = now + (busy ? 160 + r() * 260 : 1200 + r() * 1800) * 1000; }
    if (now > m.ltNext && busy) { m.ltUntil = now + (20 + r() * 15) * 60_000; m.ltNext = now + (2.5 + r() * 3) * 3600_000; }
    const act = this.occ.activity();
    if (now > m.lift1 && r() < dt * 0.012 * (0.3 + act)) m.lift1 = now + (15 + r() * 10) * 1000;
    if (now > m.lift2 && r() < dt * 0.01 * (0.3 + act)) m.lift2 = now + (15 + r() * 10) * 1000;
    const ov = this.overload;
    return {
      ct: ov ? 84 : now < m.ctUntil ? m.ctKw : 6.2,
      xray: ov ? 34 : now < m.xrUntil ? 36 : 1.2,
      litho: ov ? 18 : now < m.ltUntil ? 16 : 1.0,
      lift1: now < m.lift1 ? 9.5 : 0.6,
      lift2: now < m.lift2 ? 8.8 : 0.6,
    };
  }

  step(dt: number, now: number) {
    const { db } = this.ctx;
    const ld = new Date(now + 5 * 3600_000);
    if (ld.getUTCMonth() !== this.month) {
      this.month = ld.getUTCMonth();
      for (const m of this.meters.values()) { db.set(m.i.mdi, 0); db.set(m.i.mdiAt, ""); }
    }
    if (ld.getUTCDate() !== this.day) {
      this.day = ld.getUTCDate();
      for (const id of [ID.inv1, ID.inv2]) db.set(this.ctx.p(id, "kwhDay"), 0);
    }
    this.atsStep(now);
    this.genStep(dt, now);
    const busLive = this.busLive();
    const act = this.occ.activity();
    const occ = (r: string) => Boolean(this.occ.get(r)?.occupied);
    const med = this.medical(now, dt);
    const n = (k: string) => 1 + noise1(hashStr(k), now / 45_000) * 0.04;
    const lt = (f: string, rooms?: string[], exclude?: string[]) => this.lt.feederKw(f, (g) => (!rooms || rooms.includes(g.room)) && (!exclude || !exclude.includes(g.room)));
    const beds = (bays: string[]) => bays.reduce((a, b) => a + (occ(b) ? 7.6 : 0.4), 0);
    // split ACs ride on the floor's lighting and power boards; AHUs, condensing units and fans on the AC panels
    const ac = (f: string) => this.hvac.splitKw(f);
    // ---- sub-board loads (kW, pf) ----
    const sub: Record<string, { kw: number; pf: number }> = {
      "GF.ELW.EN.LPDBGFLS": { kw: (lt("RF.LV.EN.F01", undefined, ["GF-LAB", "GF-PHA"]) + 3 + 6 * act) * n("a") + ac("RF.LV.EN.F01"), pf: 0.92 },
      "GF.LAB.EN.LPDBLAB": { kw: (lt("RF.LV.EN.F01", ["GF-LAB"]) + 3.4 + (occ("GF-LAB") ? 6.2 : 0)) * n("b"), pf: 0.9 },
      "GF.PHA.EN.LPDBPHA": { kw: (lt("RF.LV.EN.F01", ["GF-PHA"]) + 2.4 + (occ("GF-PHA") ? 1.2 : 0)) * n("c"), pf: 0.88 },
      "GF.ELW.EN.DBEXT": { kw: this.lt.extKw(), pf: 0.95 },
      "GF.ELE.EN.LPDBGFRS": { kw: (lt("RF.LV.EN.F02") + 2.6 + 5 * act) * n("d") + ac("RF.LV.EN.F02"), pf: 0.92 },
      "GF.CTCR.EN.LPDBCT": { kw: med.ct, pf: 0.9 },
      "GF.LTCR.EN.LPDBLITHO": { kw: med.litho, pf: 0.88 },
      "GF.XRCR.EN.LPDBXRAY": { kw: med.xray, pf: 0.86 },
      "FF.ELW.EN.LPDBFFLS": { kw: (lt("RF.LV.EN.F03", undefined, ["FF-BAY1", "FF-BAY2", "FF-RO"]) + 2.2 + 4 * act) * n("e") + ac("RF.LV.EN.F03"), pf: 0.92 },
      "FF.BAY1.EN.LPDBBED1": { kw: (lt("RF.LV.EN.F03", ["FF-BAY1", "FF-BAY2"]) + lt("RF.LV.EN.F04", ["FF-BAY1", "FF-BAY2"]) + beds(["FF-BAY1", "FF-BAY2"])) * n("f"), pf: 0.94 },
      "FF.RO.EN.LPDBRO": { kw: lt("RF.LV.EN.F03", ["FF-RO"]) + this.roKw(), pf: 0.84 },
      "FF.ELE.EN.LPDBFFRS": { kw: (lt("RF.LV.EN.F04", undefined, ["FF-BAY3", "FF-BAY4", "FF-BAY5", "FF-BAY6", "FF-ISO1", "FF-ISO2", "FF-PROC", "FF-BAY1", "FF-BAY2"]) + 2.1 + 3 * act) * n("g") + ac("RF.LV.EN.F04"), pf: 0.92 },
      "FF.BAY3.EN.LPDBBED2": { kw: (lt("RF.LV.EN.F04", ["FF-BAY3", "FF-BAY4"]) + beds(["FF-BAY3", "FF-BAY4"])) * n("h"), pf: 0.94 },
      "FF.BAY5.EN.LPDBBED3": { kw: (lt("RF.LV.EN.F04", ["FF-BAY5", "FF-BAY6", "FF-ISO1", "FF-ISO2"]) + beds(["FF-BAY5", "FF-BAY6"]) + 1.2) * n("i"), pf: 0.94 },
      "FF.PROC.EN.DBPR": { kw: (lt("RF.LV.EN.F03", ["FF-PROC"]) + 1.2 + (occ("FF-PROC") ? 4.1 : 0)) * n("j"), pf: 0.9 },
    };
    for (const [id, v] of Object.entries(sub)) if (!this.subLive(id)) v.kw = 0;
    const sumSub = (feeder: string) => {
      let kw = 0, kvar = 0;
      for (const s of SUB_DBS) if (s.feeder === feeder) { const v = sub[s.id]; kw += v.kw; kvar += v.kw * Math.tan(Math.acos(v.pf)); }
      return { kw, pf: kw > 0 ? kw / Math.hypot(kw, kvar) : 0.95 };
    };
    const upsGF = 4.2 * n("k"), upsFF = 2.8 * n("l");
    const feeder: Record<string, { kw: number; pf: number }> = {
      "RF.LV.EN.F01": sumSub("RF.LV.EN.F01"),
      "RF.LV.EN.F02": sumSub("RF.LV.EN.F02"),
      "RF.LV.EN.F03": sumSub("RF.LV.EN.F03"),
      "RF.LV.EN.F04": sumSub("RF.LV.EN.F04"),
      "RF.LV.EN.F05": { kw: upsGF * 1.08, pf: 0.96 },
      "RF.LV.EN.F06": { kw: upsFF * 1.08, pf: 0.96 },
      "RF.LV.EN.F07": { kw: this.hvac.feederKw("RF.LV.EN.F07"), pf: 0.84 },
      "RF.LV.EN.F08": { kw: this.hvac.feederKw("RF.LV.EN.F08"), pf: 0.85 },
      "RF.LV.EN.F09": { kw: this.hvac.feederKw("RF.LV.EN.F09"), pf: 0.87 },
      "RF.LV.EN.F10": { kw: med.lift1, pf: 0.8 },
      "RF.LV.EN.F11": { kw: med.lift2, pf: 0.8 },
      "RF.LV.EN.F12": { kw: this.pumpKw() + lt("RF.LV.EN.F12") + 0.4, pf: 0.83 },
    };
    for (const f of FEEDERS) if (!this.feederLive(f.id)) { feeder[f.id] = { kw: 0, pf: 0.95 }; this.deadAt.set(f.id, now); }
    if (!busLive) this.deadAt.set("BUS", now);
    this.loads.clear();
    for (const [k, v] of Object.entries(sub)) this.loads.set(k, v);
    for (const [k, v] of Object.entries(feeder)) this.loads.set(k, v);
    // ---- bus voltage / frequency ----
    const onGen = this.genBusLive() && this.closed(ID.acbI2);
    let loadKw = 0, loadKvar = 0;
    for (const v of Object.values(feeder)) { loadKw += v.kw; loadKvar += v.kw * Math.tan(Math.acos(v.pf)); }
    const busV = !busLive ? 0 : onGen ? 400 + noise1(7, now / 20_000) * 2.5 : 402 - (loadKw / 1000) * 14 + noise1(8, now / 30_000) * 2.5;
    const hz = !busLive ? 0 : onGen ? 50 + noise1(9, now / 8_000) * 0.12 : 50 + noise1(10, now / 15_000) * 0.04;
    // ---- PV ----
    let pvKw = 0;
    for (const id of [ID.inv1, ID.inv2]) {
      const p = (k: string) => this.ctx.p(id, k);
      const live = busLive && this.closed(ID.pvCb);
      const day = this.wx.now.sunAlt > 0.5;
      let kw = 0, status = "standby";
      if (live && day) {
        kw = clamp((this.wx.now.solar / 1000) * 60 * 0.83 * (1 + noise1(hashStr(id), now / 60_000) * 0.025), 0, 60);
        if (onGen) kw *= 0.35; // curtailed on generator
        status = "normal";
      }
      if (!live) status = "standby";
      pvKw += kw;
      db.set(p("status"), status);
      db.set(p("kw"), +kw.toFixed(1));
      db.set(p("dcV"), kw > 0 ? Math.round(560 + noise1(hashStr(id) + 2, now / 30_000) * 25) : 0);
      db.set(p("kwhDay"), db.num(p("kwhDay")) + (kw * dt) / 3600);
      db.set(p("kwhMonth"), db.num(p("kwhMonth")) + (kw * dt) / 3600);
      db.set(p("kwhTotal"), db.num(p("kwhTotal")) + (kw * dt) / 3600 / 1000);
      db.set(p("grid"), live ? "connected" : "disconnected");
      db.set(p("temp"), Math.round(this.wx.now.temp + 6 + kw * 0.3));
    }
    pvKw = Math.min(pvKw, loadKw * 0.95);
    // ---- PFI ----
    const pfiAuto = db.str(this.ctx.p(ID.pfi, "mode")) === "auto";
    let steps = db.num(this.ctx.p(ID.pfi, "steps"));
    if (pfiAuto && busLive) {
      const want = clamp(Math.round((loadKvar - (loadKw - pvKw) * 0.2) / 50), 0, 10);
      if (want > steps) steps++;
      else if (want < steps) steps--;
    }
    if (!busLive) steps = 0;
    const comp = steps * 50 * (busV / 400) ** 2;
    db.set(this.ctx.p(ID.pfi, "steps"), steps);
    db.set(this.ctx.p(ID.pfi, "kvar"), Math.round(comp));
    const netKw = Math.max(0, loadKw - pvKw), netKvar = loadKvar - comp;
    // ---- meters ----
    const setMeter = (id: string, kw: number, pf: number, v: number, f: number, sign = 1, kvarOverride?: number) => {
      const m = this.meters.get(id)!;
      const kvar = kvarOverride ?? kw * Math.tan(Math.acos(clamp(pf, 0.3, 1)));
      const kva = Math.hypot(kw, kvar);
      const iAvg = v > 0 ? (kva * 1000) / (SQ3 * v) : 0;
      const vln = v / SQ3;
      db.set(m.i.va, +(vln * (1 + (m.imb[0] - 1) * 0.15)).toFixed(1));
      db.set(m.i.vb, +(vln * (1 + (m.imb[1] - 1) * 0.15)).toFixed(1));
      db.set(m.i.vc, +(vln * (1 + (m.imb[2] - 1) * 0.15)).toFixed(1));
      db.set(m.i.vll, Math.round(v));
      db.set(m.i.ia, +(iAvg * m.imb[0]).toFixed(1));
      db.set(m.i.ib, +(iAvg * m.imb[1]).toFixed(1));
      db.set(m.i.ic, +(iAvg * m.imb[2]).toFixed(1));
      db.set(m.i.kw, +(kw * sign).toFixed(1));
      db.set(m.i.kvar, +(kvar * sign).toFixed(1));
      db.set(m.i.pf, kw > 0.05 ? +(kw / Math.max(kva, 1e-6)).toFixed(3) : 1);
      db.set(m.i.hz, +f.toFixed(2));
      db.set(m.i.kwh, db.num(m.i.kwh) + (Math.max(0, kw) * dt) / 3600);
      m.demand += (Math.max(0, kw) - m.demand) * Math.min(1, dt / 900);
      db.set(m.i.demand, +m.demand.toFixed(1));
      if (m.demand > db.num(m.i.mdi)) { db.set(m.i.mdi, +m.demand.toFixed(1)); db.set(m.i.mdiAt, this.ctx.stamp(now)); }
      const load = m.rating ? (iAvg / m.rating) * 100 : 0;
      db.set(m.i.load, Math.round(load));
      return load;
    };
    for (const f of FEEDERS) {
      const v = feeder[f.id];
      const load = setMeter(f.meter!, v.kw, v.pf, busLive ? busV : 0, hz);
      const m = this.meters.get(f.meter!)!;
      m.tripTimer = load > 122 ? m.tripTimer + dt : 0;
      if (m.tripTimer > 15 && this.closed(f.id)) {
        this.setState(f.id, "tripped");
        this.ctx.log("energy", `${f.label} tripped on overload (${Math.round(load)} %)`);
      }
    }
    for (const s of SUB_DBS) setMeter(s.id, sub[s.id].kw, sub[s.id].pf, this.subLive(s.id) ? busV - 3 : 0, hz);
    setMeter(ID.emPV, pvKw, 1, busLive ? busV : 0, hz, -1);
    const srcPf = netKw > 0 ? netKw / Math.hypot(netKw, Math.max(0, netKvar)) : 1;
    if (busLive && !onGen) {
      setMeter(ID.emI1, netKw, srcPf, busV, hz, 1, Math.max(0, netKvar));
      setMeter(ID.emI2, 0, 1, 0, 0);
    } else if (busLive && onGen) {
      setMeter(ID.emI1, 0, 1, 0, 0);
      setMeter(ID.emI2, netKw, srcPf, busV, hz, 1, Math.max(0, netKvar));
    } else {
      setMeter(ID.emI1, 0, 1, 0, 0);
      setMeter(ID.emI2, 0, 1, 0, 0);
    }
    const loadedGens = this.gens.filter((g) => g.phase === "on-load");
    for (const g of this.gens) {
      const share = loadedGens.includes(g) && busLive && onGen ? netKw / loadedGens.length : 0;
      const genV = ["running", "on-load", "cooldown"].includes(g.phase) ? 400 + noise1(hashStr(g.id), now / 10_000) * 2 : 0;
      setMeter(g.meter, share, share > 0 ? srcPf : 1, genV, genV ? 50 + noise1(hashStr(g.id) + 1, now / 7_000) * 0.1 : 0, 1, share > 0 ? Math.max(0, netKvar) / loadedGens.length : 0);
      const p = (k: string) => this.ctx.p(g.id, k);
      const kva = share / Math.max(0.5, srcPf);
      db.set(p("kw"), Math.round(share));
      db.set(p("kva"), Math.round(kva));
      db.set(p("v"), Math.round(genV));
      db.set(p("amps"), genV ? Math.round((kva * 1000) / (SQ3 * genV)) : 0);
      db.set(p("hz"), genV ? +(50 + noise1(hashStr(g.id) + 1, now / 7_000) * 0.1).toFixed(2) : 0);
      const running = ["running", "on-load", "cooldown"].includes(g.phase);
      const lph = running ? 14 + 0.24 * share : 0;
      g.fuelL = Math.max(0, g.fuelL - (lph * dt) / 3600);
      db.set(p("fuel"), Math.round((g.fuelL / 1200) * 100));
      const engTarget = running ? 80 + (share / 425) * 12 : 34;
      g.engT += (engTarget - g.engT) * Math.min(1, dt / (running ? 70 : 600));
      g.bearT += ((running ? 52 + (share / 425) * 14 : 30) - g.bearT) * Math.min(1, dt / 140);
      db.set(p("engT"), Math.round(g.engT));
      db.set(p("coolT"), Math.round(g.engT - 4));
      db.set(p("bearT"), Math.round(g.bearT));
      db.set(p("oilP"), running ? +(4.1 + noise1(hashStr(g.id) + 3, now / 9_000) * 0.25).toFixed(1) : 0);
      db.set(p("battV"), g.phase === "cranking" ? 22.6 : running ? 27.4 : 26.6);
      if (running) {
        db.set(p("hours"), db.num(p("hours")) + dt / 3600);
        db.set(p("service"), Math.max(0, db.num(p("service")) - dt / 3600));
      }
    }
    // ---- transformer / buses / grid ----
    const txKva = busLive && !onGen ? Math.hypot(netKw, Math.max(0, netKvar)) : 0;
    const txp = (k: string) => this.ctx.p(ID.tx, k);
    const tamb = this.wx.now.temp;
    db.set(txp("kva"), Math.round(txKva));
    db.set(txp("load"), +((txKva / 1000) * 100).toFixed(1));
    const oil = db.num(txp("oilT"), tamb + 20);
    db.set(txp("oilT"), +(oil + (tamb + 22 + (txKva / 1000) * 38 - oil) * Math.min(1, dt / 900)).toFixed(1));
    db.set(txp("windT"), +(db.num(txp("oilT")) + 6 + (txKva / 1000) * 12).toFixed(1));
    db.set(this.ctx.p(ID.busLV, "v"), Math.round(busV));
    db.set(this.ctx.p(ID.busLV, "hz"), +hz.toFixed(2));
    db.set(this.ctx.p(ID.busLV, "live"), busLive);
    const gb = this.gens.some((g) => ["running", "on-load"].includes(g.phase));
    db.set(this.ctx.p(ID.busG, "v"), gb ? Math.round(400 + noise1(11, now / 9000) * 2) : 0);
    db.set(this.ctx.p(ID.busG, "hz"), gb ? +(50 + noise1(12, now / 7000) * 0.1).toFixed(2) : 0);
    db.set(this.ctx.p(ID.busG, "live"), gb);
    const gp = (k: string) => this.ctx.p(ID.grid, k);
    const gridAvail = db.str(gp("status")) === "available";
    db.set(gp("kv"), gridAvail ? +(11.05 + noise1(13, now / 60_000) * 0.12).toFixed(2) : 0);
    db.set(gp("hz"), gridAvail ? +(50 + noise1(14, now / 20_000) * 0.04).toFixed(2) : 0);
    // ---- UPS ----
    for (const [id, f, kw] of [[ID.upsGF, "RF.LV.EN.F05", upsGF], [ID.upsFF, "RF.LV.EN.F06", upsFF]] as const) {
      const p = (k: string) => this.ctx.p(id, k);
      const live = this.feederLive(f);
      let batt = db.num(p("batt"), 100);
      batt = live ? Math.min(100, batt + dt * 0.05) : Math.max(0, batt - dt * 0.08);
      db.set(p("status"), live ? "online" : "battery");
      db.set(p("load"), Math.round((kw / 13.5) * 100));
      db.set(p("batt"), Math.round(batt));
      db.set(p("runtime"), Math.round(batt * 0.42));
    }
  }

  // ---- automatic transfer (CE-02) ----
  private atsStep(now: number) {
    const a = this.ats;
    const gridOk = this.gridOk();
    if (gridOk) a.gridOkSince ||= now; else a.gridOkSince = 0;
    const set = (ph: AtsPhase) => { a.phase = ph; a.t = now; this.ctx.db.set(this.ctx.p(ATS, "phase"), ph); };
    const T = this.timers;
    switch (a.phase) {
      case "grid":
        if (!gridOk && this.closed(ID.acbI1) && this.ctx.db.str(this.ctx.p(ID.acbI1, "mode")) === "auto") set("detect");
        break;
      case "detect":
        if (gridOk) { set("grid"); break; }
        if (now - a.t > this.ms("tDetect", T.detectS)) {
          this.setState(ID.acbI1, "open");
          for (const g of this.gens) this.startGen(g, now);
          set("starting");
        }
        break;
      case "starting": {
        const ready = this.gens.filter((g) => g.phase === "running" && this.ctx.db.bool(this.ctx.p(g.id, "sync")));
        if (ready.length === this.gens.length || (ready.length && now - a.t > this.ms("tStart", T.startMaxS))) {
          for (const g of ready) { this.setState(g.acb, "closed"); g.phase = "on-load"; }
          set("closing");
        }
        break;
      }
      case "closing":
        if (now - a.t > this.ms("tClose", T.closeS)) { this.setState(ID.acbI2, "closed"); set("on-gen"); }
        break;
      case "on-gen":
        if (gridOk && now - a.gridOkSince > this.ms("tRetransfer", T.retransferS)) {
          this.setState(ID.acbI2, "open");
          set("retransfer");
        }
        break;
      case "retransfer":
        if (now - a.t > this.ms("tNeutral", T.neutralS)) {
          this.setState(ID.acbI1, "closed");
          for (const g of this.gens) if (g.phase === "on-load") { this.setState(g.acb, "open"); g.phase = "cooldown"; g.t = now; }
          set("grid");
        }
        break;
    }
  }
  private startGen(g: Gen, now: number) {
    if (["cranking", "running", "on-load"].includes(g.phase)) return;
    g.phase = "cranking";
    g.t = now;
    this.ctx.db.set(this.ctx.p(g.id, "run"), true);
  }
  private genStep(dt: number, now: number) {
    const { db } = this.ctx;
    for (const g of this.gens) {
      const p = (k: string) => this.ctx.p(g.id, k);
      switch (g.phase) {
        case "cranking": if (now - g.t > 3000) { g.phase = "running"; g.t = now; } break;
        case "running": db.set(p("sync"), now - g.t > 2500 + (g.id === ID.gen2 ? 1500 : 0)); break;
        case "cooldown": if (now - g.t > this.ms("tCooldown", this.timers.cooldownS)) { g.phase = "standby"; db.set(p("run"), false); db.set(p("sync"), false); } break;
      }
      if (g.phase === "standby" || g.phase === "stopped") db.set(p("sync"), false);
      db.set(p("status"), g.phase);
    }
  }

  async write(p: PointDef, v: Scalar, user: string): Promise<WriteResult> {
    const d = this.ctx.device(p.device);
    const { db } = this.ctx;
    if (p.key === "state" && ["acb", "mccb", "vcb"].includes(d.kind)) {
      const want = String(v) as "open" | "closed";
      if (want === "closed") {
        if (d.id === ID.acbI1 && this.closed(ID.acbI2)) return { ok: false, reason: "Interlock: ACB-I2 (generator incomer) is closed" };
        if (d.id === ID.acbI2 && this.closed(ID.acbI1)) return { ok: false, reason: "Interlock: ACB-I1 (transformer incomer) is closed" };
        if ((d.id === ID.acbG1 || d.id === ID.acbG2)) {
          const g = this.gens.find((x) => x.acb === d.id)!;
          if (!db.bool(this.ctx.p(g.id, "sync"))) return { ok: false, reason: "Generator not synchronised" };
          g.phase = "on-load";
        }
      } else if (d.id === ID.acbG1 || d.id === ID.acbG2) {
        const g = this.gens.find((x) => x.acb === d.id)!;
        if (g.phase === "on-load") { g.phase = "running"; g.t = this.ctx.clock.now(); }
      }
      await latency();
      this.setState(d.id, want);
      if (d.id === ID.acbI1 || d.id === ID.acbI2) db.set(this.ctx.p(d.id, "mode"), "manual");
      this.ctx.log("energy", `${d.tag} ${want === "closed" ? "CLOSED" : "OPENED"}`, user, "command");
      return { ok: true };
    }
    if (d.kind === "genset" && p.key === "run") {
      const g = this.gens.find((x) => x.id === d.id)!;
      if (v) {
        await latency();
        this.startGen(g, this.ctx.clock.now());
        this.ctx.log("energy", `${d.tag} start command`, user, "command");
        return { ok: true };
      }
      if (g.phase === "on-load" && this.closed(ID.acbI2) && this.gens.filter((x) => x.phase === "on-load").length === 1) return { ok: false, reason: "Interlock: generator is the only supply — transfer load first" };
      await latency();
      if (g.phase === "on-load") this.setState(g.acb, "open");
      g.phase = g.phase === "standby" ? "standby" : "cooldown";
      g.t = this.ctx.clock.now();
      this.ctx.log("energy", `${d.tag} stop command`, user, "command");
      return { ok: true };
    }
    if (d.kind === "genset" && p.key === "priority") {
      await latency();
      const other = this.gens.find((x) => x.id !== d.id)!;
      db.set(p.idx, String(v));
      db.set(this.ctx.p(other.id, "priority"), v === "active" ? "standby" : "active");
      this.ctx.log("energy", `${d.tag} priority → ${String(v)}`, user, "command");
      return { ok: true };
    }
    if (d.kind === "pfi" && p.key === "mode") { await latency(); db.set(p.idx, String(v)); return { ok: true }; }
    if (p.key === "mode" && d.kind === "acb") { await latency(); db.set(p.idx, String(v)); return { ok: true }; }
    return { ok: false, reason: "Point not controllable" };
  }

  // ---- scenarios ----
  gridOutage() {
    this.ctx.db.set(this.ctx.p(ID.grid, "status"), "outage");
    this.ctx.db.set(this.ctx.p(ID.acbI1, "mode"), "auto");
  }
  gridRestore() {
    this.ctx.db.set(this.ctx.p(ID.grid, "status"), "available");
  }
}
