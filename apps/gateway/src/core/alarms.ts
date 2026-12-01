import type { Alarm, AlarmDef, BuildingDef, PointDef, Registry, Scalar } from "@bms/shared";
import { alarmIdOf, findRoom, QUALITY_CODES } from "@bms/shared";
import type { EventLog } from "./events";
import type { TagDB } from "./tagdb";

/** Closed alarm record for history / reports. */
export interface AlarmRecord extends Alarm {
  closedAt: number;
}

/**
 * ISA-18.2 style alarm state machine:
 * NORMAL → UNACK_ACTIVE → (ack) ACK_ACTIVE → (rtn) cleared
 *                      ↘ (rtn) UNACK_RTN → (ack) cleared
 * Shelving suppresses an alarm until the shelf expires.
 */
export class AlarmEngine {
  readonly active = new Map<string, Alarm>();
  readonly history: AlarmRecord[] = [];
  /**
   * Designed (state-based) suppression, ISA-18.2: return true to keep a *new* alarm from being raised
   * because it is a predictable consequence of another condition (e.g. units losing comms while their
   * supply feeder is dead during a generator transfer). The root-cause alarm is still raised.
   */
  suppress?: (p: PointDef, def: AlarmDef) => boolean;
  private listeners: ((a: Alarm | null, id: string) => void)[] = [];
  private closedListeners: ((r: AlarmRecord) => void)[] = [];
  private roomNames = new Map<string, string>();
  /** conditions waiting out an on-delay (to raise) or an off-delay (to return to normal); re-checked every tick */
  private pending = new Map<string, { since: number; p: PointDef; kind: "on" | "off" }>();

  constructor(private reg: Registry, private db: TagDB, private events: EventLog, private now: () => number, building: BuildingDef) {
    for (const d of reg.devices) if (d.room && !this.roomNames.has(d.room)) this.roomNames.set(d.room, findRoom(building, d.room)?.room.name ?? d.room);
    db.onChange((p, v, _prev, ts) => {
      if (p.alarms?.length) this.evaluate(p, v, ts);
    });
  }

  onChange(l: (a: Alarm | null, id: string) => void) {
    this.listeners.push(l);
  }
  private emit(a: Alarm | null, id: string) {
    for (const l of this.listeners) l(a, id);
  }
  /** an alarm left the active list for good (the journal records it) */
  onClosed(l: (r: AlarmRecord) => void) {
    this.closedListeners.push(l);
  }
  private idOf(p: PointDef, def: AlarmDef) {
    return alarmIdOf(p.id, def);
  }

  /**
   * Put back the alarms that were active when the gateway stopped, with their acknowledgement and shelving, so a
   * restart never re-annunciates what operators already handled nor forgets what they had not. Call before the
   * driver starts; `recheck()` then settles each one against the plant as it is now. Alarms whose definition has
   * since changed are dropped.
   */
  restore(saved: Alarm[]) {
    const t = this.now();
    let n = 0;
    for (const a of saved) {
      const p = this.reg.pointById.get(a?.point);
      const def = p?.alarms?.find((d) => this.idOf(p, d) === a.id);
      if (!p || !def || this.active.has(a.id)) continue;
      // the definition's current priority and text win (they may have been rationalised since);
      // a restart after a clock jump must not leave times in the future
      this.active.set(a.id, { ...a, priority: def.priority, message: def.message, category: def.category, activeAt: Math.min(a.activeAt, t), ackAt: a.ackAt && Math.min(a.ackAt, t), rtnAt: a.rtnAt && Math.min(a.rtnAt, t) });
      n++;
    }
    return n;
  }
  /** evaluate every active alarm against its point's current value (after a restore); unread points stay as they were */
  recheck() {
    const unread = QUALITY_CODES.indexOf("init");
    for (const a of [...this.active.values()]) {
      const p = this.reg.pointById.get(a.point);
      if (p && this.db.quality[p.idx] !== unread) this.evaluate(p, this.db.get(p.idx));
    }
  }

  private test(def: AlarmDef, v: Scalar, wasActive: boolean): boolean {
    const db = def.deadband ?? 0;
    switch (def.cond) {
      case "TRUE": return v === true;
      case "FALSE": return v === false;
      case "EQ": return v === def.limit;
      case "NEQ": return v !== def.limit;
      case "HI":
      case "HIHI": return typeof v === "number" && (wasActive ? v > (def.limit as number) - db : v >= (def.limit as number));
      case "LO":
      case "LOLO": return typeof v === "number" && (wasActive ? v < (def.limit as number) + db : v <= (def.limit as number));
    }
  }

  /** S7 standby: alarms are not evaluated here but mirrored from the instance in control */
  passive = false;
  /** take the instance in control's active alarms as they are (standby), telling listeners what changed */
  mirror(list: Alarm[]) {
    const next = new Map(list.map((a) => [a.id, a]));
    for (const id of [...this.active.keys()]) if (!next.has(id)) {
      this.active.delete(id);
      this.emit(null, id);
    }
    for (const a of list) {
      const cur = this.active.get(a.id);
      if (cur && cur.state === a.state && cur.count === a.count && cur.ackAt === a.ackAt && cur.wo === a.wo && cur.value === a.value && cur.shelvedUntil === a.shelvedUntil) continue;
      this.active.set(a.id, { ...a });
      this.emit(this.active.get(a.id)!, a.id);
    }
  }

  /** `at`: when the value changed (the device's time when the driver carries one, S11); default now */
  evaluate(p: PointDef, v: Scalar, at?: number) {
    if (this.passive) return;
    const d = this.reg.deviceById.get(p.device)!;
    // For HI/HIHI (or LO/LOLO) pairs only the most severe active one is shown.
    const defs = p.alarms ?? [];
    let suppressLesser = false;
    for (const def of defs) {
      if (def.holdOn?.includes(v)) continue; // e.g. a unit gone offline: its fault is unknown, not cleared
      const id = this.idOf(p, def);
      const cur = this.active.get(id);
      const on = this.test(def, v, Boolean(cur && cur.state !== "UNACK_RTN")) && !(suppressLesser && (def.cond === "HI" || def.cond === "LO"));
      if ((def.cond === "HIHI" || def.cond === "LOLO") && on) suppressLesser = true;
      const t = at ?? this.now();
      if (on) {
        if (this.pending.get(id)?.kind === "off") this.pending.delete(id); // condition came back during the off-delay
        if (!cur) {
          if (this.suppress?.(p, def)) {
            this.pending.delete(id);
            continue;
          }
          if (!this.delayElapsed(id, p, "on", def.onDelay, t)) continue;
          const roomName = d.room ? this.roomNames.get(d.room) : undefined;
          const a: Alarm = {
            id, point: p.id, device: d.id, system: d.system, floor: d.floor, room: d.room, zone: d.zone,
            priority: def.priority, message: def.message, code: def.code, value: v, state: "UNACK_ACTIVE", activeAt: t, count: 1,
            ...(def.category ? { category: def.category } : {}),
          };
          this.active.set(id, a);
          this.events.add({ kind: "alarm", t, system: d.system, device: d.id, priority: def.priority, text: `${def.category === "maintenance" ? "Maintenance: " : ""}${def.message} · ${d.tag}${roomName ? " · " + roomName : ""}` });
          this.emit(a, id);
        } else if (cur.state === "UNACK_RTN") {
          // a return to alarm waits out the on-delay too: a door opening or a short swing must not re-raise it
          if (!this.delayElapsed(id, p, "on", def.onDelay, t)) continue;
          cur.state = "UNACK_ACTIVE";
          cur.count++;
          cur.activeAt = t;
          cur.value = v;
          cur.rtnAt = undefined;
          this.emit(cur, id);
        } else if (cur.value !== v && typeof v === "number") {
          cur.value = v; // keep latest value; don't spam clients for analog jitter
        }
      } else if (this.pending.get(id)?.kind === "on") {
        this.pending.delete(id); // cleared before the on-delay ran out: never annunciated
      } else if (cur) {
        if (cur.state !== "SHELVED" && cur.state !== "UNACK_RTN" && !this.delayElapsed(id, p, "off", def.offDelay, t)) continue;
        if (cur.category) {
          // maintenance and disablement items do not latch: they clear when the lamp is replaced or the detector re-enabled
          this.events.add({ kind: "rtn", system: d.system, device: d.id, priority: cur.priority, text: `Cleared: ${cur.message} · ${d.tag}${cur.wo ? ` (${cur.wo})` : ""}` });
          this.close(cur, t);
        } else if (cur.state === "ACK_ACTIVE" || cur.state === "SHELVED") this.close(cur, t);
        else if (cur.state === "UNACK_ACTIVE") {
          cur.state = "UNACK_RTN";
          cur.rtnAt = t;
          cur.value = v;
          this.events.add({ kind: "rtn", system: d.system, device: d.id, priority: cur.priority, text: `Returned to normal: ${cur.message} · ${d.tag}` });
          this.emit(cur, id);
        }
      }
    }
  }

  /** true once a condition has held for its delay; starts the clock on first sight. No delay → true at once. */
  private delayElapsed(id: string, p: PointDef, kind: "on" | "off", delaySec: number | undefined, t: number): boolean {
    if (!delaySec) return true;
    const w = this.pending.get(id);
    if (!w || w.kind !== kind) {
      this.pending.set(id, { since: t, p, kind });
      return false;
    }
    if (t - w.since < delaySec * 1000) return false;
    this.pending.delete(id);
    return true;
  }

  private close(a: Alarm, t: number) {
    this.active.delete(a.id);
    this.pending.delete(a.id);
    const rec = { ...a, closedAt: t };
    this.history.push(rec);
    if (this.history.length > 5000) this.history.splice(0, this.history.length - 5000);
    for (const l of this.closedListeners) l(rec);
    this.emit(null, a.id);
  }

  ack(ids: string[], user: string): number {
    let n = 0;
    const t = this.now();
    for (const id of ids) {
      const a = this.active.get(id);
      if (!a) continue;
      if (a.state === "UNACK_ACTIVE") {
        a.state = "ACK_ACTIVE";
        a.ackAt = t;
        a.ackBy = user;
        this.emit(a, id);
        n++;
      } else if (a.state === "UNACK_RTN") {
        a.ackAt = t;
        a.ackBy = user;
        this.close(a, t);
        n++;
      }
    }
    if (n) this.events.add({ kind: "ack", user, text: `${n} alarm${n > 1 ? "s" : ""} acknowledged` });
    return n;
  }

  /**
   * Mark an alarm or maintenance item with the work order raised for it (F7: the work-order book creates the order).
   * A maintenance item counts as seen (acknowledged) once its order is raised; an operator alarm still needs its
   * acknowledgement, since the order fixes the cause but the operator owns the response.
   */
  attachWorkOrder(id: string, wo: string, user: string): Alarm | null {
    const a = this.active.get(id);
    if (!a) return null;
    if (a.wo === wo) return a;
    a.wo = wo;
    if (a.category === "maintenance" && a.state === "UNACK_ACTIVE") {
      a.state = "ACK_ACTIVE";
      a.ackAt = this.now();
      a.ackBy = user;
    }
    this.emit(a, id);
    return a;
  }

  shelve(id: string, minutes: number, user: string) {
    const a = this.active.get(id);
    if (!a) return false;
    a.state = "SHELVED";
    a.shelvedUntil = this.now() + minutes * 60_000;
    a.ackBy = user;
    this.events.add({ kind: "shelve", user, system: a.system, device: a.device, text: `Shelved for ${minutes} min: ${a.message}` });
    this.emit(a, id);
    return true;
  }

  /** put a shelved alarm back in service before its shelf expires; it annunciates again if its condition holds */
  unshelve(id: string, user: string) {
    const a = this.active.get(id);
    if (!a || a.state !== "SHELVED") return false;
    a.state = "ACK_ACTIVE";
    a.shelvedUntil = undefined;
    this.events.add({ kind: "shelve", user, system: a.system, device: a.device, text: `Unshelved: ${a.message}` });
    this.emit(a, id);
    const p = this.reg.pointById.get(a.point);
    if (p) this.evaluate(p, this.db.get(p.idx));
    return true;
  }

  /** expire shelving, finish on/off delays, and re-evaluate */
  tick() {
    const t = this.now();
    // a held value sends no change events, so delayed conditions are re-checked here
    for (const w of [...this.pending.values()]) this.evaluate(w.p, this.db.get(w.p.idx));
    for (const a of this.active.values()) {
      if (a.state === "SHELVED" && a.shelvedUntil && a.shelvedUntil <= t) {
        a.state = "ACK_ACTIVE";
        a.shelvedUntil = undefined;
        this.emit(a, a.id);
        const p = this.reg.pointById.get(a.point);
        if (p) this.evaluate(p, this.db.get(p.idx));
      }
    }
  }

  list(): Alarm[] {
    return [...this.active.values()];
  }
}
