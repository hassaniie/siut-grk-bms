import type { BmsEvent } from "@bms/shared";

/** Event / audit journal (ring buffer). Later: persisted to PostgreSQL. */
export class EventLog {
  private items: BmsEvent[] = [];
  private seq = 1;
  private listeners: ((e: BmsEvent) => void)[] = [];
  constructor(private now: () => number, private max = 5000) {}
  add(e: Omit<BmsEvent, "id" | "t"> & { t?: number }): BmsEvent {
    const ev: BmsEvent = { id: this.seq++, t: e.t ?? this.now(), ...e } as BmsEvent;
    this.items.push(ev);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
    for (const l of this.listeners) l(ev);
    return ev;
  }
  /** add without notifying (seeded history) */
  seed(e: Omit<BmsEvent, "id">) {
    this.items.push({ id: this.seq++, ...e } as BmsEvent);
  }
  sort() {
    this.items.sort((a, b) => a.t - b.t);
  }
  onEvent(l: (e: BmsEvent) => void) {
    this.listeners.push(l);
  }
  recent(n = 60): BmsEvent[] {
    return this.items.slice(-n);
  }
  query(from = 0, to = Infinity, limit = 500, kind?: string, system?: string): BmsEvent[] {
    const out: BmsEvent[] = [];
    for (let i = this.items.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.items[i];
      if (e.t < from || e.t > to) continue;
      if (kind && e.kind !== kind) continue;
      if (system && e.system !== system) continue;
      out.push(e);
    }
    return out;
  }
}
