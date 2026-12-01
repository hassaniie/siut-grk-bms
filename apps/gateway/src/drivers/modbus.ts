import net from "node:net";
import type { ModbusType } from "./field-config";

/**
 * Modbus TCP client (no dependencies): MBAP framing, function codes 1–6 and 16, exception replies, timeouts. One
 * request at a time per connection, which every Modbus gateway and serial converter accepts. Modbus RTU devices on
 * RS-485 are reached through a Modbus TCP gateway (the usual arrangement in a BMS panel).
 */
export class ModbusError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}
const EXCEPTIONS: Record<number, string> = { 1: "illegal function", 2: "illegal data address", 3: "illegal data value", 4: "server device failure", 6: "server busy", 10: "gateway path unavailable", 11: "gateway target did not respond" };

export class ModbusTcpClient {
  private sock: net.Socket | null = null;
  private connecting: Promise<void> | null = null;
  private tid = 0;
  private buf = Buffer.alloc(0);
  private pending: { tid: number; resolve: (pdu: Buffer) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly host: string, readonly port = 502, readonly timeoutMs = 1500) {}

  get connected() {
    return Boolean(this.sock && !this.sock.destroyed && !this.connecting);
  }

  private connect(): Promise<void> {
    if (this.sock && !this.sock.destroyed) return this.connecting ?? Promise.resolve();
    this.connecting = new Promise<void>((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const t = setTimeout(() => { s.destroy(); reject(new ModbusError(`no connection to ${this.host}:${this.port} within ${this.timeoutMs} ms`)); }, this.timeoutMs);
      s.setNoDelay(true);
      s.once("connect", () => { clearTimeout(t); this.connecting = null; resolve(); });
      s.once("error", (e) => { clearTimeout(t); this.connecting = null; this.fail(new ModbusError(`${this.host}:${this.port}: ${e.message}`)); reject(new ModbusError(`${this.host}:${this.port}: ${e.message}`)); });
      s.on("close", () => { this.fail(new ModbusError(`${this.host}:${this.port}: connection closed`)); if (this.sock === s) this.sock = null; });
      s.on("data", (d) => this.onData(d));
      this.sock = s;
      this.buf = Buffer.alloc(0);
    });
    return this.connecting;
  }
  private fail(e: Error) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.reject(e);
  }
  private onData(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 7) {
      const len = this.buf.readUInt16BE(4);
      if (this.buf.length < 6 + len) return;
      const frame = this.buf.subarray(0, 6 + len);
      this.buf = this.buf.subarray(6 + len);
      const tid = frame.readUInt16BE(0);
      const p = this.pending;
      if (!p || p.tid !== tid) continue; // a late answer to a request that timed out
      this.pending = null;
      clearTimeout(p.timer);
      const pdu = frame.subarray(7);
      if (pdu[0] & 0x80) p.reject(new ModbusError(`Modbus exception ${pdu[1]} (${EXCEPTIONS[pdu[1]] ?? "unknown"})`, pdu[1]));
      else p.resolve(Buffer.from(pdu));
    }
  }

  /** one request: answers with the reply's PDU (function code first); serialised per connection */
  request(unit: number, pdu: Buffer): Promise<Buffer> {
    const run = async () => {
      await this.connect();
      const tid = (this.tid = (this.tid + 1) & 0xffff);
      const head = Buffer.alloc(7);
      head.writeUInt16BE(tid, 0);
      head.writeUInt16BE(0, 2);
      head.writeUInt16BE(pdu.length + 1, 4);
      head.writeUInt8(unit, 6);
      return new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.pending?.tid === tid) this.pending = null;
          // a device that stops answering is dropped, so the next request reconnects
          this.sock?.destroy();
          reject(new ModbusError(`${this.host}:${this.port} unit ${unit}: no answer within ${this.timeoutMs} ms`));
        }, this.timeoutMs);
        this.pending = { tid, resolve, reject, timer };
        this.sock!.write(Buffer.concat([head, pdu]));
      });
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async readBits(unit: number, fc: 1 | 2, address: number, count: number): Promise<boolean[]> {
    const pdu = Buffer.alloc(5);
    pdu.writeUInt8(fc, 0);
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(count, 3);
    const r = await this.request(unit, pdu);
    if (r[0] !== fc || r.length < 2 + Math.ceil(count / 8)) throw new ModbusError("malformed reply");
    const out: boolean[] = [];
    for (let i = 0; i < count; i++) out.push(Boolean((r[2 + (i >> 3)] >> (i & 7)) & 1));
    return out;
  }
  async readRegisters(unit: number, fc: 3 | 4, address: number, count: number): Promise<number[]> {
    const pdu = Buffer.alloc(5);
    pdu.writeUInt8(fc, 0);
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(count, 3);
    const r = await this.request(unit, pdu);
    if (r[0] !== fc || r[1] !== count * 2 || r.length < 2 + count * 2) throw new ModbusError("malformed reply");
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(r.readUInt16BE(2 + i * 2));
    return out;
  }
  async writeCoil(unit: number, address: number, on: boolean) {
    const pdu = Buffer.alloc(5);
    pdu.writeUInt8(5, 0);
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(on ? 0xff00 : 0, 3);
    await this.request(unit, pdu);
  }
  async writeRegisters(unit: number, address: number, values: number[]) {
    if (values.length === 1) {
      const pdu = Buffer.alloc(5);
      pdu.writeUInt8(6, 0);
      pdu.writeUInt16BE(address, 1);
      pdu.writeUInt16BE(values[0] & 0xffff, 3);
      await this.request(unit, pdu);
      return;
    }
    const pdu = Buffer.alloc(6 + values.length * 2);
    pdu.writeUInt8(16, 0);
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(values.length, 3);
    pdu.writeUInt8(values.length * 2, 5);
    values.forEach((v, i) => pdu.writeUInt16BE(v & 0xffff, 6 + i * 2));
    await this.request(unit, pdu);
  }
  close() {
    this.sock?.destroy();
    this.sock = null;
  }
}

/** registers a value of this type takes */
export const sizeOf = (t: ModbusType) => (t === "u32" || t === "s32" || t === "f32" ? 2 : 1);

/** a value from 16-bit registers (big-endian bytes; `wordOrder` says which register holds the high word) */
export function decode(regs: number[], type: ModbusType, wordOrder: "big" | "little" = "big"): number {
  if (type === "bool") return regs[0] ? 1 : 0;
  if (type === "u16") return regs[0];
  if (type === "s16") return regs[0] >= 0x8000 ? regs[0] - 0x10000 : regs[0];
  const [hi, lo] = wordOrder === "big" ? [regs[0], regs[1]] : [regs[1], regs[0]];
  const b = Buffer.alloc(4);
  b.writeUInt16BE(hi, 0);
  b.writeUInt16BE(lo, 2);
  return type === "u32" ? b.readUInt32BE(0) : type === "s32" ? b.readInt32BE(0) : b.readFloatBE(0);
}
/** registers for a value (the inverse of decode) */
export function encode(v: number, type: ModbusType, wordOrder: "big" | "little" = "big"): number[] {
  if (type === "bool") return [v ? 1 : 0];
  if (type === "u16" || type === "s16") return [Math.round(v) & 0xffff];
  const b = Buffer.alloc(4);
  if (type === "u32") b.writeUInt32BE(Math.round(v) >>> 0, 0);
  else if (type === "s32") b.writeInt32BE(Math.round(v), 0);
  else b.writeFloatBE(v, 0);
  const hi = b.readUInt16BE(0), lo = b.readUInt16BE(2);
  return wordOrder === "big" ? [hi, lo] : [lo, hi];
}
