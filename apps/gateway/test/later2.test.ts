import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildingDef, DevicesFile, OnCallRoster } from "@bms/shared";
import { ATS_TIMERS, buildRegistry, CLINICAL_BANDS, clinicalBand, EXAMPLE_ROSTER, previousShift, shiftAt } from "@bms/shared";
import { AlarmEngine } from "../src/core/alarms";
import { SimClock } from "../src/core/clock";
import { EventLog } from "../src/core/events";
import { TagDB } from "../src/core/tagdb";
import { Simulator } from "../src/sim";
import { WorkOrderBook } from "../src/core/workorders";
import { IncidentManager } from "../src/core/incidents";
import { OutageLog } from "../src/core/outages";
import { buildHandover, ShiftBook } from "../src/core/shifts";
import { EscalationEngine, loadRoster, outboxOnly } from "../src/core/escalation";
import { BenchLog } from "../src/core/bench";
import { SystemMonitor } from "../src/core/monitor";
import { sntp } from "../src/core/ntp";
import { HistoryStore } from "../src/core/store";
import { exerciseStore } from "./helpers/store-checks";
import { History } from "../src/core/history";
import { keyOk, readRole, writeRole } from "../src/core/replica";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = path.resolve(here, "../../../packages/shared/src/config");
const building = JSON.parse(fs.readFileSync(path.join(cfg, "building.json"), "utf8")) as BuildingDef;
const devicesFile = JSON.parse(fs.readFileSync(path.join(cfg, "devices.json"), "utf8")) as DevicesFile;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-23T05:00:00Z")); // 10:00 PKT, a weekday
});
afterEach(() => vi.useRealTimers());

function plant() {
  const reg = buildRegistry(devicesFile.devices);
  const clock = new SimClock(1);
  const db = new TagDB(reg, () => clock.now());
  const events = new EventLog(() => clock.now());
  const alarms = new AlarmEngine(reg, db, events, () => clock.now(), building);
  const sim = new Simulator(reg, db, clock, building, events, alarms);
  sim.init();
  const run = async (sec: number) => {
    for (let i = 0; i < sec * 2; i++) {
      await vi.advanceTimersByTimeAsync(500);
      sim.stepOnce(0.5);
      alarms.tick();
    }
  };
  const byCode = (code: string, device?: string) => [...alarms.active.values()].find((a) => a.code === code && (!device || a.device === device));
  return { reg, clock, db, events, alarms, sim, run, byCode };
}

describe("clinical room conditions (F10)", () => {
  it("holds every clinical room inside its band in normal operation, without alarms", async () => {
    const p = plant();
    await p.run(360);
    const sensors = p.reg.devices.filter((d) => d.kind === "env");
    expect(sensors.length).toBe(15);
    for (const d of sensors) {
      const b = CLINICAL_BANDS[clinicalBand(d.room)!];
      const t = p.db.num(`${d.id}.temp`), rh = p.db.num(`${d.id}.rh`);
      expect(t, `${d.room} temperature`).toBeGreaterThanOrEqual(b.temp[0]);
      expect(t, `${d.room} temperature`).toBeLessThanOrEqual(b.temp[1]);
      expect(rh, `${d.room} humidity`).toBeGreaterThanOrEqual(b.rh[0]);
      expect(rh, `${d.room} humidity`).toBeLessThanOrEqual(b.rh[1]);
    }
    for (const code of ["HV-121", "HV-122", "HV-131", "HV-132", "HV-133", "HV-134"]) expect(p.byCode(code), code).toBeUndefined();
    expect(p.db.num("FF.ISO1.HV.RPM01.pa")).toBeLessThan(-5);
  });

  it("raises a fan fault at once and lost negative pressure after 30 s, and clears when the fan restarts", async () => {
    const p = plant();
    await p.run(20);
    p.sim.runScenario("isolation-loss", "admin");
    await p.run(5);
    // EF-07 extracts from both isolation rooms: its trip is the one fan alarm, and both rooms lose pressure
    expect(p.byCode("HV-122", "FF.ISO1.HV.EF07")?.priority).toBe(2);
    expect(p.byCode("HV-121")).toBeUndefined(); // the pressure is rising, the on-delay is running
    await p.run(60);
    expect(p.db.num("FF.ISO1.HV.RPM01.pa")).toBeGreaterThan(-2.5);
    expect(p.byCode("HV-121", "FF.ISO1.HV.RPM01")?.state).toBe("UNACK_ACTIVE");
    expect(p.byCode("HV-121", "FF.ISO2.HV.RPM01")?.state).toBe("UNACK_ACTIVE");
    p.sim.hvac.tripFan("FF.ISO1.HV.EF07", false);
    await p.run(90);
    expect(p.db.num("FF.ISO1.HV.RPM01.pa")).toBeLessThan(-6);
    expect(p.byCode("HV-121", "FF.ISO1.HV.RPM01")?.state).toBe("UNACK_RTN");
  });

  it("lets a room drift out of band when its AHU is switched off", async () => {
    const p = plant();
    const room = p.sim.hvac.rooms.get("GF-CT")!;
    p.db.set("GF.AHU2.HV.AHU03.on", false); // AHU-03 supplies the radiology rooms
    room.T = 25.2; // the scanner has warmed the room past its 24 °C limit
    await p.run(200);
    expect(p.byCode("HV-131", "GF.CT.HV.RTS01")).toBeUndefined(); // the 5-minute on-delay is still running
    await p.run(220);
    expect(p.db.num("GF.CT.HV.RTS01.temp")).toBeGreaterThan(24);
    expect(p.byCode("HV-131", "GF.CT.HV.RTS01")?.priority).toBe(2);
  });
});

describe("work orders (F7)", () => {
  const book = () => {
    const reg = buildRegistry(devicesFile.devices);
    const events = new EventLog(() => Date.now());
    return { reg, events, wo: new WorkOrderBook(reg, events, () => Date.now(), (r) => r) };
  };

  it("runs the lifecycle with who and when, and refuses what is not allowed", () => {
    const b = book();
    const ahu = b.reg.deviceById.get("GF.AHU2.HV.AHU02")!;
    const w = b.wo.create({ title: "Replace AHU-02 filter", priority: 3, system: "hvac", device: ahu.id, source: "manual", note: "Filter at 238 Pa" }, "operator");
    expect(w).toMatchObject({ id: "WO-0001", status: "open", team: "HVAC", room: ahu.room, floor: ahu.floor });
    expect(w.due - w.createdAt).toBe(72 * 3600_000);
    expect(b.wo.update(w.id, { status: "in-progress", assignee: "M. Aslam" }, "operator", false)).toMatchObject({ ok: true });
    expect(w.startedAt).toBeDefined();
    expect(b.wo.update(w.id, { status: "cancelled" }, "operator", false)).toMatchObject({ ok: false, code: 403 });
    expect(b.wo.update(w.id, { status: "on-hold", note: "Waiting for the filter" }, "operator", false)).toMatchObject({ ok: true });
    vi.advanceTimersByTime(3600_000);
    expect(b.wo.update(w.id, { status: "done", note: "Filter replaced, 120 Pa" }, "operator", false)).toMatchObject({ ok: true });
    expect(b.wo.list()).toHaveLength(0);
    expect(b.wo.closed[0]).toMatchObject({ id: "WO-0001", status: "done", closedBy: "operator", assignee: "M. Aslam" });
    expect(b.wo.update(w.id, { status: "in-progress" }, "supervisor", true)).toMatchObject({ ok: false, code: 409 });
    expect(b.wo.update(w.id, { status: "open", note: "Still dirty" }, "supervisor", true)).toMatchObject({ ok: true });
    expect(b.wo.list().map((x) => x.id)).toEqual(["WO-0001"]);
    expect(b.wo.closed).toHaveLength(0);
    expect(w.log.map((e) => e.kind)).toEqual(["created", "status", "assign", "status", "status", "status"]);
    expect(b.events.recent().some((e) => e.text.startsWith("Work order WO-0001 done"))).toBe(true);
  });

  it("keeps one order per insight, notes when the fault clears, and survives a restart", () => {
    const b = book();
    const unit = b.reg.devices.find((d) => d.kind === "split" && d.room === "GF-IT")!;
    const a = b.wo.create({ title: "Inefficient running", priority: 3, system: "hvac", device: unit.id, source: "insight", ref: `${unit.id}|Inefficient running` }, "operator");
    expect(b.wo.openFor(`${unit.id}|Inefficient running`)).toBe(a);
    b.wo.cleared(a.id, "Fault cleared");
    expect(a.clearedAt).toBeDefined();
    const done = b.wo.create({ title: "Lamp", priority: 4, system: "lighting", source: "manual" }, "operator");
    b.wo.update(done.id, { status: "done" }, "operator", false);
    // restart: open orders from the state file, closed ones from the journal, legacy numbers carried over
    const legacy = { id: "x:EQ:true", point: "x", device: unit.id, system: "hvac", floor: "GF", priority: 4, message: "Filter", value: true, state: "ACK_ACTIVE", activeAt: Date.now(), count: 1, category: "maintenance", wo: "WO-0007" } as const;
    const r = book();
    r.wo.restore(b.wo.save(), [{ ...done, status: "in-progress" }, done], [legacy], 1);
    expect(r.wo.list().map((x) => x.id).sort()).toEqual(["WO-0001", "WO-0007"]);
    expect(r.wo.closed.map((x) => [x.id, x.status])).toEqual([["WO-0002", "done"]]);
    expect(r.wo.create({ title: "Next", priority: 4, system: "site", source: "manual" }, "operator").id).toBe("WO-0008");
  });
});

describe("shift log and handover (F6)", () => {
  it("knows which shift a moment falls in (Pakistan time)", () => {
    const at = (iso: string) => shiftAt(Date.parse(iso));
    expect(at("2026-11-25T02:59:00Z")).toMatchObject({ id: "N", key: "2026-11-25-N" }); // 07:59 PKT
    expect(at("2026-11-25T03:00:00Z")).toMatchObject({ id: "M", key: "2026-11-25-M" }); // 08:00 PKT
    expect(at("2026-11-25T18:59:00Z")).toMatchObject({ id: "E", key: "2026-11-25-E" }); // 23:59 PKT
    expect(at("2026-11-25T19:00:00Z")).toMatchObject({ id: "N", key: "2026-11-26-N" }); // 00:00 PKT next day
    const m = at("2026-11-25T05:00:00Z");
    expect(m.to - m.from).toBe(8 * 3600_000);
    expect(previousShift(m).key).toBe("2026-11-25-N");
  });

  it("builds the handover from the plant and the shift's records, and needs the incoming operator to accept", async () => {
    const p = plant();
    const now = () => p.clock.now();
    const incidents = new IncidentManager(p.reg, p.alarms, p.events, now, (r) => p.sim.ctx.roomName(r), () => p.sim.automation.runs);
    const outages = new OutageLog(p.reg, p.db, now);
    const workorders = new WorkOrderBook(p.reg, p.events, now, (r) => p.sim.ctx.roomName(r));
    const shifts = new ShiftBook(p.events, now);
    await p.run(20);
    p.sim.runScenario("isolation-loss", "admin");
    await p.run(60);
    shifts.add("Isolation Room 1 exhaust fan tripped; patient moved to Room 2", "safety", "operator");
    const ahu = p.reg.deviceById.get("GF.AHU2.HV.AHU02")!;
    workorders.create({ title: "Replace AHU-02 filter", priority: 3, system: "hvac", device: ahu.id, source: "manual" }, "operator");
    const r = buildHandover({ reg: p.reg, db: p.db, alarms: p.alarms, incidents, workorders, outages, events: p.events, shifts, roomName: (x) => p.sim.ctx.roomName(x) }, shifts.current(), now());
    expect(r.shift.id).toBe("M");
    expect(r.now.clinical).toContainEqual({ room: "Isolation Room 1", issue: "exhaust fan fault" });
    expect(r.now.supply.source).toBe("WAPDA");
    expect(r.now.active[2]).toBeGreaterThanOrEqual(2); // HV-121 and HV-122
    expect(r.during.alarms.total).toBeGreaterThanOrEqual(2);
    expect(r.during.log.map((e) => e.tag)).toEqual(["safety"]);
    expect(r.during.workorders.opened.map((w) => w.title)).toEqual(["Replace AHU-02 filter"]);
    expect(r.now.water.length).toBe(3);
    const h = shifts.handOver(r, "operator", "Watch isolation room 1");
    expect(shifts.pending?.id).toBe(h.id);
    expect(shifts.accept("operator", undefined, false)).toMatchObject({ ok: false, code: 409 });
    expect(shifts.accept("supervisor", "Taken over", false)).toMatchObject({ ok: true });
    expect(shifts.pending).toBeNull();
    expect(shifts.handovers[0]).toMatchObject({ by: "operator", acceptedBy: "supervisor", note: "Watch isolation room 1" });
    // after a restart the log and the accepted handover come back from the journal
    const again = new ShiftBook(p.events, now);
    again.restore(shifts.save(), [{ kind: "entry", entry: shifts.entries[0] }, { kind: "handover", handover: shifts.handovers[0] }]);
    expect(again.log(again.current())).toHaveLength(1);
    expect(again.handovers).toHaveLength(1);
    expect(again.add("Next entry", "general", "operator").id).toBe(2);
  });
});

describe("escalation to on-call staff (F5)", () => {
  const setup = (notifier = outboxOnly()) => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    const alarms = new AlarmEngine(reg, db, events, now, building);
    const incidents = new IncidentManager(reg, alarms, events, now, (r) => r ?? "", () => []);
    const esc = new EscalationEngine(reg, incidents, events, now, EXAMPLE_ROSTER as OnCallRoster, notifier);
    return { db, events, alarms, incidents, esc };
  };

  it("calls the duty engineer, then the team lead, then the manager, and holds every message in the outbox", () => {
    const s = setup();
    s.db.set("SITE.WAPDA.EN.GRID.status", "outage"); // P1 supply failure
    const inc = s.incidents.list()[0];
    expect(inc.priority).toBe(1);
    s.esc.tick();
    expect(s.esc.outbox).toHaveLength(0); // the control room has 2 minutes
    vi.advanceTimersByTime(2 * 60_000 + 1000);
    s.esc.tick();
    expect(s.esc.outbox.map((m) => [m.to, m.channel, m.level, m.status])).toEqual([["duty-m", "whatsapp", 1, "held"], ["duty-m", "sms", 1, "held"]]); // 10:00 PKT: the morning duty engineer, by every channel for a P1
    expect(s.esc.outbox[0].address).toMatch(/X/); // a placeholder number that cannot be dialled
    expect(s.incidents.list()[0].timeline.some((e) => e.text.startsWith("Escalated to the duty engineer: M. Aslam") && e.text.includes("held in the outbox"))).toBe(true);
    s.esc.tick();
    expect(s.esc.outbox).toHaveLength(2); // called once per level
    vi.advanceTimersByTime(3 * 60_000);
    s.esc.tick();
    expect(s.esc.outbox.slice(0, 2).map((m) => [m.to, m.level])).toEqual([["lead-elec", 2], ["lead-elec", 2]]); // the electrical lead fixes supply
    // acknowledged: everyone called hears so, once, by their first channel
    s.alarms.ack(inc.alarms, "operator");
    expect(s.incidents.list()[0].acked).toBe(true);
    expect(s.esc.outbox.filter((m) => m.level === 0).map((m) => m.to).sort()).toEqual(["duty-m", "lead-elec"]);
    vi.advanceTimersByTime(10 * 60_000);
    s.esc.tick();
    expect(s.esc.outbox.some((m) => m.level === 3)).toBe(false);
    expect(s.events.recent().some((e) => e.kind === "escalation")).toBe(true);
  });

  it("leaves P3 incidents with the control room, and delivers only through a live gateway", async () => {
    const sent: string[] = [];
    const live = { describe: "test", live: true, send: async (m: { id: string }) => { sent.push(m.id); return { ok: true as const }; } };
    const s = setup(live);
    s.db.set("SITE.WH1.WT.UGT1.level", 15); // P3 low tank
    vi.advanceTimersByTime(60 * 60_000);
    s.esc.tick();
    expect(s.esc.outbox).toHaveLength(0);
    s.db.set("SITE.WAPDA.EN.GRID.status", "outage");
    vi.advanceTimersByTime(2 * 60_000 + 1000);
    s.esc.tick();
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(2);
    expect(s.esc.outbox.every((m) => m.status === "sent")).toBe(true);
    expect(s.esc.responded(s.esc.outbox[0].id, "operator")?.respondedBy).toBe("operator");
  });

  it("uses the site's roster when there is one, and the example otherwise", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bms-oncall-"));
    expect(loadRoster(path.join(dir, "oncall.json")).example).toBe(true);
    fs.writeFileSync(path.join(dir, "oncall.json"), JSON.stringify({ ...EXAMPLE_ROSTER, manager: "duty-n" }));
    expect(loadRoster(path.join(dir, "oncall.json"))).toMatchObject({ example: false, manager: "duty-n" });
    fs.rmSync(dir, { recursive: true });
  });
});

describe("alarm on-delay on a return to alarm", () => {
  it("does not re-raise an unacknowledged cleared alarm for a transient shorter than its on-delay", () => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    const alarms = new AlarmEngine(reg, db, events, now, building);
    const pa = "FF.ISO1.HV.RPM01.pa";
    const hold = (v: number, sec: number) => {
      for (let i = 0; i < sec; i++) {
        db.set(pa, v + (i % 2 ? 0.01 : 0)); // a live reading changes a little every second
        vi.advanceTimersByTime(1000);
        alarms.tick();
      }
    };
    hold(-8, 5);
    hold(0.5, 40); // fan stopped: lost pressure for longer than the 30 s on-delay
    const a = [...alarms.active.values()].find((x) => x.code === "HV-121")!;
    expect(a.state).toBe("UNACK_ACTIVE");
    hold(-8, 40); // restored: returns to normal after the 30 s off-delay
    expect(a.state).toBe("UNACK_RTN");
    hold(-0.8, 10); // a door opens for 10 s
    hold(-8, 5);
    expect(a.state).toBe("UNACK_RTN");
    expect(a.count).toBe(1);
    hold(0.5, 40); // a real second loss does re-raise it
    expect(a.state).toBe("UNACK_ACTIVE");
    expect(a.count).toBe(2);
  });
});

describe("escalation stops when the condition clears", () => {
  it("does not call the next level for a cleared, unacknowledged incident", () => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    const alarms = new AlarmEngine(reg, db, events, now, building);
    const incidents = new IncidentManager(reg, alarms, events, now, (r) => r ?? "", () => []);
    const esc = new EscalationEngine(reg, incidents, events, now, EXAMPLE_ROSTER as OnCallRoster, outboxOnly());
    db.set("SITE.WAPDA.EN.GRID.status", "outage");
    vi.advanceTimersByTime(2 * 60_000 + 1000);
    esc.tick();
    expect(esc.outbox.filter((m) => m.level === 1)).toHaveLength(2);
    db.set("SITE.WAPDA.EN.GRID.status", "available"); // WAPDA back before anyone acknowledged
    expect(incidents.list()[0].state).toBe("cleared");
    vi.advanceTimersByTime(10 * 60_000);
    esc.tick();
    expect(esc.outbox.some((m) => m.level > 1)).toBe(false);
  });
});

describe("3D benchmark results (G4)", () => {
  it("keeps a well-formed result with the user who sent it, and refuses anything else", () => {
    const good = { device: "Control room PC 1", preset: "control", seconds: 23.9, frames: 1450, fps: 60.6, p50: 16.6, p95: 17.4, p99: 21, slow: 0, renderer: "ANGLE (Intel UHD 770)", canvas: [2400, 1080], dpr: 1.25, screen: [3840, 2160], ua: "Mozilla/5.0", verdict: "smooth" };
    const log = new BenchLog();
    const r = BenchLog.parse(good, "operator", 1_800_000_000_000)!;
    expect(r).toMatchObject({ user: "operator", device: "Control room PC 1", preset: "control", fps: 60.6, canvas: [2400, 1080] });
    log.add(r);
    expect(log.list).toHaveLength(1);
    expect(BenchLog.parse({ ...good, preset: "ultra" }, "operator", 1)).toBeNull();
    expect(BenchLog.parse({ ...good, fps: -1 }, "operator", 1)).toBeNull();
    expect(BenchLog.parse({ ...good, canvas: [1, 2, 3] }, "operator", 1)).toBeNull();
    expect(BenchLog.parse("nonsense", "operator", 1)).toBeNull();
    for (let i = 0; i < 60; i++) log.add({ ...r, id: `B-${i}` });
    expect(log.list).toHaveLength(50);
  });
});

describe("transfer timers (S10)", () => {
  it("keeps the load on generator for the site's retransfer delay, taken from the transfer controller's points", async () => {
    const reg = buildRegistry(devicesFile.devices);
    const clock = new SimClock(1);
    const db = new TagDB(reg, () => clock.now());
    const events = new EventLog(() => clock.now());
    const alarms = new AlarmEngine(reg, db, events, () => clock.now(), building);
    const sim = new Simulator(reg, db, clock, building, events, alarms, { ats: { ...ATS_TIMERS.site, retransferS: 120 } });
    sim.init();
    const run = async (sec: number) => {
      for (let i = 0; i < sec * 2; i++) {
        await vi.advanceTimersByTimeAsync(500);
        sim.stepOnce(0.5);
      }
    };
    expect(db.num("RF.LV.EN.ATS01.tRetransfer")).toBe(120);
    expect(db.num("RF.LV.EN.ATS01.tCooldown")).toBe(300);
    sim.runScenario("grid-outage", "admin"); // WAPDA comes back after 120 s
    await run(40);
    expect(db.str("RF.LV.EN.ATS01.phase")).toBe("on-gen");
    expect(db.str("RF.LV.EN.ACBI2.state")).toBe("closed");
    await run(180); // WAPDA back for 100 s: still on generator
    expect(db.str("RF.LV.EN.ATS01.phase")).toBe("on-gen");
    await run(30); // stable for 130 s: retransferred
    expect(db.str("RF.LV.EN.ATS01.phase")).toBe("grid");
    expect(db.str("RF.LV.EN.ACBI1.state")).toBe("closed");
    // a connected controller reports its own setting, and the sequence follows it
    db.set("RF.LV.EN.ATS01.tRetransfer", 30);
    expect(db.num("RF.LV.EN.ATS01.tRetransfer")).toBe(30);
  });
});

describe("time (S11)", () => {
  it("measures the clock's offset from an SNTP server", async (ctx) => {
    vi.useRealTimers();
    const dgram = await import("node:dgram");
    // some sandboxes block UDP on the loopback: check it works (a datagram to ourselves) or skip
    const probe = dgram.createSocket("udp4");
    const loopback = await new Promise<boolean>((r) => {
      const t = setTimeout(() => r(false), 800);
      probe.on("error", () => { clearTimeout(t); r(false); });
      probe.on("message", () => { clearTimeout(t); r(true); });
      probe.bind(0, "127.0.0.1", () => probe.send(Buffer.from("x"), (probe.address() as { port: number }).port, "127.0.0.1", () => undefined));
    });
    probe.close();
    if (!loopback) return ctx.skip();
    // a fake time server whose clock runs 500 ms ahead
    const server = dgram.createSocket("udp4");
    await new Promise<void>((r) => server.bind(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    const ntp = (ms: number, buf: Buffer, off: number) => { buf.writeUInt32BE(Math.floor(ms / 1000) + 2208988800, off); buf.writeUInt32BE(Math.floor(((ms % 1000) / 1000) * 2 ** 32), off + 4); };
    server.on("message", (req, rinfo) => {
      const res = Buffer.alloc(48);
      res[0] = 0x24; // version 4, mode 4 (server)
      res[1] = 2; // stratum
      req.copy(res, 24, 40, 48); // originate = the client's transmit time
      ntp(Date.now() + 500, res, 32);
      ntp(Date.now() + 500, res, 40);
      server.send(res, rinfo.port, rinfo.address);
    });
    try {
      const r = await sntp("127.0.0.1", port, 2000);
      expect(r.offsetMs).toBeGreaterThan(450);
      expect(r.offsetMs).toBeLessThan(550);
      expect(r.stratum).toBe(2);
      await expect(sntp("127.0.0.1", 9, 300)).rejects.toThrow(); // nothing listening
    } finally {
      server.close();
    }
  });

  it("times an alarm by the device's own timestamp when the driver carries one", () => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    const alarms = new AlarmEngine(reg, db, events, now, building);
    const deviceTs = Date.now() - 1234; // the PLC saw the trip 1.234 s before it reached the gateway
    db.set("SITE.WAPDA.EN.GRID.status", "outage", "good", deviceTs);
    const a = [...alarms.active.values()].find((x) => x.code === "EN-101")!;
    expect(a.activeAt).toBe(deviceTs);
    expect(events.recent().find((e) => e.kind === "alarm")?.t).toBe(deviceTs);
  });

  it("puts the gateway's health and clock check into its own points", async () => {
    const reg = buildRegistry(devicesFile.devices);
    const db = new TagDB(reg, () => Date.now());
    const events = new EventLog(() => Date.now());
    const m = new SystemMonitor(db, events, "ntp.example.org", async () => ({ offsetMs: -1800, delayMs: 4, stratum: 2 }));
    m.sample();
    await m.checkClock();
    expect(db.num("RF.BMS.ST.GW01.clockSkew")).toBe(1800);
    expect(db.str("RF.BMS.ST.GW01.ntp")).toBe("ok");
    expect(db.get("RF.BMS.ST.GW01.lag")).not.toBeNull();
    m.setField("down", "Field driver process stopped");
    expect(db.str("RF.BMS.ST.GW01.field")).toBe("down");
    const failing = new SystemMonitor(db, events, "ntp.example.org", async () => { throw new Error("timeout"); });
    await failing.checkClock();
    expect(db.str("RF.BMS.ST.GW01.ntp")).toBe("unreachable");
    expect(events.recent().some((e) => e.text.startsWith("Time server ntp.example.org not answering"))).toBe(true);
  });
});

describe("durable history (S9)", () => {
  it("writes on change and every 15 minutes, weights buckets by time, withdraws rows after a rewind, and prunes", async () => {
    const s = new HistoryStore(":memory:");
    await exerciseStore(s);
    await s.close();
  });

  it("serves trends from the store after a restart, and makes nothing up in a real installation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bms-hist-"));
    const file = path.join(dir, "history.db");
    const reg = buildRegistry(devicesFile.devices);
    const clock = new SimClock(1);
    const db = new TagDB(reg, () => clock.now());
    const id = "GF.AHU2.HV.AHU02.sat";
    const s1 = new HistoryStore(file);
    const h1 = new History(reg, db, clock, 30, 12, s1, false);
    for (let i = 0; i < 20; i++) {
      db.set(id, 16 + i * 0.1);
      h1.sample();
      vi.advanceTimersByTime(30_000);
    }
    await h1.flushed();
    await s1.close();
    // the gateway restarts: a new historian with an empty live buffer reads the stored past
    const s2 = new HistoryStore(file);
    const h2 = new History(reg, db, clock, 30, 12, s2, false);
    const now = clock.now();
    const q = await h2.query([id], now - 600_000, now - 60_000, 60_000);
    const vals = q.series[id].filter((v): v is number => v !== null);
    expect(vals.length).toBeGreaterThan(5);
    expect(vals[0]).toBeGreaterThan(15.9);
    expect(vals.at(-1)!).toBeGreaterThan(vals[0]);
    // before anything was recorded: a gap, not a made-up value (demo off)
    const old = await h2.query([id], now - 86400_000, now - 82800_000, 600_000);
    expect(old.series[id].every((v) => v === null)).toBe(true);
    expect((await s2.stats()).rawRows).toBeGreaterThan(0);
    await s2.close();
    fs.rmSync(dir, { recursive: true });
  });
});

describe("hot standby (S7)", () => {
  it("mirrors the alarms of the gateway in control without evaluating its own, checks the replication key, and keeps its role", () => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    const primary = new AlarmEngine(reg, db, events, now, building);
    db.set("SITE.WAPDA.EN.GRID.status", "outage");
    const list = primary.list();
    expect(list.some((a) => a.code === "EN-101")).toBe(true);
    // the standby: passive, takes the list as it is, and tells its listeners
    const db2 = new TagDB(reg, now);
    const standby = new AlarmEngine(reg, db2, new EventLog(now), now, building);
    standby.passive = true;
    const seen: string[] = [];
    standby.onChange((a, id) => seen.push(a ? `+${id}` : `-${id}`));
    standby.mirror(list);
    expect(standby.list().map((a) => a.id)).toEqual(list.map((a) => a.id));
    db2.set("SITE.WH1.WT.UGT1.level", 5); // a mirrored value never raises an alarm of its own on a standby
    expect(standby.list().some((a) => a.point === "SITE.WH1.WT.UGT1.level")).toBe(false);
    standby.mirror([]);
    expect(standby.list()).toHaveLength(0);
    expect(seen.filter((s) => s.startsWith("-"))).toHaveLength(list.length);
    expect(keyOk("k-123", "k-123")).toBe(true);
    expect(keyOk("k-124", "k-123")).toBe(false);
    expect(keyOk(undefined, "k-123")).toBe(false);
    expect(keyOk("", "")).toBe(false); // no key configured: no replication
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bms-role-"));
    expect(readRole(dir)).toBeNull();
    writeRole(dir, { role: "active", epoch: 3, since: 1, reason: "test" });
    expect(readRole(dir)).toMatchObject({ role: "active", epoch: 3 });
    fs.rmSync(dir, { recursive: true });
  });
});
