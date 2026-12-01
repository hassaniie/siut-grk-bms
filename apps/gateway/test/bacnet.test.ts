import { type ChildProcess, spawn } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BuildingDef, DevicesFile, Quality, Scalar } from "@bms/shared";
import { buildRegistry } from "@bms/shared";
import { AlarmEngine } from "../src/core/alarms";
import { SimClock } from "../src/core/clock";
import { EventLog } from "../src/core/events";
import { SystemMonitor } from "../src/core/monitor";
import { TagDB } from "../src/core/tagdb";
import { type BacnetMap, validateFieldConfig } from "../src/drivers/field-config";
import { FieldEngine, fromBacnet, type PointMeta, toBacnet } from "../src/drivers/field-engine";
import { FieldSupervisor } from "../src/drivers/field-supervisor";
import { Simulator } from "../src/sim";

// The BACnet path: field.json → field engine → BACnet bridge (Python, bacpypes3) → a BACnet/IP fire panel. The last test
// runs the real bridge against the simulated panel (apps/bacnet-bridge) when its Python environment is installed.
const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = path.resolve(here, "../../../packages/shared/src/config");
const devicesFile = JSON.parse(fs.readFileSync(path.join(cfg, "devices.json"), "utf8")) as DevicesFile;
const building = JSON.parse(fs.readFileSync(path.join(cfg, "building.json"), "utf8")) as BuildingDef;
const bridgeDir = path.resolve(here, "../../bacnet-bridge");
const python = process.env.BMS_BRIDGE_PYTHON ?? path.join(bridgeDir, ".venv/bin/python");
const reg = buildRegistry(devicesFile.devices);
const known = (id: string) => reg.pointById.has(id);
const knownDevice = (id: string) => reg.deviceById.has(id);

const LS: Record<string, string> = { quiet: "normal", "pre-alarm": "prealarm", alarm: "alarm", fault: "fault", disabled: "disabled", "fault-pre-alarm": "prealarm", "fault-alarm": "alarm" };
const FIELD = (bridge: string, address: string) => ({
  connections: { "fire-panel": { protocol: "bacnet", bridge, address, instance: 1001, pollMs: 500, integrityMs: 5000, timeoutMs: 2000 } },
  points: {
    "GF.EMR.FA.SD01.state": { conn: "fire-panel", object: "life-safety-point,1", map: LS },
    "GF.EMR.FA.SD01.value": { conn: "fire-panel", object: "life-safety-point,1", property: "direct-reading" },
    "GF.EMR.FA.SD02.state": { conn: "fire-panel", object: "life-safety-point,2", map: LS },
    "GF.COR6.FA.MCP01.state": { conn: "fire-panel", object: "life-safety-point,3", map: LS },
    "GF.EMR.FA.SND01.on": { conn: "fire-panel", object: "binary-input,1" },
    "GF.SEC.FA.FACP.silenced": { conn: "fire-panel", object: "binary-value,3" },
    "GF.SEC.FA.FACP.acked": { conn: "fire-panel", object: "binary-value,4" },
    "GF.SEC.FA.FACP.status": { conn: "fire-panel", object: "multi-state-input,1", map: { 1: "normal", 2: "fire", 3: "fault", 4: "supervisory", 5: "disabled" } },
  },
  actions: {
    "GF.SEC.FA.FACP": {
      conn: "fire-panel",
      ack: { write: { object: "binary-value,4", value: "active" } },
      silence: { operation: "silence" },
      resound: { operation: "unsilence" },
      reset: { operation: "reset" },
      disable: { write: { object: "$device", property: "mode", value: "disabled" } },
      enable: { write: { object: "$device", property: "mode", value: "on" } },
    },
  },
});
const meta = (id: string): PointMeta => {
  const p = reg.pointById.get(id)!;
  return { id, type: p.enum ? "enum" : p.type === "bool" ? "bool" : p.type === "number" ? "number" : "string", enum: p.enum };
};

describe("BACnet field configuration", () => {
  it("accepts BACnet connections, points and panel commands, with defaults, and says what is wrong", () => {
    const { config, errors } = validateFieldConfig(FIELD("127.0.0.1:47900", "10.20.4.40"), known, knownDevice);
    expect(errors).toEqual([]);
    expect(config.connections["fire-panel"]).toMatchObject({ protocol: "bacnet", bridge: "127.0.0.1:47900", address: "10.20.4.40", instance: 1001, cov: true });
    expect(config.points["GF.EMR.FA.SD01.value"]).toMatchObject({ object: "life-safety-point,1", property: "direct-reading" });
    expect(config.actions!["GF.SEC.FA.FACP"].map.silence).toEqual({ operation: "silence", object: undefined });
    expect(config.actions!["GF.SEC.FA.FACP"].map.ack).toMatchObject({ write: { object: "binary-value,4", value: "active" }, confirm: true });

    const bad = validateFieldConfig({
      connections: { p: { protocol: "bacnet", address: "10.20.4.40", bridge: "nohost" }, q: { protocol: "bacnet", address: "10.20.4.41" }, m: { protocol: "modbus-tcp", host: "10.0.0.1" } },
      points: {
        "GF.EMR.FA.SD01.state": { conn: "q", object: "smoke-detector-12" },
        "GF.EMR.FA.SD02.state": { conn: "q", object: "life-safety-point,2", write: { priority: 17 } },
      },
      actions: { "GF.SEC.FA.FACP": { conn: "q", silence: { operation: "hush" } }, "XX.NOPE": { conn: "q" }, "GF.EMR.FA.SD01": { conn: "m" } },
    }, known, knownDevice);
    expect(bad.config.connections.q).toMatchObject({ bridge: "127.0.0.1:47900" }); // the bridge defaults to this host
    expect(bad.errors.join("\n")).toMatch(/connection "p"/);
    expect(bad.errors.join("\n")).toMatch(/SD01.state": BACnet mapping needs an object/);
    expect(bad.errors.join("\n")).toMatch(/SD02.state": BACnet mapping/);
    expect(bad.errors.join("\n")).toMatch(/"silence": needs \{ "operation"/);
    expect(bad.errors.join("\n")).toMatch(/actions "XX.NOPE": not a device/);
    expect(bad.errors.join("\n")).toMatch(/actions "GF.EMR.FA.SD01": needs "conn", a BACnet connection/);
  });

  it("turns BACnet values into point values and back", () => {
    const st: BacnetMap = { conn: "c", object: "life-safety-point,1", map: LS };
    expect(fromBacnet("pre-alarm", st, meta("GF.EMR.FA.SD01.state"))).toBe("prealarm");
    expect(fromBacnet("tamper", st, meta("GF.EMR.FA.SD01.state"))).toBeNull(); // unmapped: unknown, not frozen
    expect(fromBacnet("active", { conn: "c", object: "binary-input,1" }, meta("GF.EMR.FA.SND01.on"))).toBe(true);
    expect(fromBacnet(2, { conn: "c", object: "multi-state-input,1", map: { 1: "normal", 2: "fire" } }, meta("GF.SEC.FA.FACP.status"))).toBe("fire");
    expect(fromBacnet(4.5, { conn: "c", object: "life-safety-point,1", property: "direct-reading", scale: 2 }, meta("GF.EMR.FA.SD01.value"))).toBe(9);
    expect(toBacnet(true, { conn: "c", object: "binary-value,4" }, meta("GF.SEC.FA.FACP.acked"))).toBe("active");
    expect(toBacnet("fire", { conn: "c", object: "multi-state-value,1", map: { 1: "normal", 2: "fire" } }, meta("GF.SEC.FA.FACP.status"))).toBe(2);
    expect(toBacnet("prealarm", st, meta("GF.EMR.FA.SD01.state"))).toBe("pre-alarm");
    expect(toBacnet(null, st, meta("GF.EMR.FA.SD01.state"))).toBeNull(); // relinquish
  });

  it("sends mapped panel commands to the field, refuses what a real device cannot be asked here, and leaves the rest to the simulator", () => {
    const { config } = validateFieldConfig(FIELD("127.0.0.1:47900", "10.20.4.40"), known, knownDevice);
    const db = new TagDB(reg, () => Date.now());
    const events = new EventLog(() => Date.now());
    const sup = new FieldSupervisor(config, reg, db, events, new SystemMonitor(db, events, ""));
    expect(sup.routeAction("GF.SEC.FA.FACP", "silence", "GF.SEC.FA.FACP")).toMatchObject({ conn: "fire-panel", spec: { operation: "silence" } });
    // a detector on the panel is disabled at the panel: "$device" becomes its own life-safety point
    expect(sup.routeAction("GF.EMR.FA.SD01", "disable", "GF.EMR.FA.SD01")).toMatchObject({ conn: "fire-panel", object: "life-safety-point,1", spec: { write: { property: "mode", value: "disabled" } } });
    // a walk test is not mapped: refused rather than pretended by the simulator
    expect(sup.routeAction("GF.EMR.FA.SD01", "test", "GF.EMR.FA.SD01")).toMatchObject({ refuse: expect.stringMatching(/SD-GF-047 is on the field connection "fire-panel": "test" is not mapped/) });
    expect(sup.routeAction("GF.SEC.FA.FACP", "hotkey", "GF.SEC.FA.FACP")).toMatchObject({ refuse: expect.stringMatching(/FACP-01 .*"hotkey" is not mapped/) });
    // a detector still simulated stays with the simulator
    expect(sup.routeAction("FF.BAY3.FA.SD01", "disable", "FF.BAY3.FA.SD01")).toBeNull();
  });
});

describe("fire alarm from a real panel", () => {
  afterEach(() => vi.useRealTimers());
  it("starts cause & effect when a panel detector goes into alarm, and restores it when the panel is reset", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-25T05:00:00Z"));
    const clock = new SimClock(1);
    const db = new TagDB(reg, () => clock.now());
    const events = new EventLog(() => clock.now());
    const alarms = new AlarmEngine(reg, db, events, () => clock.now(), building);
    const sim = new Simulator(reg, db, clock, building, events, alarms);
    sim.init();
    const sd = "GF.EMR.FA.SD01.state";
    db.claim([sd]);
    db.setField(sd, "normal");
    const run = async (sec: number) => {
      for (let i = 0; i < sec * 2; i++) {
        await vi.advanceTimersByTimeAsync(500);
        sim.stepOnce(0.5);
      }
    };
    await run(2);
    db.setField(sd, "alarm", "good", clock.now()); // the panel reports the detector in alarm
    await run(8);
    const ce = sim.automation.runs.find((r) => r.rule === "CE-01" && r.active);
    expect(ce?.trigger).toMatch(/SD-GF-047/);
    expect(ce?.steps.every((s) => s.status === "done")).toBe(true);
    expect(db.get("GF.SEC.FA.FACP.status")).toBe("fire");
    expect([...alarms.active.values()].some((a) => a.point === sd && a.code === "FA-101")).toBe(true);
    // the simulator does not write over the panel's detector, and a lost reading counts as a fault
    expect(db.get(sd)).toBe("alarm");
    db.setField(sd, "normal"); // reset at the panel
    await run(4);
    expect(sim.automation.runs.find((r) => r.rule === "CE-01")?.active).toBe(false);
    expect(db.get("GF.SEC.FA.FACP.status")).not.toBe("fire");
    expect(events.recent(200).some((e) => /Fire panel reset: every device back to normal/.test(e.text))).toBe(true);
    db.setQuality(sd, "bad");
    await run(1);
    expect(db.get("GF.SEC.FA.FACP.faultCount")).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------- against the real bridge and the simulated panel
const freeTcp = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => resolve(p));
  });
});
const freeUdp = () => new Promise<number>((resolve, reject) => {
  const s = dgram.createSocket("udp4");
  s.once("error", reject);
  s.bind(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const loopbackTcp = async () => {
  const port = await freeTcp().catch(() => 0);
  if (!port) return false;
  const srv = net.createServer((c) => c.end());
  await new Promise<void>((r) => srv.listen(port, "127.0.0.1", () => r()));
  const ok = await new Promise<boolean>((r) => {
    const c = net.connect(port, "127.0.0.1");
    c.once("connect", () => { c.destroy(); r(true); });
    c.once("error", () => r(false));
    setTimeout(() => r(false), 800);
  });
  srv.close();
  return ok;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await sleep(100);
  return ok();
};
function start(args: string[], env: Record<string, string> = {}): Promise<ChildProcess> {
  const child = spawn(python, ["-I", ...args], { cwd: bridgeDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let out = "";
    const onData = (d: Buffer) => {
      out += d.toString();
      if (/listening/.test(out)) resolve(child);
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("exit", (code) => reject(new Error(`${args[0]} exited (${code}): ${out}`)));
    setTimeout(() => reject(new Error(`${args[0]} did not start: ${out}`)), 15_000);
  });
}
async function bench(port: number, cmd: string) {
  const s = net.connect(port, "127.0.0.1");
  await new Promise((r) => s.once("connect", r));
  s.write(cmd + "\n");
  const reply = await new Promise<string>((r) => s.once("data", (d) => r(d.toString())));
  s.destroy();
  return reply.trim();
}

describe("BACnet bridge with a simulated fire panel", () => {
  it("reads the panel by COV, carries out silence, acknowledge and reset, refuses a reset while smoke remains, and notices the panel going away", async (ctx) => {
    if (!fs.existsSync(python) || !(await loopbackTcp())) return ctx.skip();
    const [panelUdp, bridgeUdp, bridgeTcp, control] = [await freeUdp(), await freeUdp(), await freeTcp(), await freeTcp()];
    const key = "test-bridge-key";
    const panel = await start(["sim_panel.py", "--address", `127.0.0.1:${panelUdp}`, "--instance", "1001", "--control", `127.0.0.1:${control}`]);
    const bridge = await start(["bridge.py", "--listen", `127.0.0.1:${bridgeTcp}`, "--bacnet", `127.0.0.1:${bridgeUdp}`, "--instance", "47901"], { BMS_BRIDGE_KEY: key });
    const vals = new Map<string, { v: Scalar; q: Quality }>();
    const status: string[] = [];
    const { config, errors } = validateFieldConfig(FIELD(`127.0.0.1:${bridgeTcp}`, `127.0.0.1:${panelUdp}`), known, knownDevice);
    expect(errors).toEqual([]);
    const metaMap = new Map(Object.keys(config.points).map((id) => [id, meta(id)]));
    const out = { value: (id: string, v: Scalar, q: Quality) => void vals.set(id, { v, q }), status: (_c: string, s: "up" | "down", d?: string) => void status.push(`${s}${d ? ` ${d}` : ""}`) };
    const prevKey = process.env.BMS_BRIDGE_KEY;
    process.env.BMS_BRIDGE_KEY = key;
    const engine = new FieldEngine(config, metaMap, out);
    const v = (id: string) => vals.get(id)?.v;
    const actions = config.actions!["GF.SEC.FA.FACP"].map;
    try {
      engine.start();
      expect(await until(() => v("GF.EMR.FA.SD01.state") === "normal" && v("GF.SEC.FA.FACP.status") === "normal", 15_000)).toBe(true);
      expect(status).toContain("up");
      expect(v("GF.EMR.FA.SD01.value")).toBeCloseTo(0.18, 1);
      expect(vals.get("GF.EMR.FA.SD01.state")?.q).toBe("good");

      // smoke builds in the Emergency department: pre-alarm, then alarm, reported as it happens (COV)
      expect(await bench(control, "smoke 1")).toBe("ok");
      expect(await until(() => v("GF.EMR.FA.SD01.state") === "alarm", 20_000)).toBe(true);
      expect(await until(() => v("GF.EMR.FA.SND01.on") === true && v("GF.SEC.FA.FACP.status") === "fire", 5000)).toBe(true);
      expect(Number(v("GF.EMR.FA.SD01.value"))).toBeGreaterThan(3.5);

      expect(await engine.action("fire-panel", actions.silence, undefined, "supervisor")).toEqual({ ok: true });
      expect(await until(() => v("GF.EMR.FA.SND01.on") === false && v("GF.SEC.FA.FACP.silenced") === true, 5000)).toBe(true);
      expect(await engine.action("fire-panel", actions.ack, undefined, "supervisor")).toEqual({ ok: true }); // confirmed by reading back
      expect(v("GF.SEC.FA.FACP.acked")).toBe(true);
      const refused = await engine.action("fire-panel", actions.reset, undefined, "supervisor");
      expect(refused.ok).toBe(false);
      expect(refused.reason).toMatch(/The fire panel refused the reset, usually because a detector still senses smoke \(device: operational-problem\)/);

      // the smoke clears; the panel accepts the reset and the detector returns to normal
      await bench(control, "clear 1");
      expect(await until(() => Number(v("GF.EMR.FA.SD01.value")) < 3.5, 15_000)).toBe(true);
      expect(await engine.action("fire-panel", actions.reset, undefined, "supervisor")).toEqual({ ok: true });
      expect(await until(() => v("GF.EMR.FA.SD01.state") === "normal" && v("GF.SEC.FA.FACP.status") === "normal", 5000)).toBe(true);

      // a detector isolated from the BMS shows as disabled at once
      expect(await engine.action("fire-panel", actions.disable, "life-safety-point,2", "supervisor")).toEqual({ ok: true });
      expect(await until(() => v("GF.EMR.FA.SD02.state") === "disabled", 3000)).toBe(true);
      expect(await engine.action("fire-panel", actions.enable, "life-safety-point,2", "supervisor")).toEqual({ ok: true });
      expect(await until(() => v("GF.EMR.FA.SD02.state") === "normal", 3000)).toBe(true);

      // the panel goes silent: its points go bad and the connection says why
      panel.kill("SIGTERM");
      expect(await until(() => vals.get("GF.EMR.FA.SD01.state")?.q === "bad", 10_000)).toBe(true);
      expect(status.some((s) => /^down no answer/.test(s))).toBe(true);

      // a gateway with the wrong key is turned away
      process.env.BMS_BRIDGE_KEY = "wrong";
      const refusedStatus: string[] = [];
      const other = new FieldEngine(config, metaMap, { value: () => undefined, status: (_c, s, d) => void refusedStatus.push(`${s} ${d}`) });
      other.start();
      expect(await until(() => refusedStatus.some((s) => /refused the gateway/.test(s)), 5000)).toBe(true);
      other.stop();
    } finally {
      process.env.BMS_BRIDGE_KEY = prevKey;
      engine.stop();
      panel.kill("SIGKILL");
      bridge.kill("SIGKILL");
    }
  }, 120_000);
});
