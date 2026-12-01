import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildingDef, DevicesFile } from "@bms/shared";
import { buildRegistry, GENSET_FUEL } from "@bms/shared";
import { AlarmEngine, type AlarmRecord } from "../src/core/alarms";
import { CalcEngine, trend } from "../src/core/calc";
import { SimClock } from "../src/core/clock";
import { EventLog } from "../src/core/events";
import { alarmKpis } from "../src/core/kpi";
import { OutageLog } from "../src/core/outages";
import { TagDB } from "../src/core/tagdb";
import { Simulator } from "../src/sim";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = path.resolve(here, "../../../packages/shared/src/config");
const building = JSON.parse(fs.readFileSync(path.join(cfg, "building.json"), "utf8")) as BuildingDef;
const devicesFile = JSON.parse(fs.readFileSync(path.join(cfg, "devices.json"), "utf8")) as DevicesFile;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-23T05:00:00Z"));
});
afterEach(() => vi.useRealTimers());

function plant() {
  const reg = buildRegistry(devicesFile.devices);
  const clock = new SimClock(1);
  const db = new TagDB(reg, () => clock.now());
  const events = new EventLog(() => clock.now());
  const alarms = new AlarmEngine(reg, db, events, () => clock.now(), building);
  return { reg, clock, db, events, alarms };
}

describe("trend fit", () => {
  it("finds the slope of a straight line and rejects noise", () => {
    const line = Array.from({ length: 20 }, (_, i) => ({ t: i * 30_000, v: 80 - i * 0.25 })); // −0.5 %/min
    const tr = trend(line)!;
    expect(tr.slope).toBeCloseTo(-0.5, 5);
    expect(tr.r2).toBeCloseTo(1, 5);
    const noise = Array.from({ length: 20 }, (_, i) => ({ t: i * 30_000, v: 50 + (i % 2 ? 3 : -3) }));
    expect(trend(noise)!.r2).toBeLessThan(0.1);
  });
});

describe("forecast and autonomy points", () => {
  it("forecasts when a falling tank reaches low-low, and stays empty while it is not falling", () => {
    const p = plant();
    const calc = new CalcEngine(p.reg, p.db, () => Date.now());
    const lvl = "RF.BMW.WT.OHWT.level";
    for (let i = 0; i <= 12; i++) {
      p.db.set(lvl, 70 - i * 0.5); // −1 %/min, sampled every 30 s
      calc.tick();
      vi.advanceTimersByTime(30_000);
    }
    // 64 % now, 54 points above low-low at 1 %/min
    expect(p.db.get("RF.BMW.WT.OHWT.eta")).toBeGreaterThan(50);
    expect(p.db.get("RF.BMW.WT.OHWT.eta")).toBeLessThan(58);
    for (let i = 0; i <= 30; i++) {
      p.db.set(lvl, 64);
      calc.tick();
      vi.advanceTimersByTime(30_000);
    }
    expect(p.db.get("RF.BMW.WT.OHWT.eta")).toBeNull();
  });

  it("gives a genset's fuel in litres and hours, at the building's load while on standby", () => {
    const p = plant();
    const calc = new CalcEngine(p.reg, p.db, () => Date.now());
    p.db.set("SITE.GEN.EN.GEN1.fuel", 50);
    p.db.set("SITE.GEN.EN.GEN1.status", "standby");
    p.db.set("SITE.GEN.EN.GEN2.status", "standby");
    p.db.set("RF.LV.EN.EMI1.kw", 200);
    calc.tick();
    const litres = GENSET_FUEL.tankL / 2;
    expect(p.db.get("SITE.GEN.EN.GEN1.fuelL")).toBe(litres);
    const lph = GENSET_FUEL.idleLph + GENSET_FUEL.perKwLph * 100; // its half of 200 kW
    expect(p.db.get("SITE.GEN.EN.GEN1.autonomy")).toBeCloseTo(litres / lph, 1);
  });
});

describe("outage log", () => {
  it("records a WAPDA outage with its transfer time, retransfer and diesel", async () => {
    const p = plant();
    const sim = new Simulator(p.reg, p.db, p.clock, building, p.events, p.alarms);
    const log = new OutageLog(p.reg, p.db, () => p.clock.now());
    sim.init();
    const closed: string[] = [];
    log.onClosed((r) => closed.push(r.id));
    sim.runScenario("grid-outage", "admin");
    for (let i = 0; i < 2 * 40; i++) { await vi.advanceTimersByTimeAsync(500); sim.stepOnce(0.5); }
    expect(log.current?.transferS).toBeGreaterThan(5);
    expect(log.current?.transferS).toBeLessThan(20);
    expect(log.current?.gensets?.length).toBeGreaterThan(0);
    for (let i = 0; i < 2 * 240 && !closed.length; i++) { await vi.advanceTimersByTimeAsync(500); sim.stepOnce(0.5); }
    expect(closed).toHaveLength(1);
    const r = log.recent[0];
    expect(r.end).toBeGreaterThan(r.gridBackAt!);
    expect(r.retransferS).toBeGreaterThan(0);
    expect(r.fuelUsedL).toBeGreaterThanOrEqual(0);
  });
});

describe("alarm KPIs", () => {
  it("measures rate, floods, chattering, offenders and time to acknowledge", () => {
    const t0 = Date.parse("2026-11-23T00:00:00Z");
    const rec = (id: string, at: number, ackAfterS: number, priority: 1 | 2 | 3 | 4 = 3, count = 1): AlarmRecord => ({
      id, point: id.split(":")[0], device: "D", system: "hvac", floor: "GF", priority, message: id, value: 1, state: "ACK_ACTIVE",
      activeAt: at, ackAt: at + ackAfterS * 1000, rtnAt: at + 600_000, count, closedAt: at + 600_000,
    });
    const history: AlarmRecord[] = [
      // a flood: 12 alarms in one 10-minute window
      ...Array.from({ length: 12 }, (_, i) => rec(`F${i}:EQ:x`, t0 + 3600_000 + i * 20_000, 30)),
      // one alarm chattering: 3 activations inside 10 minutes
      rec("C:EQ:x", t0 + 7200_000, 10), rec("C:EQ:x", t0 + 7200_000 + 120_000, 10), rec("C:EQ:x", t0 + 7200_000 + 240_000, 10),
      rec("P1:EQ:x", t0 + 9000_000, 45, 1),
      { ...rec("M:EQ:x", t0 + 9000_000, 5), category: "maintenance" }, // not an operator alarm: ignored
    ];
    const k = alarmKpis(history, [], t0, t0 + 86400_000, t0 + 86400_000);
    expect(k.total).toBe(16);
    expect(k.floods.windows).toBe(1);
    expect(k.perTenMin.peak).toBe(12);
    expect(k.chattering.map((c) => c.id)).toEqual(["C:EQ:x"]);
    expect(k.top[0]).toMatchObject({ id: "C:EQ:x", activations: 3 });
    expect(k.ackSeconds.p1Median).toBe(45);
    expect(k.ackSeconds.p1Within60).toBe(100);
    expect(k.byPriority[1]).toBe(1);
  });
});

describe("forecast steps", () => {
  it("restarts the trend after a step instead of reading it as a fast fall", () => {
    const p = plant();
    const calc = new CalcEngine(p.reg, p.db, () => Date.now());
    const lvl = "RF.BMW.WT.OHWT.level";
    for (let i = 0; i < 10; i++) { p.db.set(lvl, 54 - i * 0.05); calc.tick(); vi.advanceTimersByTime(30_000); }
    // the scenario drops the tank by 20 points at once, then it drains at 1 %/min
    for (let i = 0; i <= 10; i++) { p.db.set(lvl, 33 - i * 0.5); calc.tick(); vi.advanceTimersByTime(30_000); }
    // 28 % now: 18 points above low-low at 1 %/min, not the minutes the step would suggest
    expect(p.db.get("RF.BMW.WT.OHWT.eta")).toBeGreaterThan(15);
    expect(p.db.get("RF.BMW.WT.OHWT.eta")).toBeLessThan(21);
  });
});

describe("feeder forecast", () => {
  it("forecasts full load on a steady rise, and ignores a step and noise", () => {
    const p = plant();
    const calc = new CalcEngine(p.reg, p.db, () => Date.now());
    const load = "RF.LV.EN.EMF02.load", eta = "RF.LV.EN.EMF02.eta";
    // rising 1 %/min from 60 % with small noise
    for (let i = 0; i <= 12; i++) { p.db.set(load, 60 + i * 0.5 + (i % 2 ? 0.2 : -0.2)); calc.tick(); vi.advanceTimersByTime(30_000); }
    expect(p.db.get(eta)).toBeGreaterThan(30);
    expect(p.db.get(eta)).toBeLessThan(40);
    // a scanner switches on: +25 % at once, then flat: a step, not a trend
    for (let i = 0; i <= 12; i++) { p.db.set(load, 91 + (i % 2 ? 0.3 : -0.3)); calc.tick(); vi.advanceTimersByTime(30_000); }
    expect(p.db.get(eta)).toBeNull();
  });
});
