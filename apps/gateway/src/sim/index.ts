import type { AtsTimers, BuildingDef, DeviceDef, PointDef, Registry, Scalar } from "@bms/shared";
import { ATS_TIMERS, SCENARIOS } from "@bms/shared";
import type { AlarmEngine } from "../core/alarms";
import type { SimClock } from "../core/clock";
import type { EventLog } from "../core/events";
import type { TagDB } from "../core/tagdb";
import { Automation } from "../core/automation";
import { SimCtx, type SimModule, type WriteResult } from "./context";
import { EnergySim } from "./energy";
import { FireSim } from "./fire";
import { HvacSim } from "./hvac";
import { LightingSim } from "./lighting";
import { OccupancySim } from "./occupancy";
import { PaSim } from "./pa";
import { WaterSim } from "./water";
import { WeatherSim } from "./weather";

/** The plant simulator: stands in for PLCs, BACnet panels, Modbus meters and vendor APIs. */
export class Simulator {
  readonly ctx: SimCtx;
  readonly weather: WeatherSim;
  readonly occ: OccupancySim;
  readonly hvac: HvacSim;
  readonly lighting: LightingSim;
  readonly energy: EnergySim;
  readonly fire: FireSim;
  readonly pa: PaSim;
  readonly water: WaterSim;
  readonly automation: Automation;
  private modules: SimModule[];
  private timer?: NodeJS.Timeout;
  private last = 0;
  private scenarioTimers: NodeJS.Timeout[] = [];
  scenario: string | null = null;

  constructor(reg: Registry, db: TagDB, readonly clock: SimClock, building: BuildingDef, events: EventLog, alarms: AlarmEngine, opts: { ats?: AtsTimers; automation?: Automation } = {}) {
    this.ctx = new SimCtx(reg, db, clock, building, events, alarms);
    this.weather = new WeatherSim(this.ctx);
    this.occ = new OccupancySim(this.ctx);
    this.hvac = new HvacSim(this.ctx, this.weather, this.occ);
    this.lighting = new LightingSim(this.ctx, this.weather, this.occ);
    this.water = new WaterSim(this.ctx, this.occ);
    this.energy = new EnergySim(this.ctx, this.weather, this.occ, this.hvac, this.lighting, opts.ats ?? ATS_TIMERS.demo);
    this.fire = new FireSim(this.ctx, this.hvac);
    this.pa = new PaSim(this.ctx);
    this.hvac.lightKw = (r) => this.lighting.roomKw(r);
    this.energy.roKw = () => this.water.roKw();
    this.energy.pumpKw = () => this.water.pumpKw();
    // cause & effect is the gateway's (core/automation.ts): it reads the plant's points and sends commands; on its own
    // (tests) the simulator gives it one that commands the simulated plant directly
    this.automation = opts.automation ?? new Automation({ reg, db, events, now: () => clock.now(), roomName: (r) => this.ctx.roomName(r) });
    if (!opts.automation) this.automation.bind({ write: (p, v, u) => this.write(p, v, u), action: (d, s, a, args, u) => this.action(d, s, a, args, u) }, true);
    // the simulated AHUs and exhaust fans are held by the fire interlock while a fire response is active
    this.automation.onFireZones = (zones) => this.hvac.setFireZones(zones);
    this.modules = [this.weather, this.occ, this.lighting, this.hvac, this.water, this.energy, this.fire, this.pa];
    // Consequential alarms (ISA-18.2 designed suppression): equipment that drops off line because its
    // supply feeder is dead (e.g. the few seconds of a generator transfer) must not flood the operator;
    // the root cause (WAPDA failure, breaker trip) is alarmed on its own. 60 s grace after restoration.
    const consequential: Record<string, (d: DeviceDef) => boolean> = {
      "HV-401": (d) => this.energy.recentlyDead(this.hvac.splitFeederOf(d), 60_000) || this.energy.recentlyDead("BUS", 60_000), // split AC comms lost
      "EN-221": () => this.energy.recentlyDead("BUS", 60_000), // low busbar voltage during a transfer
      "EN-341": (d) => this.ctx.db.str(this.ctx.p(d.id, "status")) === "cranking", // battery dip while cranking (controller inhibit)
      "HV-311": () => this.automation.runs.some((r) => r.rule === "CE-01" && r.active), // every AHU stops while the fire response runs
    };
    this.ctx.alarms.suppress = (p, def) => {
      const f = def.code ? consequential[def.code] : undefined;
      return f ? f(this.ctx.device(p.device)) : false;
    };
  }

  init() {
    this.weather.init();
    this.occ.init();
    this.lighting.init();
    this.hvac.init();
    this.water.init();
    this.energy.init();
    this.fire.init();
    this.pa.init();
  }

  start(tickMs: number) {
    this.last = this.clock.now();
    this.timer = setInterval(() => {
      const now = this.clock.now();
      const dt = Math.min(Math.max((now - this.last) / 1000, 0), 30 * Math.max(1, this.clock.speed / 60));
      this.last = now;
      const sub = Math.max(1, Math.ceil(dt / 5));
      for (let i = 0; i < sub; i++) for (const m of this.modules) m.step(dt / sub, now);
      this.ctx.alarms.tick();
    }, tickMs);
  }
  stop() {
    clearInterval(this.timer);
  }
  /** advance every module once (used by tests) */
  stepOnce(dt: number) {
    const now = this.clock.now();
    for (const m of this.modules) m.step(dt, now);
    this.ctx.alarms.tick();
  }

  moduleFor(d: DeviceDef): SimModule | undefined {
    switch (d.system) {
      case "fire": return this.fire;
      case "hvac": return this.hvac;
      case "lighting": return this.lighting;
      case "energy": return this.energy;
      case "pa": return this.pa;
      case "water": return this.water;
      default: return undefined;
    }
  }
  async write(p: PointDef, v: Scalar, user: string): Promise<WriteResult> {
    const d = this.ctx.device(p.device);
    const m = this.moduleFor(d);
    if (!m?.write) return { ok: false, reason: "Not writable" };
    return m.write(p, v, user);
  }
  async action(d: DeviceDef | undefined, system: string | undefined, action: string, args: Record<string, unknown>, user: string): Promise<WriteResult> {
    const sys = d?.system ?? system;
    const m: SimModule | undefined = sys === "fire" ? this.fire : sys === "hvac" ? this.hvac : sys === "lighting" ? this.lighting : sys === "pa" ? this.pa : sys === "water" ? this.water : sys === "energy" ? this.energy : undefined;
    if (!m?.action) return { ok: false, reason: "No such command" };
    return m.action(d, action, args, user);
  }

  // ------------- Scenario Director -------------
  private later(sec: number, fn: () => void) {
    this.scenarioTimers.push(setTimeout(fn, sec * 1000));
  }
  runScenario(id: string, user: string): WriteResult {
    const def = SCENARIOS.find((s) => s.id === id);
    if (!def && id !== "reset") return { ok: false, reason: "Unknown scenario" };
    const ev = (text: string) => this.ctx.events.add({ kind: "scenario", user, text });
    if (id === "reset") {
      this.resetAll();
      ev("Scenario director: all simulations reset to normal operation");
      return { ok: true };
    }
    this.scenario = id;
    ev(`Scenario started: ${def!.title}`);
    switch (id) {
      case "fire-emergency":
        this.fire.smoke("GF-EMR", { index: 0, rate: 0.16 });
        this.later(28, () => this.fire.smoke("GF-EMR", { index: 1, rate: 0.13 }));
        this.later(46, () => this.fire.callPoint("GF-COR6"));
        this.later(160, () => this.fire.clearSmoke("GF-EMR"));
        break;
      case "fire-dialysis":
        this.fire.smoke("FF-BAY3", { index: 0, rate: 0.15 });
        this.later(35, () => this.fire.smoke("FF-BAY3", { index: 1, rate: 0.12 }));
        this.later(160, () => this.fire.clearSmoke("FF-BAY3"));
        break;
      case "grid-outage":
        this.energy.gridOutage();
        this.later(120, () => { this.energy.gridRestore(); ev("WAPDA supply restored"); });
        break;
      case "imaging-overload":
        this.energy.overload = true;
        this.later(100, () => { this.energy.overload = false; });
        break;
      case "cu-trip": {
        // CU-04 trips: AHU-04 keeps blowing, uncooled; the bays it serves warm up and their sensors follow
        this.hvac.tripCu("RF.DKW.HV.CU04", true);
        for (const r of ["FF-BAY1", "FF-BAY2"]) { const room = this.hvac.rooms.get(r); if (room) room.T += 0.8; }
        this.later(420, () => { this.hvac.tripCu("RF.DKW.HV.CU04", false); ev("CU-04 reset by the HVAC technician"); });
        break;
      }
      case "isolation-loss": {
        this.hvac.tripFan("FF.ISO1.HV.EF07", true);
        this.later(240, () => { this.hvac.tripFan("FF.ISO1.HV.EF07", false); ev("Exhaust fan EF-07 restarted"); });
        break;
      }
      case "water-low":
        this.water.tripDuty();
        this.later(240, () => this.water.restore());
        break;
      case "code-blue":
        this.pa.broadcast(["PA-Z03"], "code-blue", { repeat: 3, by: user });
        break;
      case "night":
        this.clock.jumpTo(this.clock.todayAt(22, 30));
        break;
      case "day":
        this.clock.jumpTo(this.clock.todayAt(9, 30));
        break;
    }
    return { ok: true };
  }
  resetAll() {
    for (const t of this.scenarioTimers) clearTimeout(t);
    this.scenarioTimers = [];
    this.scenario = null;
    this.fire.fullReset();
    this.energy.gridRestore();
    this.energy.overload = false;
    this.water.restore();
    this.hvac.clearScenarioFaults();
    this.hvac.setFireZones([]);
    this.lighting.clearEmergency();
    this.automation.resetAll();
    this.clock.setSpeed(1);
    this.clock.jumpTo(Date.now());
  }
}
