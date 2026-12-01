import type { PointDef, Quality, Registry, Scalar, WirePoint } from "@bms/shared";
import { QUALITY_CODES } from "@bms/shared";

/** `ts`: when the value changed: the device's own timestamp when the driver has one (S11, sequence of events) */
type Listener = (p: PointDef, value: Scalar, prev: Scalar, ts: number) => void;

/**
 * Real-time point database. Values are indexed by registry idx (also the wire id).
 * Numeric changes smaller than the point's display resolution are not re-broadcast.
 */
export class TagDB {
  readonly values: Scalar[];
  readonly quality: Uint8Array;
  readonly ts: Float64Array;
  private dirty = new Set<number>();
  private listeners: Listener[] = [];
  private resolution: Float64Array;
  /** points served by a real field connection: the simulator's writes to them are ignored (hybrid commissioning) */
  private owned: Uint8Array;
  private fromField = false;

  constructor(readonly reg: Registry, private now: () => number) {
    const n = reg.points.length;
    this.values = new Array(n).fill(null);
    this.quality = new Uint8Array(n).fill(QUALITY_CODES.indexOf("init"));
    this.ts = new Float64Array(n);
    this.owned = new Uint8Array(n);
    this.resolution = new Float64Array(n);
    reg.points.forEach((p, i) => {
      this.resolution[i] = p.type === "number" ? 0.5 * Math.pow(10, -(p.decimals ?? 1)) : 0;
    });
  }

  idx(id: string): number {
    const p = this.reg.pointById.get(id);
    if (!p) throw new Error(`unknown point ${id}`);
    return p.idx;
  }
  has(id: string) {
    return this.reg.pointById.has(id);
  }

  /**
   * Write a value. `deviceTs` is the field device's own time of the change (a PLC's sequence-of-events buffer, a BACnet
   * notification) when the driver has one; otherwise the change is timed on arrival.
   */
  set(id: string | number, v: Scalar, q: Quality = "good", deviceTs?: number): boolean {
    const i = typeof id === "number" ? id : this.idx(id);
    if (this.owned[i] && !this.fromField) return false; // the field owns it: the simulator does not write over it
    const prev = this.values[i];
    const qc = QUALITY_CODES.indexOf(q);
    let changed = prev !== v || this.quality[i] !== qc;
    if (changed && typeof v === "number" && typeof prev === "number" && this.quality[i] === qc) {
      changed = Math.abs(v - prev) >= this.resolution[i];
    }
    if (typeof v === "number" && !Number.isFinite(v)) return false;
    if (!changed) {
      this.values[i] = v; // keep full precision internally
      return false;
    }
    this.values[i] = v;
    this.quality[i] = qc;
    const t = deviceTs !== undefined && Number.isFinite(deviceTs) ? deviceTs : this.now();
    this.ts[i] = t;
    this.dirty.add(i);
    const p = this.reg.points[i];
    for (const l of this.listeners) l(p, v, prev, t);
    return true;
  }
  /** hand points to the field drivers (true) or back to the simulator (false) */
  claim(ids: (string | number)[], on = true) {
    for (const id of ids) this.owned[typeof id === "number" ? id : this.idx(id)] = on ? 1 : 0;
  }
  isFieldPoint(id: string | number) {
    return this.owned[typeof id === "number" ? id : this.idx(id)] === 1;
  }
  /** a value from a field driver (allowed on owned points) */
  setField(id: string | number, v: Scalar, q: Quality = "good", deviceTs?: number): boolean {
    this.fromField = true;
    try {
      return this.set(id, v, q, deviceTs);
    } finally {
      this.fromField = false;
    }
  }
  setQuality(id: string | number, q: Quality) {
    const i = typeof id === "number" ? id : this.idx(id);
    const qc = QUALITY_CODES.indexOf(q);
    if (this.quality[i] === qc) return;
    this.quality[i] = qc;
    this.dirty.add(i);
  }
  get(id: string | number): Scalar {
    return this.values[typeof id === "number" ? id : this.idx(id)];
  }
  num(id: string | number, dflt = 0): number {
    const v = this.get(id);
    return typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : dflt;
  }
  bool(id: string | number): boolean {
    return Boolean(this.get(id));
  }
  str(id: string | number): string {
    const v = this.get(id);
    return v == null ? "" : String(v);
  }
  onChange(l: Listener) {
    this.listeners.push(l);
  }
  drain(): WirePoint[] {
    const out: WirePoint[] = [];
    for (const i of this.dirty) out.push([i, this.values[i], this.quality[i], this.ts[i]]);
    this.dirty.clear();
    return out;
  }
  snapshot(): WirePoint[] {
    return this.values.map((v, i) => [i, v, this.quality[i], this.ts[i]] as WirePoint);
  }
}
