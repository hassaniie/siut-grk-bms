import type { Registry } from "@bms/shared";
import { GENSET_FUEL } from "@bms/shared";
import type { TagDB } from "./tagdb";

/**
 * WAPDA outage log (F8): for every supply failure, when it began, how long the building was without power until
 * the generators carried it (the transfer time, judged against NFPA 110 Type 10: 10 s), when WAPDA came back,
 * how long the retransfer took, and the diesel it cost. Times come from the point changes themselves, not a poll.
 */
export interface OutageRecord {
  id: string;
  start: number;
  /** bus live again on generator */
  onGenAt?: number;
  transferS?: number;
  gridBackAt?: number;
  /** back on WAPDA */
  end?: number;
  retransferS?: number;
  fuelUsedL?: number;
  gensets?: string[];
  /** made up for the demo's history */
  synthetic?: boolean;
}

const GRID = "SITE.WAPDA.EN.GRID.status";
const BUS = "RF.LV.EN.BUSLV.live";
const I1 = "RF.LV.EN.ACBI1.state";
const I2 = "RF.LV.EN.ACBI2.state";
const MAX = 200;

export class OutageLog {
  current: OutageRecord | null = null;
  /** newest first */
  readonly recent: OutageRecord[] = [];
  private fuel0 = 0;
  private seq = 1;
  private listeners: ((r: OutageRecord) => void)[] = [];

  constructor(private reg: Registry, private db: TagDB, private now: () => number) {
    const watched = new Set([GRID, BUS, I1, I2]);
    db.onChange((p) => {
      if (watched.has(p.id)) this.step();
    });
  }
  /** an outage ended (the journal records it) */
  onClosed(l: (r: OutageRecord) => void) {
    this.listeners.push(l);
  }
  private fuelLitres() {
    return this.reg.devices.filter((d) => d.kind === "genset").reduce((sum, g) => sum + (this.db.num(`${g.id}.fuel`) / 100) * GENSET_FUEL.tankL, 0);
  }

  private step() {
    const t = this.now();
    const grid = this.db.str(GRID);
    if (!grid) return; // not read yet (start-up): no value is not an outage
    const gridOk = grid === "available";
    const bus = this.db.bool(BUS);
    const i1 = this.db.str(I1) === "closed", i2 = this.db.str(I2) === "closed";
    if (!this.current) {
      if (gridOk) return;
      this.current = { id: `OUT-${String(this.seq++).padStart(3, "0")}`, start: t };
      this.fuel0 = this.fuelLitres();
      return;
    }
    const c = this.current;
    if (!c.onGenAt && i2 && bus) {
      c.onGenAt = t;
      c.transferS = +((t - c.start) / 1000).toFixed(1);
      c.gensets = this.reg.devices.filter((d) => d.kind === "genset" && this.db.str(`${d.id}.status`) === "on-load").map((d) => d.tag);
    }
    if (!c.gridBackAt && gridOk) c.gridBackAt = t;
    if (!gridOk && c.gridBackAt) c.gridBackAt = undefined; // a second dip before retransfer: still the same outage
    if (c.gridBackAt && i1 && bus && !i2) {
      c.end = t;
      c.retransferS = +((t - c.gridBackAt) / 1000).toFixed(1);
      c.fuelUsedL = Math.max(0, Math.round(this.fuel0 - this.fuelLitres()));
      this.close(c);
    }
  }
  private close(c: OutageRecord) {
    this.current = null;
    this.recent.unshift(c);
    if (this.recent.length > MAX) this.recent.pop();
    for (const l of this.listeners) l(c);
  }

  /** records kept across restarts (newest first), and the demo's made-up history */
  restore(list: OutageRecord[]) {
    for (const r of list) {
      if (!r?.id) continue;
      const n = Number(/^OUT-(\d+)$/.exec(r.id)?.[1] ?? 0);
      if (n >= this.seq) this.seq = n + 1; // numbers are never reused, even for a record left out below
      // a blip shorter than a second with no transfer is start-up noise, not an outage (kept out of the log)
      if (r.transferS === undefined && r.end !== undefined && r.end - r.start < 1000) continue;
      this.recent.push(r);
    }
    this.recent.sort((a, b) => b.start - a.start);
    if (this.recent.length > MAX) this.recent.length = MAX;
  }
}
