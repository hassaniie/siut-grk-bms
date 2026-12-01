import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { BuildingDef, DevicesFile } from "@bms/shared";
import { buildRegistry } from "@bms/shared";
import { AlarmEngine } from "../src/core/alarms";
import { raiseForAlarm, WorkOrderBook } from "../src/core/workorders";
import { EventLog } from "../src/core/events";
import { Journal, type JournalRecord } from "../src/core/journal";
import { TagDB } from "../src/core/tagdb";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = path.resolve(here, "../../../packages/shared/src/config");
const building = JSON.parse(fs.readFileSync(path.join(cfg, "building.json"), "utf8")) as BuildingDef;
const devicesFile = JSON.parse(fs.readFileSync(path.join(cfg, "devices.json"), "utf8")) as DevicesFile;
const KEY = "test-key";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bms-journal-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const fileOf = (dir: string) => path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith(".jsonl"))!);
const write3 = (dir: string) => {
  const j = new Journal(dir, KEY);
  j.open();
  for (const text of ["one", "two", "three"]) j.append("event", { kind: "system", text }, 1);
  j.close();
};

describe("audit journal", () => {
  it("chains records across restarts and hands authentic records back", () => {
    const dir = tmp();
    write3(dir);
    const seen: JournalRecord[] = [];
    const j = new Journal(dir, KEY);
    const c = j.open((r) => seen.push(r));
    expect(c.ok).toBe(true);
    expect(c.records).toBe(3);
    expect(seen.map((r) => (r.data as { text: string }).text)).toEqual(["one", "two", "three"]);
    j.append("event", { kind: "system", text: "four" }, 2);
    j.close();
    const again = new Journal(dir, KEY).check();
    expect(again.ok).toBe(true);
    expect(again.n).toBe(4);
  });

  it("finds an edited record, and refuses its content", () => {
    const dir = tmp();
    write3(dir);
    const f = fileOf(dir);
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace('"text":"two"', '"text":"TWO"'));
    const seen: string[] = [];
    const c = new Journal(dir, KEY).check((r) => seen.push((r.data as { text: string }).text));
    expect(c.ok).toBe(false);
    expect(c.breaks).toHaveLength(1);
    expect(c.breaks[0]).toMatchObject({ line: 2 });
    expect(c.breaks[0].reason).toMatch(/altered/);
    expect(seen).toEqual(["one", "three"]);
  });

  it("finds a deleted record", () => {
    const dir = tmp();
    write3(dir);
    const f = fileOf(dir);
    const lines = fs.readFileSync(f, "utf8").split("\n");
    lines.splice(1, 1);
    fs.writeFileSync(f, lines.join("\n"));
    const c = new Journal(dir, KEY).check();
    expect(c.ok).toBe(false);
    expect(c.breaks[0].reason).toMatch(/Records 2–2 are missing/);
  });

  it("does not verify with another key", () => {
    const dir = tmp();
    write3(dir);
    const c = new Journal(dir, "another-key").check();
    expect(c.ok).toBe(false);
    expect(c.breaks).toHaveLength(3);
  });

  it("survives a write cut short: reports it once and keeps chaining", () => {
    const dir = tmp();
    write3(dir);
    fs.appendFileSync(fileOf(dir), '{"n":4,"at":1,"t":1,"type":"ev');
    const j = new Journal(dir, KEY);
    expect(j.open().breaks).toHaveLength(1);
    j.append("event", { kind: "system", text: "after the crash" }, 3);
    j.close();
    const c = new Journal(dir, KEY).check();
    expect(c.breaks).toHaveLength(1);
    expect(c.breaks[0].reason).toMatch(/Unreadable/);
    expect(c.n).toBe(4);
  });
});

describe("alarm state across a restart", () => {
  const engine = () => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    return { reg, db, events, alarms: new AlarmEngine(reg, db, events, now, building) };
  };
  const LEVEL = "SITE.WH1.WT.UGT1.level";

  it("keeps an acknowledged alarm acknowledged, and closes it once the plant reads normal", () => {
    const a = engine();
    a.db.set(LEVEL, 15);
    const id = [...a.alarms.active.keys()].find((k) => k.startsWith(`${LEVEL}:LO:`))!;
    a.alarms.ack([id], "operator");
    const saved = JSON.parse(JSON.stringify(a.alarms.list()));

    const b = engine();
    expect(b.alarms.restore(saved)).toBeGreaterThan(0);
    b.db.set(LEVEL, 14); // still low after the restart: no new alarm, no new acknowledgement needed
    expect(b.alarms.active.get(id)?.state).toBe("ACK_ACTIVE");
    expect(b.alarms.active.get(id)?.ackBy).toBe("operator");
    expect(b.events.recent().filter((e) => e.kind === "alarm")).toHaveLength(0);

    const c = engine();
    const closed: string[] = [];
    c.alarms.onClosed((r) => closed.push(r.id));
    c.alarms.restore(saved);
    c.db.set(LEVEL, 60); // normal after the restart: the acknowledged alarm closes into history
    expect(c.alarms.active.has(id)).toBe(false);
    expect(closed).toEqual([id]);
  });

  it("keeps an unacknowledged alarm that cleared while the gateway was down, until someone acknowledges it", () => {
    const a = engine();
    a.db.set(LEVEL, 15);
    const id = [...a.alarms.active.keys()].find((k) => k.startsWith(`${LEVEL}:LO:`))!;
    const saved = JSON.parse(JSON.stringify(a.alarms.list()));
    const b = engine();
    b.alarms.restore(saved);
    b.db.set(LEVEL, 60);
    expect(b.alarms.active.get(id)?.state).toBe("UNACK_RTN");
  });

  it("drops a saved alarm whose definition no longer exists", () => {
    const a = engine();
    expect(a.alarms.restore([{ id: `${LEVEL}:LO:999`, point: LEVEL, device: "x", system: "water", floor: "SITE", priority: 3, message: "x", value: 1, state: "UNACK_ACTIVE", activeAt: 1, count: 1 }])).toBe(0);
  });
});

describe("maintenance items", () => {
  const engine = () => {
    const reg = buildRegistry(devicesFile.devices);
    const now = () => Date.now();
    const db = new TagDB(reg, now);
    const events = new EventLog(now);
    return { reg, db, events, alarms: new AlarmEngine(reg, db, events, now, building), book: new WorkOrderBook(reg, events, now, (r) => r) };
  };

  it("are categorised, take a work order once, and clear by themselves when fixed", () => {
    const a = engine();
    const fx = a.reg.devices.find((d) => d.kind === "fixture" && d.room === "GF-OFF1")!;
    a.db.set(`${fx.id}.fail`, true);
    const item = [...a.alarms.active.values()].find((x) => x.device === fx.id)!;
    expect(item.category).toBe("maintenance");
    const r = raiseForAlarm(a.alarms, a.book, item.id, "operator")!;
    expect(r.alarm.wo).toBe("WO-0001");
    expect(r.alarm.state).toBe("ACK_ACTIVE");
    expect(r.wo).toMatchObject({ status: "open", team: "Electrical", source: "maintenance", ref: item.id });
    expect(raiseForAlarm(a.alarms, a.book, item.id, "operator")!.alarm.wo).toBe("WO-0001"); // asking again returns the same order
    expect(a.book.list()).toHaveLength(1);
    expect(a.events.recent().some((e) => e.text.startsWith("Work order WO-0001 raised"))).toBe(true);
    a.db.set(`${fx.id}.fail`, false); // lamp replaced
    expect(a.alarms.active.has(item.id)).toBe(false);
    expect(a.alarms.history.at(-1)?.wo).toBe("WO-0001");
  });

  it("an unacknowledged maintenance item does not wait for acknowledgement once it clears", () => {
    const a = engine();
    const fx = a.reg.devices.find((d) => d.kind === "fixture" && d.room === "GF-OFF1")!;
    a.db.set(`${fx.id}.fail`, true);
    a.db.set(`${fx.id}.fail`, false);
    expect([...a.alarms.active.values()].some((x) => x.device === fx.id)).toBe(false);
  });

  it("gives an operator alarm a work order, but leaves its acknowledgement to the operator", () => {
    const a = engine();
    a.db.set("SITE.WH1.WT.UGT1.level", 15);
    const id = [...a.alarms.active.keys()].find((k) => k.startsWith("SITE.WH1.WT.UGT1.level:LO:"))!;
    const r = raiseForAlarm(a.alarms, a.book, id, "operator")!;
    expect(r.wo).toMatchObject({ source: "alarm", team: "Plumbing" });
    expect(r.alarm.state).toBe("UNACK_ACTIVE");
    expect(raiseForAlarm(a.alarms, a.book, "no-such-alarm", "operator")).toBeNull();
  });
});
