import net from "node:net";
import type { Quality, Scalar } from "@bms/shared";
import { type BacnetConn, type BacnetMap, type FieldAction, type FieldConfig, type HttpConn, type HttpMap, type ModbusConn, type ModbusMap, type PointMap } from "./field-config";
import { decode, encode, ModbusTcpClient, sizeOf } from "./modbus";

/**
 * The field drivers at work (runs in the field-driver process, S7): polls every connection in field.json (BACnet devices
 * through the BACnet bridge, which subscribes to their changes), turns raw readings into point values (scale, offset,
 * enum maps), reports a connection that stops answering (its points go "bad"), and carries out commands, confirmed by
 * reading the value back from the device.
 */
export interface PointMeta {
  id: string;
  type: "number" | "bool" | "enum" | "string";
  enum?: string[];
}
export interface EngineOut {
  value(id: string, v: Scalar, q: Quality, ts?: number): void;
  status(conn: string, state: "up" | "down", detail?: string): void;
}
export interface WriteOutcome {
  ok: boolean;
  reason?: string;
}

const CONFIRM_MS = 3000;

/** a raw reading as the point's value: scale and offset for numbers, a lookup for states */
export function toValue(raw: number | boolean, m: PointMap, meta: PointMeta): Scalar {
  if (m.map) {
    // a bit may be mapped as "true"/"false" or as "1"/"0"
    const keys = typeof raw === "boolean" ? [String(raw), raw ? "1" : "0"] : [String(raw), raw === 1 ? "true" : raw === 0 ? "false" : ""];
    for (const k of keys) if (k && k in m.map) return m.map[k];
    return null;
  }
  if (meta.type === "bool") return typeof raw === "boolean" ? raw : raw !== 0;
  if (typeof raw === "boolean") return raw ? 1 : 0;
  return raw * (m.scale ?? 1) + (m.offset ?? 0);
}
/** a command value as the raw value to send (the inverse of toValue) */
export function toRaw(v: Scalar, m: PointMap): number | null {
  if (m.map) {
    const k = Object.entries(m.map).find(([, s]) => s === v)?.[0];
    if (k === undefined) return null;
    return k === "true" ? 1 : k === "false" ? 0 : Number(k);
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "number") return null;
  return (v - (m.offset ?? 0)) / (m.scale ?? 1);
}
const same = (a: Scalar, b: Scalar) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-4) : a === b);

// ---------------------------------------------------------------- Modbus TCP
interface MbPoint { id: string; m: ModbusMap; meta: PointMeta }
interface Block { unit: number; table: ModbusMap["table"]; start: number; count: number; points: MbPoint[] }
/** contiguous addresses read together: at most 120 registers (or 1600 bits) per request, gaps up to 8 bridged */
export function planBlocks(points: MbPoint[]): Block[] {
  const groups = new Map<string, MbPoint[]>();
  for (const p of points) {
    const k = `${p.m.unit ?? 1}|${p.m.table}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(p);
  }
  const out: Block[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.m.address - b.m.address);
    const bits = list[0].m.table === "coil" || list[0].m.table === "discrete";
    const max = bits ? 1600 : 120;
    let cur: Block | null = null;
    for (const p of list) {
      const size = bits ? 1 : sizeOf(p.m.type ?? "u16");
      const end = p.m.address + size;
      if (cur && p.m.address - (cur.start + cur.count) <= 8 && end - cur.start <= max) {
        cur.count = Math.max(cur.count, end - cur.start);
        cur.points.push(p);
      } else {
        cur = { unit: p.m.unit ?? 1, table: p.m.table, start: p.m.address, count: size, points: [p] };
        out.push(cur);
      }
    }
  }
  return out;
}

class ModbusConnection {
  private client: ModbusTcpClient;
  private blocks: Block[];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private up: boolean | null = null;
  private stopped = false;
  constructor(readonly name: string, private conn: ModbusConn, private points: MbPoint[], private out: EngineOut) {
    this.client = new ModbusTcpClient(conn.host, conn.port ?? 502, conn.timeoutMs ?? 1500);
    this.blocks = planBlocks(points);
  }
  start() {
    void this.cycle();
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.client.close();
  }
  private async readBlock(b: Block): Promise<void> {
    const now = Date.now();
    if (b.table === "coil" || b.table === "discrete") {
      const bits = await this.client.readBits(b.unit, b.table === "coil" ? 1 : 2, b.start, b.count);
      for (const p of b.points) this.out.value(p.id, toValue(bits[p.m.address - b.start], p.m, p.meta), "good", now);
      return;
    }
    const regs = await this.client.readRegisters(b.unit, b.table === "holding" ? 3 : 4, b.start, b.count);
    for (const p of b.points) {
      const off = p.m.address - b.start;
      const raw = p.m.bit !== undefined ? (regs[off] >> p.m.bit) & 1 : decode(regs.slice(off, off + sizeOf(p.m.type ?? "u16")), p.m.type ?? "u16", p.m.wordOrder);
      this.out.value(p.id, toValue(p.m.bit !== undefined ? raw === 1 : raw, p.m, p.meta), "good", now);
    }
  }
  private async cycle() {
    if (this.stopped) return;
    let failed: Error | null = null;
    for (const b of this.blocks) {
      try {
        await this.readBlock(b);
      } catch (e) {
        failed = e as Error;
        for (const p of b.points) this.out.value(p.id, null, "bad");
        if (!this.client.connected) {
          // the device is gone: every block of this connection is bad until it answers again
          for (const bb of this.blocks) for (const p of bb.points) this.out.value(p.id, null, "bad");
          break;
        }
      }
    }
    const up = !failed;
    if (up !== this.up) {
      this.up = up;
      this.out.status(this.name, up ? "up" : "down", failed?.message);
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.cycle(), up ? this.conn.pollMs ?? 1000 : Math.max(this.conn.pollMs ?? 1000, 3000));
  }
  /** a command: write, then read back until the device reports the value (or give up after 3 s) */
  async write(p: MbPoint, v: Scalar): Promise<WriteOutcome> {
    if (p.m.write === false) return { ok: false, reason: "This point is read-only in the field configuration" };
    const raw = toRaw(v, p.m);
    if (raw === null) return { ok: false, reason: `No raw value for "${String(v)}" in the point's map` };
    const table = p.m.write?.table ?? (p.m.table === "coil" ? "coil" : p.m.table === "holding" ? "holding" : null);
    const address = p.m.write?.address ?? p.m.address;
    if (!table) return { ok: false, reason: "A discrete input or input register cannot be written: give a write address" };
    try {
      if (table === "coil") await this.client.writeCoil(p.m.unit ?? 1, address, raw !== 0);
      else if (p.m.bit !== undefined) {
        // one bit of a register: read, change the bit, write back
        const [cur] = await this.client.readRegisters(p.m.unit ?? 1, 3, address, 1);
        await this.client.writeRegisters(p.m.unit ?? 1, address, [raw ? cur | (1 << p.m.bit) : cur & ~(1 << p.m.bit)]);
      } else await this.client.writeRegisters(p.m.unit ?? 1, address, encode(raw, p.m.type ?? "u16", p.m.wordOrder));
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
    const until = Date.now() + CONFIRM_MS;
    const block = { unit: p.m.unit ?? 1, table: p.m.table, start: p.m.address, count: p.m.table === "coil" || p.m.table === "discrete" ? 1 : sizeOf(p.m.type ?? "u16"), points: [p] };
    let seen: Scalar = null;
    const tap: EngineOut = { value: (_id, val) => { seen = val; }, status: () => undefined };
    const real = this.out;
    while (Date.now() < until) {
      try {
        this.out = tap;
        await this.readBlock(block);
      } catch {
        /* keep trying until the deadline */
      } finally {
        this.out = real;
      }
      if (same(seen, v)) {
        this.out.value(p.id, seen, "good", Date.now());
        return { ok: true };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, reason: `Written, but the device still reports ${String(seen)}` };
  }
}

// ---------------------------------------------------------------- HTTP / JSON (vendor APIs)
interface HttpPoint { id: string; m: HttpMap; meta: PointMeta }
/** RFC 6901 JSON pointer ("" is the whole document) */
export function pointer(doc: unknown, ptr: string): unknown {
  if (!ptr) return doc;
  let cur: unknown = doc;
  for (const raw of ptr.replace(/^\//, "").split("/")) {
    const k = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
const fill = (tpl: unknown, v: unknown): unknown => (tpl === "$value" ? v : Array.isArray(tpl) ? tpl.map((x) => fill(x, v)) : tpl && typeof tpl === "object" ? Object.fromEntries(Object.entries(tpl).map(([k, x]) => [k, fill(x, v)])) : tpl);

class HttpConnection {
  private byPath = new Map<string, HttpPoint[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private up: boolean | null = null;
  private stopped = false;
  constructor(readonly name: string, private conn: HttpConn, points: HttpPoint[], private out: EngineOut) {
    for (const p of points) {
      if (!this.byPath.has(p.m.path)) this.byPath.set(p.m.path, []);
      this.byPath.get(p.m.path)!.push(p);
    }
  }
  start() {
    void this.cycle();
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
  private async get(path: string): Promise<unknown> {
    const res = await fetch(this.conn.baseUrl + path, { headers: { accept: "application/json", ...(this.conn.headers ?? {}) }, signal: AbortSignal.timeout(this.conn.timeoutMs ?? 4000) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }
  private apply(points: HttpPoint[], doc: unknown, now: number) {
    for (const p of points) {
      const raw = pointer(doc, p.m.json ?? "");
      if (typeof raw === "number" || typeof raw === "boolean") this.out.value(p.id, toValue(raw, p.m, p.meta), "good", now);
      else if (typeof raw === "string") this.out.value(p.id, p.m.map ? p.m.map[raw] ?? null : p.meta.type === "number" ? Number(raw) : raw, "good", now);
      else this.out.value(p.id, null, "bad");
    }
  }
  private async cycle() {
    if (this.stopped) return;
    let failed: Error | null = null;
    for (const [path, points] of this.byPath) {
      try {
        this.apply(points, await this.get(path), Date.now());
      } catch (e) {
        failed = e as Error;
        for (const p of points) this.out.value(p.id, null, "bad");
      }
    }
    const up = !failed;
    if (up !== this.up) {
      this.up = up;
      this.out.status(this.name, up ? "up" : "down", failed?.message);
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.cycle(), this.conn.pollMs ?? 5000);
  }
  async write(p: HttpPoint, v: Scalar): Promise<WriteOutcome> {
    if (p.m.write === false || !p.m.write) return { ok: false, reason: "This point has no command in the field configuration" };
    const raw = p.m.map ? Object.entries(p.m.map).find(([, s]) => s === v)?.[0] ?? null : toRaw(v, p.m);
    if (raw === null) return { ok: false, reason: `No raw value for "${String(v)}"` };
    const w = p.m.write;
    try {
      const res = await fetch(this.conn.baseUrl + (w.path ?? p.m.path), {
        method: w.method ?? "PUT",
        headers: { "content-type": "application/json", ...(this.conn.headers ?? {}) },
        body: JSON.stringify(fill(w.body ?? { value: "$value" }, raw)),
        signal: AbortSignal.timeout(this.conn.timeoutMs ?? 4000),
      });
      if (!res.ok) return { ok: false, reason: `Device answered HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
    const until = Date.now() + CONFIRM_MS;
    let seen: Scalar = null;
    while (Date.now() < until) {
      try {
        const doc = await this.get(p.m.path);
        const r = pointer(doc, p.m.json ?? "");
        seen = typeof r === "number" || typeof r === "boolean" ? toValue(r, p.m, p.meta) : typeof r === "string" ? (p.m.map ? p.m.map[r] ?? null : r) : null;
        if (same(seen, v)) {
          this.apply(this.byPath.get(p.m.path) ?? [p], doc, Date.now());
          return { ok: true };
        }
      } catch {
        /* keep trying until the deadline */
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    return { ok: false, reason: `Sent, but the device still reports ${String(seen)}` };
  }
}


// ---------------------------------------------------------------- BACnet/IP, through the bridge (apps/bacnet-bridge)
interface BnPoint { id: string; m: BacnetMap; meta: PointMeta }
interface BridgeReply { ok: boolean; reason?: string; value?: unknown }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** a value from the bridge (enumerations by their BACnet names: "active", "pre-alarm"; numbers; text) as the point's value */
export function fromBacnet(raw: unknown, m: BacnetMap, meta: PointMeta): Scalar {
  if (raw === null || raw === undefined) return null;
  if (m.map) {
    const s = m.map[String(raw)];
    if (s === undefined) return null;
    if (meta.type === "bool") return s === "true" || s === "1" ? true : s === "false" || s === "0" ? false : null;
    if (meta.type === "number") return Number.isFinite(Number(s)) ? Number(s) : null;
    return s;
  }
  if (meta.type === "bool") return typeof raw === "boolean" ? raw : raw === "active" ? true : raw === "inactive" ? false : typeof raw === "number" ? raw !== 0 : null;
  if (meta.type === "number") {
    const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : typeof raw === "boolean" ? Number(raw) : NaN;
    return Number.isFinite(n) ? n * (m.scale ?? 1) + (m.offset ?? 0) : null;
  }
  if (meta.type === "enum") return meta.enum?.includes(String(raw)) ? String(raw) : null;
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}
/** a command value as the bridge writes it (the inverse of fromBacnet); null relinquishes; undefined: no such value */
export function toBacnet(v: Scalar, m: BacnetMap, meta: PointMeta): string | number | boolean | null | undefined {
  if (v === null) return null;
  if (m.map) {
    const k = Object.entries(m.map).find(([, s]) => s === String(v))?.[0];
    if (k === undefined) return undefined;
    return /^-?\d+(\.\d+)?$/.test(k) ? Number(k) : k;
  }
  if (meta.type === "bool") return v ? "active" : "inactive";
  if (typeof v === "number") return (v - (m.offset ?? 0)) / (m.scale ?? 1);
  return v;
}

/**
 * One BACnet device, over one TCP connection to the bridge (JSON, one message per line). The bridge subscribes to the
 * device's changes of value and sends them as they happen, with integrity reads in between; this side turns them into
 * point values and sends commands. A lost bridge or device turns the points "bad"; the connection is retried.
 */
class BacnetConnection {
  private sock: net.Socket | null = null;
  private buf = "";
  private rid = 0;
  private pending = new Map<number, (r: BridgeReply) => void>();
  private byId = new Map<string, BnPoint>();
  private up: boolean | null = null;
  private ready = false;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private lastIn = 0;
  private wait = 1000;
  constructor(readonly name: string, private conn: BacnetConn, points: BnPoint[], private out: EngineOut) {
    for (const p of points) this.byId.set(p.id, p);
  }
  private get device() {
    return { name: this.name, address: this.conn.address, instance: this.conn.instance };
  }
  start() {
    this.connect();
    this.ping = setInterval(() => this.heartbeat(), 5000);
  }
  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.ping) clearInterval(this.ping);
    this.sock?.destroy();
  }
  private connect() {
    if (this.stopped) return;
    const i = this.conn.bridge.lastIndexOf(":");
    const s = net.connect({ host: this.conn.bridge.slice(0, i), port: Number(this.conn.bridge.slice(i + 1)) });
    this.sock = s;
    this.buf = "";
    this.ready = false;
    s.setNoDelay(true);
    s.on("connect", () => {
      this.lastIn = Date.now();
      this.send({ t: "hello", key: process.env.BMS_BRIDGE_KEY ?? "", client: "bms-gateway" });
    });
    s.on("data", (d) => this.onData(d));
    s.on("error", () => undefined); // "close" follows
    s.on("close", () => this.onClose(s));
  }
  private onClose(s: net.Socket) {
    if (this.sock !== s) return;
    this.sock = null;
    this.ready = false;
    this.lost(`BACnet bridge ${this.conn.bridge} not reachable`);
    if (this.stopped) return;
    this.retry = setTimeout(() => this.connect(), this.wait);
    this.wait = Math.min(this.wait * 2, 10_000);
  }
  private lost(why: string) {
    for (const id of this.byId.keys()) this.out.value(id, null, "bad");
    if (this.up !== false) {
      this.up = false;
      this.out.status(this.name, "down", why);
    }
    for (const done of this.pending.values()) done({ ok: false, reason: why });
    this.pending.clear();
  }
  private heartbeat() {
    if (!this.sock || this.stopped) return;
    if (Date.now() - this.lastIn > 15_000) return void this.sock.destroy(); // a hung bridge: connect again
    this.send({ t: "ping", at: Date.now() });
  }
  private send(m: unknown) {
    this.sock?.write(JSON.stringify(m) + "\n");
  }
  private onData(d: Buffer) {
    this.lastIn = Date.now();
    this.buf += d.toString("utf8");
    for (let nl = this.buf.indexOf("\n"); nl >= 0; nl = this.buf.indexOf("\n")) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      try {
        this.onMessage(JSON.parse(line) as Record<string, unknown>);
      } catch {
        /* not a message: skip the line */
      }
    }
    if (this.buf.length > 4_000_000) this.sock?.destroy();
  }
  private onMessage(m: Record<string, unknown>) {
    if (m.t === "hello") {
      if (!m.ok) {
        this.wait = 30_000;
        this.lost(`BACnet bridge refused the gateway: ${String(m.reason ?? "wrong key")} (BMS_BRIDGE_KEY)`);
        return void this.sock?.destroy();
      }
      this.wait = 1000;
      this.ready = true;
      const c = this.conn;
      this.send({ t: "watch", device: this.device, cov: c.cov !== false, pollMs: c.pollMs, integrityMs: c.integrityMs, timeoutMs: c.timeoutMs, points: [...this.byId.values()].map((p) => ({ id: p.id, object: p.m.object, property: p.m.property, index: p.m.index })) });
    } else if (m.t === "values") {
      for (const [id, raw, q, ts] of m.rows as [string, unknown, string, number][]) {
        const p = this.byId.get(id);
        if (!p) continue;
        if (q === "bad") {
          this.out.value(id, null, "bad");
          continue;
        }
        // a state the map does not know (a "tamper" the site did not map, say) shows as unknown, not frozen
        const v = fromBacnet(raw, p.m, p.meta);
        this.out.value(id, v, v === null ? "bad" : q === "manual" ? "manual" : "good", typeof ts === "number" ? ts : Date.now());
      }
    } else if (m.t === "device") {
      const up = m.state === "up";
      if (up !== this.up) {
        this.up = up;
        this.out.status(this.name, up ? "up" : "down", m.detail ? String(m.detail) : undefined);
      }
    } else if (m.t === "result") {
      const done = this.pending.get(Number(m.rid));
      if (done) {
        this.pending.delete(Number(m.rid));
        done({ ok: Boolean(m.ok), reason: m.reason ? String(m.reason) : undefined, value: m.value });
      }
    }
  }
  private request(m: Record<string, unknown>): Promise<BridgeReply> {
    if (!this.sock || !this.ready) return Promise.resolve({ ok: false, reason: `BACnet bridge ${this.conn.bridge} not connected` });
    const rid = ++this.rid;
    return new Promise((resolve) => {
      this.pending.set(rid, resolve);
      this.send({ ...m, rid, device: this.device });
      setTimeout(() => {
        if (this.pending.delete(rid)) resolve({ ok: false, reason: "No reply from the BACnet bridge" });
      }, (this.conn.timeoutMs ?? 4000) + 2000);
    });
  }
  /** read until the device reports what was commanded, or give up after 3 s */
  private async confirm(object: string, property: string, index: number | undefined, ok: (raw: unknown) => boolean): Promise<WriteOutcome> {
    const until = Date.now() + CONFIRM_MS;
    let seen: unknown = null;
    while (Date.now() < until) {
      const r = await this.request({ t: "read", object, property, index });
      if (r.ok) {
        seen = r.value;
        if (ok(r.value)) return { ok: true };
      }
      await sleep(250);
    }
    return { ok: false, reason: `Written, but the device still reports ${JSON.stringify(seen)}` };
  }
  /** a point command: WriteProperty at the mapped priority (8 by default), confirmed by reading the point back */
  async write(p: BnPoint, v: Scalar): Promise<WriteOutcome> {
    if (p.m.write === false) return { ok: false, reason: "This point is read-only in the field configuration" };
    const raw = toBacnet(v, p.m, p.meta);
    if (raw === undefined) return { ok: false, reason: `No BACnet value for "${String(v)}" in the point's map` };
    const w = p.m.write ?? {};
    const r = await this.request({ t: "write", object: w.object ?? p.m.object, property: w.property ?? p.m.property ?? "present-value", value: raw, priority: w.priority ?? 8, index: w.object ? undefined : p.m.index });
    if (!r.ok) return { ok: false, reason: r.reason };
    return this.confirm(p.m.object, p.m.property ?? "present-value", p.m.index, (x) => same(fromBacnet(x, p.m, p.meta), v));
  }
  /** a panel command: a LifeSafetyOperation (answered by the panel), or a write confirmed by reading it back */
  async action(spec: FieldAction, object: string | undefined, user: string): Promise<WriteOutcome> {
    if ("operation" in spec) {
      const r = await this.request({ t: "operate", op: spec.operation, object: spec.object, source: `BMS ${user}` });
      if (r.ok) return { ok: true };
      // a panel refuses a reset while a device is still in alarm; say so in the operator's words, with the panel's code
      const refused = /refused (reset[a-z-]*): (.*)$/.exec(r.reason ?? "");
      return { ok: false, reason: refused ? `The fire panel refused the ${refused[1].replace("-", " ")}, usually because a detector still senses smoke (${refused[2]})` : r.reason };
    }
    const target = spec.write.object === "$device" ? object : spec.write.object;
    if (!target) return { ok: false, reason: "No BACnet object for this device in the field configuration" };
    const property = spec.write.property ?? "present-value";
    const r = await this.request({ t: "write", object: target, property, value: spec.write.value, priority: spec.write.priority ?? 8 });
    if (!r.ok) return { ok: false, reason: r.reason };
    if (spec.confirm === false) return { ok: true };
    return this.confirm(target, property, undefined, (x) => String(x) === String(spec.write.value));
  }
}

// ---------------------------------------------------------------- the engine
export class FieldEngine {
  private mb = new Map<string, ModbusConnection>();
  private http = new Map<string, HttpConnection>();
  private bn = new Map<string, BacnetConnection>();
  private where = new Map<string, { conn: string; p: MbPoint | HttpPoint | BnPoint }>();

  constructor(private config: FieldConfig, meta: Map<string, PointMeta>, out: EngineOut) {
    const perConn = new Map<string, (MbPoint | HttpPoint | BnPoint)[]>();
    for (const [id, m] of Object.entries(config.points)) {
      const mt = meta.get(id);
      if (!mt) continue;
      if (!perConn.has(m.conn)) perConn.set(m.conn, []);
      const p = { id, m, meta: mt } as MbPoint | HttpPoint | BnPoint;
      perConn.get(m.conn)!.push(p);
      this.where.set(id, { conn: m.conn, p });
    }
    for (const [name, list] of perConn) {
      const c = config.connections[name];
      if (c.protocol === "modbus-tcp") this.mb.set(name, new ModbusConnection(name, c, list as MbPoint[], out));
      else if (c.protocol === "http") this.http.set(name, new HttpConnection(name, c, list as HttpPoint[], out));
      else this.bn.set(name, new BacnetConnection(name, c, list as BnPoint[], out));
    }
  }
  start() {
    for (const c of [...this.mb.values(), ...this.http.values(), ...this.bn.values()]) c.start();
  }
  stop() {
    for (const c of [...this.mb.values(), ...this.http.values(), ...this.bn.values()]) c.stop();
  }
  async write(id: string, v: Scalar): Promise<WriteOutcome> {
    const w = this.where.get(id);
    if (!w) return { ok: false, reason: "Not a field point" };
    const mb = this.mb.get(w.conn);
    if (mb) return mb.write(w.p as MbPoint, v);
    const h = this.http.get(w.conn);
    if (h) return h.write(w.p as HttpPoint, v);
    const b = this.bn.get(w.conn);
    if (b) return b.write(w.p as BnPoint, v);
    return { ok: false, reason: "No connection" };
  }
  /** a panel command on a connection (fire panel acknowledge, silence, reset; disable a detector) */
  async action(conn: string, spec: FieldAction, object: string | undefined, user: string): Promise<WriteOutcome> {
    const b = this.bn.get(conn);
    if (!b) return { ok: false, reason: `Field connection "${conn}" has no points configured, or is not BACnet` };
    return b.action(spec, object, user);
  }
}
