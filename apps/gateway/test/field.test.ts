import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { DevicesFile } from "@bms/shared";
import { buildRegistry, QUALITY_CODES } from "@bms/shared";
import { EventLog } from "../src/core/events";
import { SystemMonitor } from "../src/core/monitor";
import { TagDB } from "../src/core/tagdb";
import { validateFieldConfig } from "../src/drivers/field-config";
import { FieldEngine, planBlocks, pointer, toRaw, toValue, type PointMeta } from "../src/drivers/field-engine";
import { FieldSupervisor } from "../src/drivers/field-supervisor";
import { decode, encode } from "../src/drivers/modbus";

const here = path.dirname(fileURLToPath(import.meta.url));
const devicesFile = JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/shared/src/config/devices.json"), "utf8")) as DevicesFile;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await sleep(50);
  return ok();
};
/** some sandboxes block the loopback: those tests skip themselves there */
const loopbackTcp = async () => {
  const srv = net.createServer((s) => s.end());
  const port = await new Promise<number>((r, j) => { srv.once("error", j); srv.listen(0, "127.0.0.1", () => r((srv.address() as net.AddressInfo).port)); }).catch(() => 0);
  if (!port) return false;
  const ok = await new Promise<boolean>((r) => { const c = net.connect(port, "127.0.0.1"); c.once("connect", () => { c.destroy(); r(true); }); c.once("error", () => r(false)); setTimeout(() => r(false), 800); });
  srv.close();
  return ok;
};

describe("field driver codecs and mapping", () => {
  it("decodes and encodes Modbus register types in both word orders", () => {
    expect(decode([0xfffe], "s16")).toBe(-2);
    expect(decode([0x0001, 0x0002], "u32")).toBe(65538);
    expect(decode([0x0002, 0x0001], "u32", "little")).toBe(65538);
    expect(decode(encode(-123456, "s32"), "s32")).toBe(-123456);
    expect(decode(encode(415.25, "f32"), "f32")).toBeCloseTo(415.25, 3);
    expect(decode(encode(415.25, "f32", "little"), "f32", "little")).toBeCloseTo(415.25, 3);
  });
  it("scales, maps states both ways, and reads JSON pointers", () => {
    const meta: PointMeta = { id: "x", type: "number" };
    expect(toValue(4153, { conn: "c", table: "holding", address: 0, scale: 0.1 }, meta)).toBeCloseTo(415.3);
    expect(toRaw(415.3, { conn: "c", table: "holding", address: 0, scale: 0.1 })).toBeCloseTo(4153);
    const st = { conn: "c", table: "discrete" as const, address: 3, map: { true: "closed", false: "open" } };
    expect(toValue(true, st, { id: "s", type: "enum" })).toBe("closed");
    expect(toValue(1, st, { id: "s", type: "enum" })).toBe("closed"); // a bit written as 1 counts as true
    expect(toRaw("open", st)).toBe(0);
    expect(pointer({ data: { "a/b": [1, { t: 22.5 }] } }, "/data/a~1b/1/t")).toBe(22.5);
  });
  it("reads neighbouring registers in one request and keeps units and tables apart", () => {
    const p = (id: string, unit: number, table: "holding" | "coil", address: number, type: "f32" | "u16" | "bool" = "u16") => ({ id, m: { conn: "c", unit, table, address, type }, meta: { id, type: "number" as const } });
    const blocks = planBlocks([p("a", 1, "holding", 0, "f32"), p("b", 1, "holding", 2), p("c", 1, "holding", 9), p("d", 1, "holding", 300), p("e", 2, "holding", 0), p("f", 1, "coil", 4, "bool")]);
    const h1 = blocks.filter((b) => b.unit === 1 && b.table === "holding");
    expect(h1.map((b) => [b.start, b.count])).toEqual([[0, 10], [300, 1]]); // the 6-register gap is bridged, 300 is not
    expect(blocks.some((b) => b.unit === 2)).toBe(true);
    expect(blocks.some((b) => b.table === "coil")).toBe(true);
  });
  it("refuses a configuration that names unknown points, connections or addresses", () => {
    const { config, errors } = validateFieldConfig({
      connections: { m: { protocol: "modbus-tcp", host: "10.0.0.5" }, bad: { protocol: "ftp" } },
      points: { "RF.LV.EN.EMI1.kw": { conn: "m", table: "holding", address: 3059, type: "f32" }, "No.Such.point": { conn: "m", table: "holding", address: 1 }, "RF.LV.EN.EMI1.pf": { conn: "nope", table: "holding", address: 1 } },
    }, (id) => id.startsWith("RF."));
    expect(Object.keys(config.points)).toEqual(["RF.LV.EN.EMI1.kw"]);
    expect(errors).toHaveLength(3);
  });
});

/** a Modbus TCP device: holding registers, input registers, coils and discrete inputs, answering FC 1–6 and 16 */
function mockModbus() {
  const hold = new Array<number>(400).fill(0), input = new Array<number>(50).fill(0), coils = new Array<boolean>(32).fill(false), disc = new Array<boolean>(32).fill(false);
  let silent = false;
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 7 && buf.length >= 6 + buf.readUInt16BE(4)) {
        const len = buf.readUInt16BE(4);
        const frame = buf.subarray(0, 6 + len);
        buf = buf.subarray(6 + len);
        if (silent) continue;
        const pdu = frame.subarray(7), fc = pdu[0], a = pdu.readUInt16BE(1);
        let out: Buffer;
        const ex = (code: number) => Buffer.from([fc | 0x80, code]);
        if (fc === 3 || fc === 4) {
          const n = pdu.readUInt16BE(3), src = fc === 3 ? hold : input;
          if (a + n > src.length) out = ex(2);
          else { out = Buffer.alloc(2 + n * 2); out[0] = fc; out[1] = n * 2; for (let i = 0; i < n; i++) out.writeUInt16BE(src[a + i], 2 + i * 2); }
        } else if (fc === 1 || fc === 2) {
          const n = pdu.readUInt16BE(3), src = fc === 1 ? coils : disc;
          out = Buffer.alloc(2 + Math.ceil(n / 8)); out[0] = fc; out[1] = Math.ceil(n / 8);
          for (let i = 0; i < n; i++) if (src[a + i]) out[2 + (i >> 3)] |= 1 << (i & 7);
        } else if (fc === 5) { coils[a] = pdu.readUInt16BE(3) === 0xff00; out = Buffer.from(pdu); }
        else if (fc === 6) { hold[a] = pdu.readUInt16BE(3); out = Buffer.from(pdu); }
        else if (fc === 16) { const n = pdu.readUInt16BE(3); for (let i = 0; i < n; i++) hold[a + i] = pdu.readUInt16BE(6 + i * 2); out = pdu.subarray(0, 5); }
        else out = ex(1);
        const head = Buffer.alloc(7); frame.copy(head, 0, 0, 4); head.writeUInt16BE(out.length + 1, 4); head[6] = frame[6];
        sock.write(Buffer.concat([head, out]));
      }
    });
  });
  return { server, hold, input, coils, disc, setSilent: (s: boolean) => (silent = s) };
}

describe("Modbus TCP driver", () => {
  it("polls a device, maps its values, confirms a command by reading back, and marks points bad when it stops answering", async (ctx) => {
    if (!(await loopbackTcp())) return ctx.skip();
    const dev = mockModbus();
    const port = await new Promise<number>((r) => dev.server.listen(0, "127.0.0.1", () => r((dev.server.address() as net.AddressInfo).port)));
    // 415.25 kW as a float at holding 3059–3060, breaker closed on discrete input 3, set point ×10 at holding 100
    const f = encode(415.25, "f32");
    dev.hold[300] = f[0]; dev.hold[301] = f[1];
    dev.disc[3] = true;
    dev.hold[100] = 230;
    const { config, errors } = validateFieldConfig({
      connections: { lv: { protocol: "modbus-tcp", host: "127.0.0.1", port, pollMs: 100, timeoutMs: 300 } },
      points: {
        kw: { conn: "lv", table: "holding", address: 300, type: "f32" },
        acb: { conn: "lv", table: "discrete", address: 3, map: { true: "closed", false: "open" }, write: { table: "coil", address: 7 } },
        sp: { conn: "lv", table: "holding", address: 100, scale: 0.1 },
      },
    }, () => true);
    expect(errors).toEqual([]);
    const seen = new Map<string, { v: unknown; q: string }>();
    const status: string[] = [];
    const engine = new FieldEngine(config, new Map([["kw", { id: "kw", type: "number" }], ["acb", { id: "acb", type: "enum", enum: ["closed", "open", "tripped"] }], ["sp", { id: "sp", type: "number" }]]), {
      value: (id, v, q) => seen.set(id, { v, q }),
      status: (c, s) => status.push(`${c}:${s}`),
    });
    try {
      engine.start();
      expect(await until(() => seen.has("kw") && seen.has("acb") && seen.has("sp"))).toBe(true);
      expect(seen.get("kw")!.v).toBeCloseTo(415.25, 2);
      expect(seen.get("acb")!.v).toBe("closed");
      expect(seen.get("sp")!.v).toBeCloseTo(23);
      expect(status).toContain("lv:up");
      // a set point command: written as 245, confirmed when the device reads back 24.5
      expect(await engine.write("sp", 24.5)).toEqual({ ok: true });
      expect(dev.hold[100]).toBe(245);
      // a breaker command goes to its coil; the device never reflects it on the input, so it is not confirmed
      const r = await engine.write("acb", "open");
      expect(dev.coils[7]).toBe(false);
      expect(r.ok).toBe(false);
      expect(r.reason).toMatch(/still reports closed/);
      // the device stops answering: points go bad, the connection is down
      dev.setSilent(true);
      expect(await until(() => seen.get("kw")?.q === "bad", 3000)).toBe(true);
      expect(await until(() => status.includes("lv:down"), 3000)).toBe(true);
    } finally {
      engine.stop();
      dev.server.close();
    }
  });
});

describe("HTTP / JSON driver", () => {
  it("polls a vendor API, shares one request per path, and confirms a command by reading back", async (ctx) => {
    if (!(await loopbackTcp())) return ctx.skip();
    const unit = { setpoint: 23, roomTemp: 24.6, power: "on" };
    let gets = 0;
    const api = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/units/AC-03") {
        gets++;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ data: unit }));
      } else if (req.method === "PUT" && req.url === "/api/v1/units/AC-03") {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => { Object.assign(unit, JSON.parse(body)); res.end("{}"); });
      } else { res.statusCode = 404; res.end(); }
    });
    const port = await new Promise<number>((r) => api.listen(0, "127.0.0.1", () => r((api.address() as net.AddressInfo).port)));
    const { config } = validateFieldConfig({
      connections: { vendor: { protocol: "http", baseUrl: `http://127.0.0.1:${port}`, pollMs: 150 } },
      points: {
        rt: { conn: "vendor", path: "/api/v1/units/AC-03", json: "/data/roomTemp" },
        sp: { conn: "vendor", path: "/api/v1/units/AC-03", json: "/data/setpoint", write: { method: "PUT", body: { setpoint: "$value" } } },
        on: { conn: "vendor", path: "/api/v1/units/AC-03", json: "/data/power", map: { on: "true", off: "false" } },
      },
    }, () => true);
    const seen = new Map<string, unknown>();
    const engine = new FieldEngine(config, new Map([["rt", { id: "rt", type: "number" }], ["sp", { id: "sp", type: "number" }], ["on", { id: "on", type: "string" }]]), { value: (id, v) => seen.set(id, v), status: () => undefined });
    try {
      engine.start();
      expect(await until(() => seen.get("rt") === 24.6 && seen.get("sp") === 23)).toBe(true);
      const before = gets;
      await sleep(400);
      expect(gets - before).toBeLessThanOrEqual(4); // three points, one request per poll
      expect(await engine.write("sp", 21.5)).toEqual({ ok: true });
      expect(unit.setpoint).toBe(21.5);
    } finally {
      engine.stop();
      api.close();
    }
  });
});

describe("field driver process and watchdog (S7)", () => {
  it("applies the process's values to field-owned points, ignores the simulator there, and restarts a crashed or hung process", async () => {
    const reg = buildRegistry(devicesFile.devices);
    const db = new TagDB(reg, () => Date.now());
    const events = new EventLog(() => Date.now());
    const monitor = new SystemMonitor(db, events, "");
    const id = "RF.LV.EN.EMI1.kw";
    const sup = new FieldSupervisor({ connections: { stub: { protocol: "http", baseUrl: "http://stub" } }, points: { [id]: { conn: "stub", path: "/x" } } }, reg, db, events, monitor, { entry: path.join(here, "fixtures/stub-worker.mjs"), execArgv: [] });
    try {
      sup.start();
      expect(await until(() => db.num(id) === 42)).toBe(true);
      expect(monitor.field).toBe("running");
      db.set(id, 7); // the simulator writing over a field point is ignored
      expect(db.num(id)).toBe(42);
      expect(await sup.write(id, 50)).toEqual({ ok: true, reason: undefined });
      // the process crashes: its points go bad, the watchdog restarts it after a second
      (sup as unknown as { child: { send(m: unknown): void } }).child.send({ t: "crash" });
      expect(await until(() => monitor.field === "restarting", 2000)).toBe(true);
      expect(db.quality[db.idx(id)]).toBe(QUALITY_CODES.indexOf("bad"));
      expect(await until(() => monitor.field === "running", 4000)).toBe(true);
      // it stops sending its heartbeat: killed after 5 s and started again
      (sup as unknown as { child: { send(m: unknown): void } }).child.send({ t: "hang" });
      expect(await until(() => events.recent().some((e) => e.text.startsWith("Field driver process stopped answering")), 8000)).toBe(true);
      expect(await until(() => monitor.field === "running", 5000)).toBe(true);
    } finally {
      sup.stop();
    }
  }, 25_000);
});
