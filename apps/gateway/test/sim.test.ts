import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildingDef, DevicesFile, UserInfo } from "@bms/shared";
import { buildRegistry } from "@bms/shared";
import { AlarmEngine } from "../src/core/alarms";
import { SimClock } from "../src/core/clock";
import { CommandService } from "../src/core/commands";
import { EventLog } from "../src/core/events";
import { TagDB } from "../src/core/tagdb";
import { SimulatorDriver } from "../src/drivers/sim-driver";
import { Simulator } from "../src/sim";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = path.resolve(here, "../../../packages/shared/src/config");
const building = JSON.parse(fs.readFileSync(path.join(cfg, "building.json"), "utf8")) as BuildingDef;
const devicesFile = JSON.parse(fs.readFileSync(path.join(cfg, "devices.json"), "utf8")) as DevicesFile;

function stack() {
  const reg = buildRegistry(devicesFile.devices);
  const clock = new SimClock(1);
  const db = new TagDB(reg, () => clock.now());
  const events = new EventLog(() => clock.now());
  const alarms = new AlarmEngine(reg, db, events, () => clock.now(), building);
  const sim = new Simulator(reg, db, clock, building, events, alarms);
  sim.init();
  const driver = new SimulatorDriver(sim, 500);
  const commands = new CommandService(reg, driver, events);
  /** advance simulated + timer time by `sec`, stepping the plant every 0.5 s */
  const run = async (sec: number) => {
    for (let i = 0; i < sec * 2; i++) {
      await vi.advanceTimersByTimeAsync(500);
      sim.stepOnce(0.5);
    }
  };
  return { reg, clock, db, events, alarms, sim, commands, run };
}
const op: UserInfo = { username: "operator", name: "Op", role: "operator" };
const sup: UserInfo = { username: "supervisor", name: "Sup", role: "supervisor" };
const viewer: UserInfo = { username: "viewer", name: "View", role: "viewer" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-23T05:00:00Z")); // 10:00 PKT, a weekday
});
afterEach(() => vi.useRealTimers());

describe("alarm engine (ISA-18.2 states)", () => {
  it("raises, returns to normal unacked, and clears on ack", async () => {
    const s = stack();
    const p = s.reg.pointById.get("SITE.WH1.WT.UGT1.level")!;
    s.db.set(p.idx, 15); // LO (20) active
    const id = [...s.alarms.active.keys()].find((k) => k.startsWith("SITE.WH1.WT.UGT1.level:LO:"))!;
    expect(s.alarms.active.get(id)?.state).toBe("UNACK_ACTIVE");
    s.db.set(p.idx, 20.6); // inside deadband (20 + 1) -> still active
    expect(s.alarms.active.get(id)?.state).toBe("UNACK_ACTIVE");
    s.db.set(p.idx, 30); // clear -> UNACK_RTN
    expect(s.alarms.active.get(id)?.state).toBe("UNACK_RTN");
    s.alarms.ack([id], "operator");
    expect(s.alarms.active.has(id)).toBe(false);
    expect(s.alarms.history.at(-1)?.ackBy).toBe("operator");
  });
});

describe("HVAC plant (tender drawings)", () => {
  const A1 = "GF.AHU1.HV.AHU01", A3 = "GF.AHU2.HV.AHU03", A4 = "RF.AHU3.HV.AHU04", A5 = "RF.AHU3.HV.AHU05";
  // the HVAC model alone, 5 s at a time, on its own advancing clock
  const clocks = new WeakMap<object, number>();
  const steps = (s: ReturnType<typeof stack>, sec: number) => {
    let t = clocks.get(s) ?? s.clock.now();
    for (let i = 0; i < sec / 5; i++) { t += 5000; s.sim.hvac.step(5, t); }
    clocks.set(s, t);
  };
  it("an AHU cools its rooms towards the return air set point through its condensing unit", () => {
    const s = stack();
    s.db.set(`${A1}.sp`, 22);
    for (const r of s.sim.hvac.ahus.find((a) => a.d.id === A1)!.rooms) r.T = 27;
    steps(s, 600);
    // warm rooms: the controller drives the supply air down and the condensing unit runs
    expect(s.db.num(`${A1}.sat`)).toBeLessThan(s.db.num(`${A1}.rat`) - 3);
    expect(s.db.str(`${A1}.cool`)).toBe("cooling");
    expect(s.db.str("RF.DKW.HV.CU01.status")).toBe("run");
    expect(s.db.num("RF.DKW.HV.CU01.kw")).toBeGreaterThan(1);
    expect(s.db.str(`${A1}.flow`)).toBe("proven");
    expect(s.db.num(`${A1}.pr`)).toBeGreaterThan(150);
    steps(s, 3000);
    const rat = s.db.num(`${A1}.rat`);
    expect(rat).toBeLessThan(23.5);
    expect(rat).toBeGreaterThan(20);
  });
  it("a condensing unit trip leaves the AHU blowing warm air (no cooling); AHU-03 changes over to its standby unit", () => {
    const s = stack();
    // a demand for cooling on both (low set points)
    s.db.set(`${A4}.sp`, 19);
    s.db.set(`${A3}.sp`, 19);
    steps(s, 600);
    s.sim.hvac.tripCu("RF.DKW.HV.CU04", true);
    s.sim.hvac.tripCu("RF.DKW.HV.CU03A", true);
    steps(s, 600);
    expect(s.db.str("RF.DKW.HV.CU04.status")).toBe("fault");
    expect(s.db.str(`${A4}.cool`)).toBe("no-cooling");
    expect(s.db.num(`${A4}.sat`)).toBeGreaterThan(s.db.num(`${A4}.rat`) - 1.5);
    expect(s.db.str(`${A3}.duty`)).toBe("CU-03B");
    expect(s.db.str("RF.DKW.HV.CU03B.status")).toMatch(/run|standby/);
    expect(s.db.str(`${A3}.cool`)).not.toBe("no-cooling");
    s.sim.hvac.clearScenarioFaults();
    steps(s, 30);
    expect(s.db.str("RF.DKW.HV.CU04.status")).not.toBe("fault");
  });
  it("AHU-03 heats with its electric heater when the radiology rooms are below set point", () => {
    const s = stack();
    s.db.set(`${A3}.sp`, 26);
    for (const r of s.sim.hvac.ahus.find((a) => a.d.id === A3)!.rooms) r.T = 20;
    steps(s, 300);
    expect(s.db.num(`${A3}.heater`)).toBeGreaterThan(0);
    expect(s.db.num(`${A3}.kw`)).toBeGreaterThan(2);
  });
  it("EF-07 follows AHU-05 (interlock); its trip loses the isolation rooms' negative pressure; the CAV boxes follow AHU-05", () => {
    const s = stack();
    steps(s, 60);
    expect(s.db.str("FF.ISO1.HV.EF07.status")).toBe("run");
    expect(s.db.str("FF.ISO1.HV.CAV01.status")).toBe("ok");
    s.db.set(`${A5}.on`, false);
    steps(s, 60);
    expect(s.db.str("FF.ISO1.HV.EF07.status")).toBe("off");
    expect(s.db.str("FF.ISO1.HV.CAV01.status")).toBe("off");
    expect(s.db.num("FF.ISO1.HV.CAV01.flow")).toBeLessThan(10);
    s.db.set(`${A5}.on`, true);
    steps(s, 60);
    expect(s.db.str("FF.ISO1.HV.EF07.status")).toBe("run");
    expect(s.db.num("FF.ISO1.HV.CAV01.flow")).toBeGreaterThan(80);
    s.sim.hvac.tripFan("FF.ISO1.HV.EF07", true);
    steps(s, 120);
    expect(s.db.str("FF.ISO1.HV.EF07.status")).toBe("trip");
    expect(s.db.str("FF.ISO1.HV.RPM01.fan")).toBe("fault");
    expect(s.db.num("FF.ISO1.HV.RPM01.pa")).toBeGreaterThan(-2.5);
    expect([...s.alarms.active.values()].filter((a) => a.code === "HV-122")).toHaveLength(1); // one fan, one alarm
  });
});

describe("fire alarm cause & effect", () => {
  it("smoke → panel FIRE → AHU stop, PA Code Red, escape lighting; reset restores", async () => {
    const s = stack();
    s.sim.runScenario("fire-emergency", "admin");
    await s.run(60);
    expect(s.db.str("GF.SEC.FA.FACP.status")).toBe("fire");
    expect(s.db.bool("GF.SEC.FA.FACP.sounders")).toBe(true);
    const run = s.sim.automation.runs.find((r) => r.rule === "CE-01")!;
    expect(run.zone).toBe("GF-E");
    expect(run.steps.every((x) => x.status === "done")).toBe(true);
    // the fire interlock stops every AHU and exhaust fan, not only the zone's
    for (const a of ["GF.AHU1.HV.AHU01", "GF.AHU2.HV.AHU02", "RF.AHU3.HV.AHU05"]) expect(s.db.str(`${a}.status`)).toBe("fire-stop");
    expect(s.db.str("FF.MPT.HV.EF05.status")).toBe("off");
    expect(s.db.bool("GF.ELSE.HV.AC06.on")).toBe(false); // the fire zone's split AC
    expect(s.db.str("GF.ZONE.PA.Z03.state")).toBe("alert");
    expect([...s.alarms.active.values()].some((a) => a.priority === 1 && a.system === "fire")).toBe(true);
    // reset refused while smoke still present
    const r1 = await s.commands.handle({ id: "1", op: "action", device: "GF.SEC.FA.FACP", action: "reset" }, sup);
    expect(r1.status).toBe("rejected"); // SBO required
    const sel = await s.commands.handle({ id: "2", op: "select", device: "GF.SEC.FA.FACP", action: "reset" }, sup);
    const pr = s.commands.handle({ id: "3", op: "action", device: "GF.SEC.FA.FACP", action: "reset", sbo: sel.sbo }, sup);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await pr).status).toBe("failed");
    // smoke clears, then reset succeeds
    s.sim.fire.clearSmoke();
    await s.run(150);
    const sel2 = await s.commands.handle({ id: "4", op: "select", device: "GF.SEC.FA.FACP", action: "reset" }, sup);
    const pr2 = s.commands.handle({ id: "5", op: "action", device: "GF.SEC.FA.FACP", action: "reset", sbo: sel2.sbo }, sup);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await pr2).status).toBe("confirmed");
    await s.run(5);
    expect(s.db.str("GF.SEC.FA.FACP.status")).not.toBe("fire");
    expect(s.db.str("GF.AHU2.HV.AHU02.status")).toBe("run");
    expect(s.db.str("FF.MPT.HV.EF05.status")).toBe("run");
    expect(s.db.bool("GF.ELSE.HV.AC06.on")).toBe(true);
  });
});

describe("command pipeline", () => {
  it("enforces RBAC and select-before-operate", async () => {
    const s = stack();
    const sp = "GF.IT.HV.AC03.sp";
    expect((await s.commands.handle({ id: "a", op: "write", point: sp, value: 23 }, viewer)).status).toBe("rejected");
    const w = s.commands.handle({ id: "b", op: "write", point: sp, value: 23 }, op);
    await vi.advanceTimersByTimeAsync(1500);
    expect((await w).status).toBe("confirmed");
    expect(s.db.num(sp)).toBe(23);
    // breaker needs supervisor + SBO
    expect((await s.commands.handle({ id: "c", op: "write", point: "RF.LV.EN.F12.state", value: "open" }, op)).status).toBe("rejected");
    expect((await s.commands.handle({ id: "d", op: "write", point: "RF.LV.EN.F12.state", value: "open" }, sup)).status).toBe("rejected");
    const sel = await s.commands.handle({ id: "e", op: "select", point: "RF.LV.EN.F12.state" }, sup);
    expect(sel.status).toBe("selected");
    const w2 = s.commands.handle({ id: "f", op: "write", point: "RF.LV.EN.F12.state", value: "open", sbo: sel.sbo }, sup);
    await vi.advanceTimersByTimeAsync(1500);
    expect((await w2).status).toBe("confirmed");
    expect(s.db.str("RF.LV.EN.F12.state")).toBe("open");
  });
});

describe("standby power (ATS)", () => {
  it("transfers to generators on WAPDA failure and enforces the incomer interlock", async () => {
    const s = stack();
    s.sim.runScenario("grid-outage", "admin");
    await s.run(25);
    expect(s.db.str("RF.LV.EN.ACBI1.state")).toBe("open");
    expect(s.db.str("RF.LV.EN.ACBI2.state")).toBe("closed");
    expect(s.db.str("SITE.GEN.EN.GEN1.status")).toBe("on-load");
    expect(s.db.bool("RF.LV.EN.BUSLV.live")).toBe(true);
    expect(s.db.num("RF.LV.EN.EMI2.kw")).toBeGreaterThan(50);
    const sel = await s.commands.handle({ id: "g", op: "select", point: "RF.LV.EN.ACBI1.state" }, sup);
    const w = s.commands.handle({ id: "h", op: "write", point: "RF.LV.EN.ACBI1.state", value: "closed", sbo: sel.sbo }, sup);
    await vi.advanceTimersByTimeAsync(1500);
    const r = await w;
    expect(r.status).toBe("failed");
    expect(r.reason).toMatch(/Interlock/);
  });
});

describe("alarm rationalisation by room criticality", () => {
  it("raises HVAC faults in patient and equipment rooms, lamp failures only in patient rooms, and says why", () => {
    const reg = buildRegistry(devicesFile.devices);
    const def = (kind: string, room: string, key: string, code: string) => {
      const d = reg.devices.find((x) => x.kind === kind && x.room === room)!;
      return reg.pointById.get(`${d.id}.${key}`)!.alarms!.find((a) => a.code === code)!;
    };
    expect(def("split", "GF-IT", "status", "HV-301")).toMatchObject({ priority: 2, base: 3, why: "Equipment-critical room" });
    expect(def("split", "RF-BMS", "status", "HV-401")).toMatchObject({ priority: 3, base: 4 });
    expect(def("split", "GF-IT", "rt", "HV-201").priority).toBe(2);
    // the isolation exhaust fan keeps the isolation code and priority; other fans trip at P3
    expect(def("ef", "FF-ISO1", "status", "HV-122")).toMatchObject({ priority: 2 });
    expect(def("ef", "GF-PTL", "status", "HV-231")).toMatchObject({ priority: 3 });
    // the room pressure monitor no longer alarms the fan itself (one fault, one alarm)
    expect(reg.pointById.get("FF.ISO1.HV.RPM01.fan")!.alarms).toBeUndefined();
    expect(def("env", "FF-BAY2", "temp", "HV-131")).toMatchObject({ priority: 2, limit: 25 });
    expect(def("env", "GF-CT", "temp", "HV-131")).toMatchObject({ limit: 24 });
    expect(def("dp", "FF-ISO1", "pa", "HV-121")).toMatchObject({ priority: 2, limit: -2.5, onDelay: 30 });
    expect(def("fixture", "GF-RES", "fail", "LT-401")).toMatchObject({ priority: 3, base: 4 });
    expect(def("fixture", "GF-IT", "fail", "LT-401").priority).toBe(4);
  });
});

describe("HVAC schedules", () => {
  it("set AHU-01 back at night and return it in the morning; the Emergency's AHU-02 keeps its set point", async () => {
    const s = stack();
    const sp2 = s.db.num("GF.AHU2.HV.AHU02.sp");
    s.clock.jumpTo(s.clock.todayAt(20, 59, Date.parse("2026-11-23T05:00:00Z")) + 30_000);
    await s.run(60);
    expect(s.db.num("GF.AHU1.HV.AHU01.sp")).toBe(26);
    expect(s.db.num("GF.AHU2.HV.AHU02.sp")).toBe(sp2);
    expect(s.db.bool("GF.AHU1.HV.AHU01.on")).toBe(true);
    s.clock.jumpTo(s.clock.todayAt(6, 59, Date.parse("2026-11-24T05:00:00Z")) + 30_000);
    await s.run(60);
    expect(s.db.num("GF.AHU1.HV.AHU01.sp")).toBe(24);
  });
});
