import type { DeviceDef, PointDef, Scalar } from "@bms/shared";
import { clamp, hashStr, noise1 } from "../core/rng";
import { latency, type SimCtx, type SimModule, type WriteResult } from "./context";
import type { OccupancySim } from "./occupancy";

const ID = {
  ugt1: "SITE.WH1.WT.UGT1", ugt2: "SITE.WH2.WT.UGT2", oh: "RF.BMW.WT.OHWT",
  p1: "SITE.PMP.WT.P01", p2: "SITE.PMP.WT.P02", v1: "SITE.PMP.WT.V01", v2: "RF.BMW.WT.V02", v3: "SITE.PMP.WT.V03",
  fm1: "RF.BMW.WT.FM01", fm2: "SITE.PMP.WT.FM02", pt: "RF.BMW.WT.PT01", ro: "FF.RO.WT.RO01",
};
const PUMP_LPM = 190;

export class WaterSim implements SimModule {
  name = "water" as const;
  private vol = new Map<string, number>();
  private cap = new Map<string, number>();
  private pumps: { id: string; tripped: boolean }[] = [];
  private day = -1;
  drainBoost = 1;
  constructor(private ctx: SimCtx, private occ: OccupancySim) {}

  init() {
    const { db } = this.ctx;
    for (const id of [ID.ugt1, ID.ugt2, ID.oh]) {
      const c = Number((this.ctx.device(id).meta as { capacity: number }).capacity);
      this.cap.set(id, c);
      this.vol.set(id, c * (id === ID.oh ? 0.74 : id === ID.ugt1 ? 0.66 : 0.71));
    }
    this.pumps = [{ id: ID.p1, tripped: false }, { id: ID.p2, tripped: false }];
    for (const p of this.pumps) {
      db.set(this.ctx.p(p.id, "mode"), "auto");
      db.set(this.ctx.p(p.id, "run"), false);
      db.set(this.ctx.p(p.id, "hours"), p.id === ID.p1 ? 6120 : 2210);
    }
    db.set(this.ctx.p(ID.v1, "open"), true);
    db.set(this.ctx.p(ID.v2, "open"), true);
    db.set(this.ctx.p(ID.v3, "open"), false);
    db.set(this.ctx.p(ID.fm1, "total"), 18432.6);
    db.set(this.ctx.p(ID.fm2, "total"), 19110.2);
    this.day = new Date(this.ctx.clock.now() + 5 * 3600_000).getUTCDate();
    db.set(this.ctx.p(ID.fm1, "today"), Math.round(this.ctx.clock.hourOfDay() * 1450));
    db.set(this.ctx.p(ID.fm2, "today"), Math.round(this.ctx.clock.hourOfDay() * 1300));
    this.step(0.5, this.ctx.clock.now());
  }

  private demandLpm(now: number) {
    const h = this.ctx.clock.hourOfDay(now);
    const act = this.occ.activity();
    const peak = (h >= 7 && h < 10) || (h >= 12 && h < 14) ? 1.4 : 1;
    return (8 + 34 * act * peak) * (1 + noise1(hashStr("water"), now / 300_000) * 0.15) * this.drainBoost;
  }

  step(dt: number, now: number) {
    const { db } = this.ctx;
    const minutes = dt / 60;
    const d = new Date(now + 5 * 3600_000).getUTCDate();
    if (d !== this.day) { this.day = d; db.set(this.ctx.p(ID.fm1, "today"), 0); db.set(this.ctx.p(ID.fm2, "today"), 0); }
    const h = this.ctx.clock.hourOfDay(now);
    const pct = (id: string) => (this.vol.get(id)! / this.cap.get(id)!) * 100;
    // RO plant for dialysis
    const wd = this.ctx.clock.weekday(now);
    const roRun = wd >= 1 && wd <= 6 && h >= 6.5 && h < 22;
    const roFlush = roRun && Math.floor(now / 60_000) % 45 === 0;
    const roStatus = roFlush ? "flush" : roRun ? "running" : "standby";
    db.set(this.ctx.p(ID.ro, "status"), roStatus);
    db.set(this.ctx.p(ID.ro, "permeate"), roRun ? Math.round(1750 + noise1(hashStr("ro"), now / 120_000) * 120) : 0);
    db.set(this.ctx.p(ID.ro, "cond"), +(roRun ? 8.5 + noise1(hashStr("roc"), now / 600_000) * 2.2 : 4.1).toFixed(1));
    const roLpm = roRun ? 1750 / 60 / 0.65 : 0; // feed water incl. reject
    // demand from overhead tank
    const supplyOpen = db.bool(this.ctx.p(ID.v2, "open"));
    const demand = supplyOpen ? this.demandLpm(now) + roLpm * 0.4 : 0;
    const irrigation = db.bool(this.ctx.p(ID.v3, "open")) ? 38 : 0;
    // pump control
    const oh = pct(ID.oh);
    const ugLow = pct(ID.ugt1) < 10 && pct(ID.ugt2) < 10;
    const duty = this.pumps[0];
    for (const p of this.pumps) {
      const mode = db.str(this.ctx.p(p.id, "mode"));
      let run = db.bool(this.ctx.p(p.id, "run"));
      if (mode === "auto") {
        const isDuty = p === duty;
        const dutyOk = !this.pumps[0].tripped && db.str(this.ctx.p(ID.p1, "mode")) === "auto";
        const shouldRunGroup = oh < 40 || (run && oh < 92);
        run = shouldRunGroup && (isDuty ? !p.tripped : !dutyOk && !p.tripped);
      }
      if (p.tripped || ugLow || !this.ctx.power.feederLive("RF.LV.EN.F12")) run = false;
      db.set(this.ctx.p(p.id, "run"), run);
      db.set(this.ctx.p(p.id, "status"), p.tripped ? "tripped" : run ? "running" : "stopped");
      db.set(this.ctx.p(p.id, "kw"), run ? +(5.2 + noise1(hashStr(p.id), now / 30_000) * 0.2).toFixed(1) : 0);
      db.set(this.ctx.p(p.id, "flow"), run ? Math.round(PUMP_LPM + noise1(hashStr(p.id) + 1, now / 20_000) * 8) : 0);
      if (run) db.set(this.ctx.p(p.id, "hours"), db.num(this.ctx.p(p.id, "hours")) + dt / 3600);
    }
    const pumped = this.pumps.reduce((a, p) => a + (db.bool(this.ctx.p(p.id, "run")) ? PUMP_LPM : 0), 0);
    // municipal supply hours
    const muni = db.bool(this.ctx.p(ID.v1, "open")) && ((h >= 6 && h < 10) || (h >= 17 && h < 20)) ? 115 : 0;
    // mass balance
    const move = (id: string, lpm: number) => this.vol.set(id, clamp(this.vol.get(id)! + lpm * minutes, 0, this.cap.get(id)! * 1.12));
    move(ID.oh, pumped - demand);
    move(ID.ugt1, muni / 2 - pumped / 2 - irrigation / 2);
    move(ID.ugt2, muni / 2 - pumped / 2 - irrigation / 2);
    for (const id of [ID.ugt1, ID.ugt2, ID.oh]) {
      const lvl = pct(id);
      db.set(this.ctx.p(id, "level"), +lvl.toFixed(1));
      db.set(this.ctx.p(id, "vol"), Math.round(this.vol.get(id)!));
      db.set(this.ctx.p(id, "lshh"), lvl >= 108);
      db.set(this.ctx.p(id, "lsll"), lvl <= 10);
      db.set(this.ctx.p(id, "inflow"), Math.round(id === ID.oh ? pumped : muni / 2));
      db.set(this.ctx.p(id, "outflow"), Math.round(id === ID.oh ? demand : pumped / 2 + irrigation / 2));
    }
    db.set(this.ctx.p(ID.v1, "status"), db.bool(this.ctx.p(ID.v1, "open")) ? "open" : "closed");
    db.set(this.ctx.p(ID.v2, "status"), supplyOpen ? "open" : "closed");
    db.set(this.ctx.p(ID.v3, "status"), irrigation ? "open" : "closed");
    db.set(this.ctx.p(ID.fm1, "flow"), Math.round(demand));
    db.set(this.ctx.p(ID.fm1, "today"), db.num(this.ctx.p(ID.fm1, "today")) + demand * minutes);
    db.set(this.ctx.p(ID.fm1, "total"), db.num(this.ctx.p(ID.fm1, "total")) + (demand * minutes) / 1000);
    db.set(this.ctx.p(ID.fm2, "flow"), Math.round(muni));
    db.set(this.ctx.p(ID.fm2, "today"), db.num(this.ctx.p(ID.fm2, "today")) + muni * minutes);
    db.set(this.ctx.p(ID.fm2, "total"), db.num(this.ctx.p(ID.fm2, "total")) + (muni * minutes) / 1000);
    db.set(this.ctx.p(ID.pt, "bar"), +(supplyOpen ? 1.25 + oh * 0.011 + noise1(hashStr("pt"), now / 15_000) * 0.04 - demand * 0.002 : 0).toFixed(2));
  }

  pumpKw() {
    return this.pumps.reduce((a, p) => a + this.ctx.db.num(this.ctx.p(p.id, "kw")), 0);
  }
  roKw() {
    const st = this.ctx.db.str(this.ctx.p(ID.ro, "status"));
    return st === "running" ? 6.4 : st === "flush" ? 7.2 : 0.7;
  }

  async write(p: PointDef, v: Scalar, user: string): Promise<WriteResult> {
    const d = this.ctx.device(p.device);
    if (d.kind === "pump" && p.key === "run") {
      const pump = this.pumps.find((x) => x.id === d.id)!;
      if (pump.tripped && v) return { ok: false, reason: "Pump is tripped — reset the overload first" };
      await latency();
      this.ctx.db.set(this.ctx.p(d.id, "mode"), "manual");
      this.ctx.db.set(p.idx, Boolean(v));
      this.ctx.log("water", `${d.tag} ${v ? "started" : "stopped"} (manual)`, user, "command");
      return { ok: true };
    }
    await latency();
    this.ctx.db.set(p.idx, v);
    this.ctx.log("water", `${d.tag} ${p.name} → ${String(v)}`, user, "command");
    return { ok: true };
  }

  async action(d: DeviceDef | undefined, action: string, _args: Record<string, unknown>, user: string): Promise<WriteResult> {
    if (action === "resetTrip" && d) {
      const pump = this.pumps.find((x) => x.id === d.id);
      if (!pump) return { ok: false, reason: "Not a pump" };
      await latency();
      pump.tripped = false;
      this.ctx.log("water", `${d.tag} overload reset`, user, "command");
      return { ok: true };
    }
    return { ok: false, reason: "Unknown command" };
  }

  // scenarios
  tripDuty() {
    this.pumps[0].tripped = true;
    this.ctx.db.set(this.ctx.p(ID.p2, "mode"), "manual");
    this.ctx.db.set(this.ctx.p(ID.p2, "run"), false);
    this.drainBoost = 9;
    this.vol.set(ID.oh, this.cap.get(ID.oh)! * 0.34);
  }
  restore() {
    this.pumps.forEach((p) => { p.tripped = false; });
    this.ctx.db.set(this.ctx.p(ID.p1, "mode"), "auto");
    this.ctx.db.set(this.ctx.p(ID.p2, "mode"), "auto");
    this.drainBoost = 1;
  }
}
