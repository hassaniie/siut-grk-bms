import fs from "node:fs";
import type { Scalar } from "@bms/shared";

/**
 * The site's field configuration (`data/field.json`): which points come from real devices, over which connection,
 * at which address. Points not listed stay with the simulator (demo) or show no data (a real installation), so
 * devices can be connected one at a time during commissioning. See docs/INTEGRATION.md, "Field drivers".
 *
 * Modbus addresses are protocol addresses (0-based): holding register 40001 is { table: "holding", address: 0 }.
 * BACnet objects are named as in the device's EDE list ("life-safety-point,12"); panel commands go in "actions".
 */
export type ModbusTable = "coil" | "discrete" | "holding" | "input";
export type ModbusType = "bool" | "u16" | "s16" | "u32" | "s32" | "f32";

export interface ModbusConn {
  protocol: "modbus-tcp";
  host: string;
  port?: number;
  pollMs?: number;
  timeoutMs?: number;
}
export interface HttpConn {
  protocol: "http";
  baseUrl: string;
  pollMs?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
}
/** a BACnet/IP device, reached through the BACnet bridge (apps/bacnet-bridge, Python + bacpypes3) */
export interface BacnetConn {
  protocol: "bacnet";
  /** the bridge, host:port (default 127.0.0.1:47900); BMS_BRIDGE_KEY must match the bridge's */
  bridge: string;
  /** the device's BACnet/IP address: "10.20.4.40", "10.20.4.40:47808", or "network:mac" behind a BACnet router */
  address: string;
  /** its device instance, checked on first contact (a wrong address is reported, not read) */
  instance?: number;
  /** subscribe to changes of value (default true); objects that refuse are polled */
  cov?: boolean;
  /** polling of what COV does not cover (default 1000 ms) */
  pollMs?: number;
  /** everything read again, COV or not (default 30 s) */
  integrityMs?: number;
  timeoutMs?: number;
}
export type FieldConn = ModbusConn | HttpConn | BacnetConn;

interface Mapping {
  conn: string;
  /** raw × scale + offset */
  scale?: number;
  offset?: number;
  /** raw value (as text) → enum state, e.g. { "0": "open", "1": "closed" } or { "true": "closed", "false": "open" } */
  map?: Record<string, string>;
}
export interface ModbusMap extends Mapping {
  unit?: number;
  table: ModbusTable;
  address: number;
  type?: ModbusType;
  /** for 32-bit values: which register holds the high word ("big": the first) */
  wordOrder?: "big" | "little";
  /** a single bit (0–15) of a holding or input register, e.g. a status word */
  bit?: number;
  /** where commands go, when not the same address; false: read-only */
  write?: { table?: "coil" | "holding"; address?: number } | false;
}
export interface HttpMap extends Mapping {
  /** GET path under the connection's baseUrl (points on one path share one request) */
  path: string;
  /** JSON pointer into the answer, e.g. "/data/temperature" (RFC 6901) */
  json?: string;
  /** a command: method, path and a body in which "$value" is replaced by the value; false: read-only */
  write?: { method?: "PUT" | "POST" | "PATCH"; path?: string; body?: unknown } | false;
}
export interface BacnetMap extends Mapping {
  /** the object, "type,instance" as in the panel's EDE list: "life-safety-point,12", "binary-value,3" */
  object: string;
  /** default present-value; e.g. direct-reading for a detector's analog value */
  property?: string;
  /** an array element of the property */
  index?: number;
  /** where commands go when not the same object and property, at a priority 1–16 (default 8); false: read-only */
  write?: { object?: string; property?: string; priority?: number } | false;
}
export type PointMap = ModbusMap | HttpMap | BacnetMap;

/** BACnet LifeSafetyOperation requests a fire panel accepts */
export const LIFE_SAFETY_OPS = ["silence", "silence-audible", "silence-visual", "unsilence", "unsilence-audible", "unsilence-visual", "reset", "reset-alarm", "reset-fault"] as const;
export type LifeSafetyOp = (typeof LIFE_SAFETY_OPS)[number];
/**
 * A panel command carried out by the field device: a LifeSafetyOperation (to the whole panel, or one object), or a
 * WriteProperty, e.g. acknowledge = binary-value 4 ← active. In a write, object "$device" is the object of the device
 * the command is for (a detector's own life-safety point, to disable it).
 */
export type FieldAction =
  | { operation: LifeSafetyOp; object?: string }
  | { write: { object: string; property?: string; value: Scalar; priority?: number }; confirm?: boolean };
export interface FieldActions {
  conn: string;
  map: Record<string, FieldAction>;
}
export interface FieldConfig {
  connections: Record<string, FieldConn>;
  points: Record<string, PointMap>;
  /** panel commands (ack, silence, resound, reset, disable, enable) by device id */
  actions?: Record<string, FieldActions>;
}

export const isModbus = (m: PointMap): m is ModbusMap => "table" in m;
export const isBacnet = (m: PointMap): m is BacnetMap => "object" in m;
const BACNET_OBJECT = /^[A-Za-z][A-Za-z-]*[,:]\d{1,7}$/;
const BACNET_PROPERTY = /^[A-Za-z][A-Za-z-]*$/;

/** check a field configuration; returns what is usable and what is wrong (unknown points, connections, addresses) */
export function validateFieldConfig(raw: unknown, knownPoint: (id: string) => boolean, knownDevice: (id: string) => boolean = () => true): { config: FieldConfig; errors: string[] } {
  const errors: string[] = [];
  const config: FieldConfig = { connections: {}, points: {}, actions: {} };
  const o = (raw ?? {}) as { connections?: Record<string, unknown>; points?: Record<string, unknown>; actions?: Record<string, unknown> };
  for (const [name, c] of Object.entries(o.connections ?? {})) {
    const cc = (c ?? {}) as { protocol?: string; host?: string; port?: number; pollMs?: number; timeoutMs?: number; baseUrl?: string; headers?: unknown; bridge?: string; address?: string; instance?: number; cov?: boolean; integrityMs?: number };
    if (cc.protocol === "bacnet") {
      const bridge = cc.bridge ?? "127.0.0.1:47900";
      if (typeof cc.address !== "string" || !cc.address.trim() || typeof bridge !== "string" || !/^[^\s:]+:\d{1,5}$/.test(bridge) || (cc.instance !== undefined && !(Number.isInteger(cc.instance) && cc.instance >= 0 && cc.instance <= 4194303))) {
        errors.push(`connection "${name}": BACnet needs the device's address, a bridge as host:port, and an instance 0–4194303 if given`);
        continue;
      }
      config.connections[name] = { protocol: "bacnet", bridge, address: cc.address.trim(), instance: cc.instance, cov: cc.cov !== false, pollMs: num(cc.pollMs, 1000), integrityMs: num(cc.integrityMs, 30_000), timeoutMs: num(cc.timeoutMs, 4000) };
      continue;
    }
    if (cc.protocol === "modbus-tcp" && typeof cc.host === "string" && cc.host) config.connections[name] = { protocol: "modbus-tcp", host: cc.host, port: num(cc.port, 502), pollMs: num(cc.pollMs, 1000), timeoutMs: num(cc.timeoutMs, 1500) };
    else if (cc.protocol === "http" && typeof cc.baseUrl === "string" && /^https?:\/\//.test(cc.baseUrl)) config.connections[name] = { protocol: "http", baseUrl: cc.baseUrl.replace(/\/$/, ""), pollMs: num(cc.pollMs, 5000), timeoutMs: num(cc.timeoutMs, 4000), headers: typeof cc.headers === "object" && cc.headers ? (cc.headers as Record<string, string>) : undefined };
    else errors.push(`connection "${name}": needs protocol "modbus-tcp" with a host, "http" with a baseUrl, or "bacnet" with an address`);
  }
  for (const [id, m] of Object.entries(o.points ?? {})) {
    const mm = (m ?? {}) as { conn?: string; unit?: number; table?: ModbusTable; address?: number; type?: ModbusType; wordOrder?: string; bit?: number; scale?: number; offset?: number; map?: Record<string, string>; path?: string; json?: string; write?: unknown; object?: string; property?: string; index?: number };
    if (!knownPoint(id)) { errors.push(`point "${id}": not in the registry`); continue; }
    const conn = typeof mm.conn === "string" ? config.connections[mm.conn] : undefined;
    if (!conn) { errors.push(`point "${id}": unknown connection "${String(mm.conn)}"`); continue; }
    if (conn.protocol === "bacnet") {
      const w = mm.write as { object?: unknown; property?: unknown; priority?: unknown } | false | undefined;
      const badWrite = w !== undefined && w !== false && ((w.object !== undefined && !(typeof w.object === "string" && BACNET_OBJECT.test(w.object))) || (w.property !== undefined && !(typeof w.property === "string" && BACNET_PROPERTY.test(w.property))) || (w.priority !== undefined && !(Number.isInteger(w.priority) && (w.priority as number) >= 1 && (w.priority as number) <= 16)));
      if (typeof mm.object !== "string" || !BACNET_OBJECT.test(mm.object) || (mm.property !== undefined && !(typeof mm.property === "string" && BACNET_PROPERTY.test(mm.property))) || (mm.index !== undefined && !Number.isInteger(mm.index)) || badWrite) {
        errors.push(`point "${id}": BACnet mapping needs an object as "type,instance" (e.g. "life-safety-point,12"), an optional property name, and a write priority 1–16`);
        continue;
      }
      config.points[id] = { conn: mm.conn!, object: mm.object, property: mm.property, index: mm.index, scale: mm.scale, offset: mm.offset, map: mm.map, write: w as BacnetMap["write"] };
    } else if (conn.protocol === "modbus-tcp") {
      const tables: ModbusTable[] = ["coil", "discrete", "holding", "input"];
      if (!tables.includes(mm.table as ModbusTable) || !Number.isInteger(mm.address) || (mm.address as number) < 0 || (mm.address as number) > 65535) { errors.push(`point "${id}": Modbus mapping needs a table (coil, discrete, holding, input) and an address 0–65535`); continue; }
      config.points[id] = { conn: mm.conn!, unit: num(mm.unit, 1), table: mm.table!, address: mm.address!, type: mm.type ?? (mm.table === "coil" || mm.table === "discrete" ? "bool" : "u16"), wordOrder: mm.wordOrder === "little" ? "little" : "big", bit: Number.isInteger(mm.bit) ? mm.bit : undefined, scale: mm.scale, offset: mm.offset, map: mm.map, write: mm.write as ModbusMap["write"] };
    } else {
      if (typeof mm.path !== "string" || !mm.path.startsWith("/")) { errors.push(`point "${id}": HTTP mapping needs a path starting with "/"`); continue; }
      config.points[id] = { conn: mm.conn!, path: mm.path, json: typeof mm.json === "string" ? mm.json : "", scale: mm.scale, offset: mm.offset, map: mm.map, write: mm.write as HttpMap["write"] };
    }
  }
  for (const [device, a] of Object.entries(o.actions ?? {})) {
    const aa = (a ?? {}) as Record<string, unknown>;
    const conn = typeof aa.conn === "string" ? config.connections[aa.conn] : undefined;
    if (!knownDevice(device)) { errors.push(`actions "${device}": not a device in the registry`); continue; }
    if (!conn || conn.protocol !== "bacnet") { errors.push(`actions "${device}": needs "conn", a BACnet connection`); continue; }
    const map: Record<string, FieldAction> = {};
    for (const [action, spec] of Object.entries(aa)) {
      if (action === "conn") continue;
      const sp = (spec ?? {}) as { operation?: string; object?: string; write?: { object?: string; property?: string; value?: unknown; priority?: number }; confirm?: boolean };
      if (typeof sp.operation === "string" && (LIFE_SAFETY_OPS as readonly string[]).includes(sp.operation) && (sp.object === undefined || BACNET_OBJECT.test(sp.object))) {
        map[action] = { operation: sp.operation as LifeSafetyOp, object: sp.object };
      } else if (sp.write && typeof sp.write.object === "string" && (sp.write.object === "$device" || BACNET_OBJECT.test(sp.write.object)) && sp.write.value !== undefined && (sp.write.property === undefined || BACNET_PROPERTY.test(sp.write.property)) && (sp.write.priority === undefined || (Number.isInteger(sp.write.priority) && sp.write.priority >= 1 && sp.write.priority <= 16))) {
        map[action] = { write: { object: sp.write.object, property: sp.write.property, value: sp.write.value as Scalar, priority: sp.write.priority }, confirm: sp.confirm !== false };
      } else errors.push(`actions "${device}"."${action}": needs { "operation": one of ${LIFE_SAFETY_OPS.join(", ")} } or { "write": { "object", "value" } }`);
    }
    config.actions![device] = { conn: aa.conn as string, map };
  }
  return { config, errors };
}
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);

/** the site's field.json, or null when there is none (the plant is simulated) */
export function loadFieldConfig(file: string, knownPoint: (id: string) => boolean, knownDevice?: (id: string) => boolean): { config: FieldConfig; errors: string[] } | null {
  if (!fs.existsSync(file)) return null;
  try {
    return validateFieldConfig(JSON.parse(fs.readFileSync(file, "utf8")), knownPoint, knownDevice);
  } catch (e) {
    return { config: { connections: {}, points: {} }, errors: [`${file}: ${(e as Error).message}`] };
  }
}
