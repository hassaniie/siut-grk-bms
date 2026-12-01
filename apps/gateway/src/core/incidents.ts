import type { Alarm, BmsEvent, CERun, Incident, IncidentEntry, IncidentKind, Priority, Registry, SystemId } from "@bms/shared";
import { SYSTEM_BY_ID, ZONE_BY_ID } from "@bms/shared";
import type { AlarmEngine } from "./alarms";
import type { EventLog } from "./events";

/** an alarm can join an incident that was active within the last 10 minutes */
const JOIN_MS = 10 * 60_000;
/** a cleared and acknowledged incident stays on screen for a minute before it closes */
const CLOSE_MS = 60_000;
const MAX_TIMELINE = 200;
const MAX_CLOSED = 200;

const FIRE = new Set(["FA-101", "FA-102", "FA-111", "FA-112", "FA-121"]);
const POWER_ROOT = new Set(["EN-101", "EN-111", "EN-121"]);
const FEEDER = new Set(["EN-131", "EN-201", "EN-202"]);
/** alarms a supply failure is expected to cause: they join the power incident as designed consequences */
const POWER_EFFECTS = new Set(["EN-221", "EN-222", "EN-251", "EN-141", "EN-341", "EN-352", "HV-301", "HV-302", "HV-401", "HV-221", "LT-302", "PA-201"]);
/** alarms the fire cause and effect is expected to cause */
const FIRE_EFFECTS = new Set(["HV-311", "HV-401", "HV-211"]);

interface Rule {
  key: string;
  kind: IncidentKind;
  system: SystemId;
  title: string;
}
export interface SavedIncidents {
  seq: number;
  open: Incident[];
  keys: [string, string][];
}
interface Seen {
  state: Alarm["state"];
  count: number;
}

/**
 * Groups alarms into incidents by cause, place and time, and keeps each incident's timeline:
 * alarms, returns to normal, acknowledgements, cause-and-effect steps, commands and operator notes.
 * P1/P2 alarms open an incident; P3/P4 alarms only join one (so maintenance noise never becomes an incident).
 */
export class IncidentManager {
  private open = new Map<string, Incident>();
  private byKey = new Map<string, string>();
  private byAlarm = new Map<string, string>();
  private seen = new Map<string, Seen>();
  readonly closed: Incident[] = [];
  private seq = 1;
  private listeners: ((i: Incident, removed: boolean) => void)[] = [];

  constructor(
    private reg: Registry,
    private engine: AlarmEngine,
    events: EventLog,
    private now: () => number,
    private roomName: (id?: string) => string,
    private ceRuns: () => CERun[],
  ) {
    engine.onChange((a, id) => (a ? this.onAlarm(a) : this.onGone(id)));
    events.onEvent((e) => this.onEvent(e));
  }

  onChange(l: (i: Incident, removed: boolean) => void) {
    this.listeners.push(l);
  }
  private emit(i: Incident, removed = false) {
    for (const l of this.listeners) l(i, removed);
  }
  list(): Incident[] {
    return [...this.open.values()];
  }

  // ---------------------------------------------------------------- grouping
  private tag(a: Alarm) {
    return this.reg.deviceById.get(a.device)?.tag ?? a.device;
  }
  private where(a: Alarm) {
    const room = a.room ? this.roomName(a.room) : "";
    const zone = a.zone ? ZONE_BY_ID[a.zone]?.name ?? a.zone : "";
    if (room && zone.includes(room)) return zone; // zone names often carry the room ("GF East — Emergency")
    return [room, zone].filter(Boolean).join(" · ") || a.floor;
  }
  private rule(a: Alarm): Rule {
    const code = a.code ?? "";
    if (FIRE.has(code)) return { key: "fire", kind: "fire", system: "fire", title: "Fire" };
    if (POWER_ROOT.has(code)) return { key: "power", kind: "power", system: "energy", title: code === "EN-101" ? "WAPDA supply failure" : "Main breaker tripped" };
    if (FEEDER.has(code)) return { key: `feeder:${a.device}`, kind: "overload", system: "energy", title: `${code === "EN-131" ? "Feeder tripped" : "Feeder overload"} · ${this.tag(a)}` };
    if (a.system === "water") return { key: "water", kind: "water", system: "water", title: "Water supply" };
    if (a.system === "hvac" && a.room) return { key: `hvac:${a.room}`, kind: "hvac", system: "hvac", title: `HVAC · ${this.roomName(a.room)}` };
    if (a.system === "pa") return { key: "pa", kind: "pa", system: "pa", title: "Public address" };
    const sys = (a.system === "site" ? "energy" : a.system) as SystemId;
    return { key: `${a.system}:${a.zone ?? a.floor}`, kind: "general", system: sys, title: `${SYSTEM_BY_ID[sys]?.label ?? a.system} · ${this.where(a)}` };
  }
  private live(key: string, t: number): Incident | undefined {
    const id = this.byKey.get(key);
    const inc = id ? this.open.get(id) : undefined;
    return inc && (inc.state === "active" || t - inc.updatedAt < JOIN_MS) ? inc : undefined;
  }
  /** an open incident this alarm is a designed consequence of */
  private causeOf(a: Alarm, t: number): Incident | undefined {
    const code = a.code ?? "";
    if (FIRE_EFFECTS.has(code)) return this.live("fire", t);
    if (POWER_EFFECTS.has(code)) return this.live("power", t);
    return undefined;
  }

  /** S7 standby: incidents are mirrored from the instance in control, not built here */
  passive = false;
  mirror(list: Incident[]) {
    const next = new Map(list.map((i) => [i.id, i]));
    for (const [id, inc] of [...this.open]) if (!next.has(id)) {
      this.open.delete(id);
      this.emit(inc, true);
    }
    for (const i of list) {
      const cur = this.open.get(i.id);
      if (cur && cur.updatedAt === i.updatedAt && cur.state === i.state && cur.acked === i.acked) continue;
      this.open.set(i.id, { ...i });
      this.emit(this.open.get(i.id)!);
    }
  }
  private onAlarm(a: Alarm) {
    if (this.passive) return;
    if (a.category) return; // maintenance and disablement items are tracked in their own registers, not as incidents
    const t = this.now();
    const prev = this.seen.get(a.id);
    this.seen.set(a.id, { state: a.state, count: a.count });
    const incId = this.byAlarm.get(a.id);
    const inc = incId ? this.open.get(incId) : undefined;
    if (inc) return this.memberChanged(inc, a, prev, t);
    if (a.state !== "UNACK_ACTIVE") return; // only a newly raised alarm opens or joins an incident
    const r = this.rule(a);
    const same = this.live(r.key, t);
    if (same) return this.join(same, a, false, t);
    const cause = this.causeOf(a, t);
    if (cause) return this.join(cause, a, true, t);
    if (a.priority > 2) return; // a P3/P4 alarm on its own stays a plain alarm
    this.create(a, r, t);
  }

  private create(a: Alarm, r: Rule, t: number) {
    const inc: Incident = {
      id: `INC-${String(this.seq++).padStart(3, "0")}`,
      kind: r.kind,
      system: r.system,
      title: r.title,
      where: this.where(a),
      floor: a.floor,
      zone: a.zone,
      room: a.room,
      device: a.device,
      priority: a.priority,
      state: "active",
      acked: false,
      openedAt: a.activeAt,
      updatedAt: t,
      root: a.id,
      alarms: [],
      expected: [],
      timeline: [],
    };
    this.open.set(inc.id, inc);
    this.byKey.set(r.key, inc.id);
    // active alarms of the same cause raised before the incident opened (e.g. the unit fault behind a hot room)
    const earlier = this.engine.list().filter((x) => x.id !== a.id && !x.category && !this.byAlarm.has(x.id) && x.state !== "SHELVED" && this.rule(x).key === r.key).sort((x, y) => x.activeAt - y.activeAt);
    for (const x of earlier) this.attach(inc, x, false);
    this.attach(inc, a, false);
    this.linkCe(inc);
    this.refresh(inc, t);
    this.emit(inc);
  }
  private attach(inc: Incident, a: Alarm, expected: boolean) {
    inc.alarms.push(a.id);
    if (expected) inc.expected.push(a.id);
    else if (a.priority < inc.priority) inc.priority = a.priority as Priority;
    // the root is the earliest non-expected alarm: the cause, not the symptom
    const root = this.engine.active.get(inc.root);
    if (!expected && (!root || a.activeAt < root.activeAt)) {
      inc.root = a.id;
      inc.device = a.device;
      inc.where = this.where(a);
      inc.room = a.room;
      inc.zone = a.zone;
      inc.floor = a.floor;
      inc.openedAt = Math.min(inc.openedAt, a.activeAt);
    }
    this.byAlarm.set(a.id, inc.id);
    this.push(inc, { t: a.activeAt, kind: "alarm", alarm: a.id, text: `${expected ? "Expected: " : ""}${a.message} · ${this.tag(a)}${a.room ? " · " + this.roomName(a.room) : ""}` });
  }
  private join(inc: Incident, a: Alarm, expected: boolean, t: number) {
    this.attach(inc, a, expected);
    this.linkCe(inc);
    this.refresh(inc, t);
    this.emit(inc);
  }

  private memberChanged(inc: Incident, a: Alarm, prev: Seen | undefined, t: number) {
    if (prev && a.count > prev.count) this.push(inc, { t, kind: "alarm", alarm: a.id, text: `Again: ${a.message} · ${this.tag(a)}` });
    else if (prev && prev.state !== a.state) {
      if (a.state === "ACK_ACTIVE" && prev.state === "SHELVED") this.push(inc, { t, kind: "command", alarm: a.id, text: `Back in service: ${a.message} · ${this.tag(a)}` });
      else if (a.state === "ACK_ACTIVE") this.ack(inc, a.ackBy ?? "operator", t);
      else if (a.state === "UNACK_RTN") this.push(inc, { t, kind: "rtn", alarm: a.id, text: `Returned to normal: ${a.message} · ${this.tag(a)}` });
      else if (a.state === "SHELVED") this.push(inc, { t, kind: "command", alarm: a.id, user: a.ackBy, text: `Shelved: ${a.message} · ${this.tag(a)}` });
    }
    this.refresh(inc, t);
    this.emit(inc);
  }
  /** an alarm left the active list (acknowledged after it cleared, or cleared after it was acknowledged) */
  private onGone(id: string) {
    if (this.passive) return;
    const prev = this.seen.get(id);
    this.seen.delete(id);
    const incId = this.byAlarm.get(id);
    const inc = incId ? this.open.get(incId) : undefined;
    if (!inc) return;
    const t = this.now();
    const rec = this.engine.history.at(-1);
    if (prev?.state === "UNACK_RTN") this.ack(inc, rec && rec.id === id ? rec.ackBy ?? "operator" : "operator", t);
    else this.push(inc, { t, kind: "rtn", alarm: id, text: `Cleared: ${this.alarmLabel(inc, id)}` });
    this.refresh(inc, t);
    this.emit(inc);
  }
  private alarmLabel(inc: Incident, id: string) {
    const e = [...inc.timeline].reverse().find((x) => x.alarm === id && x.kind === "alarm");
    return e ? e.text.replace(/^Expected: |^Again: /, "") : id;
  }
  /** acknowledgements by one person within 3 s collapse into one line */
  private ack(inc: Incident, user: string, t: number) {
    const last = inc.timeline.at(-1);
    if (last && last.kind === "ack" && last.user === user && t - last.t < 3000) {
      const n = Number(/(\d+)/.exec(last.text)?.[1] ?? "1") + 1;
      last.text = `${n} alarms acknowledged`;
      last.t = t;
      return;
    }
    this.push(inc, { t, kind: "ack", user, text: "1 alarm acknowledged" });
  }

  private refresh(inc: Incident, t: number) {
    const live = inc.alarms.map((id) => this.engine.active.get(id)).filter((a): a is Alarm => !!a);
    const active = live.some((a) => a.state === "UNACK_ACTIVE" || a.state === "ACK_ACTIVE" || a.state === "SHELVED");
    inc.acked = !live.some((a) => a.state === "UNACK_ACTIVE" || a.state === "UNACK_RTN");
    if (active) {
      inc.state = "active";
      inc.clearedAt = undefined;
    } else if (inc.state === "active") {
      inc.state = "cleared";
      inc.clearedAt = t;
      this.push(inc, { t, kind: "rtn", text: "All alarms cleared" });
    }
    inc.updatedAt = t;
  }
  private linkCe(inc: Incident) {
    if (inc.kind !== "fire") return;
    const run = this.ceRuns().find((r) => r.rule === "CE-01" && r.active);
    if (run) inc.ce = run.id;
  }
  private push(inc: Incident, e: IncidentEntry) {
    inc.timeline.push(e);
    if (inc.timeline.length > MAX_TIMELINE) inc.timeline.splice(0, inc.timeline.length - MAX_TIMELINE);
  }

  // ---------------------------------------------------------------- context from the event log
  private onEvent(e: BmsEvent) {
    if (e.kind !== "automation" && e.kind !== "command" && e.kind !== "shelve") return;
    const t = this.now();
    for (const inc of this.open.values()) {
      if (inc.state !== "active" && t - inc.updatedAt > JOIN_MS) continue;
      const members = new Set(inc.alarms.map((id) => this.engine.active.get(id)?.device).filter(Boolean));
      const related =
        (e.device && members.has(e.device)) ||
        e.system === inc.system ||
        (inc.kind === "fire" && e.kind === "automation") ||
        (inc.kind === "power" && e.system === "energy");
      if (!related) continue;
      this.push(inc, { t: e.t, kind: e.kind === "automation" ? "automation" : "command", text: e.text, user: e.user && e.user !== "automation" ? e.user : undefined });
      if (inc.kind === "fire") this.linkCe(inc);
      inc.updatedAt = t;
      this.emit(inc);
    }
  }

  // ---------------------------------------------------------------- restarts
  /** what must survive a gateway restart: open incidents, their grouping keys and the numbering */
  saveState(): SavedIncidents {
    return { seq: this.seq, open: [...this.open.values()], keys: [...this.byKey] };
  }
  /**
   * Put back the open incidents and the closed list after a restart. Call after the alarm engine has restored its
   * alarms and before the driver starts, so the first readings settle each incident through the usual path.
   */
  restore(saved: SavedIncidents | null | undefined, closed: Incident[]) {
    const t = this.now();
    const num = (id: string) => Number(/^INC-(\d+)$/.exec(id)?.[1] ?? 0);
    let max = 0;
    for (const inc of saved?.open ?? []) {
      if (!inc?.id || !Array.isArray(inc.alarms) || !Array.isArray(inc.timeline)) continue;
      this.open.set(inc.id, inc);
      max = Math.max(max, num(inc.id));
      for (const a of inc.alarms) if (this.engine.active.has(a)) this.byAlarm.set(a, inc.id);
      this.push(inc, { t, kind: "system", text: "Gateway restarted: alarm states restored; field values read again" });
    }
    for (const [k, id] of saved?.keys ?? []) if (this.open.has(id)) this.byKey.set(k, id);
    for (const a of this.engine.active.values()) this.seen.set(a.id, { state: a.state, count: a.count });
    for (const inc of closed.slice(0, MAX_CLOSED)) {
      this.closed.push(inc);
      max = Math.max(max, num(inc.id));
    }
    this.seq = Math.max(this.seq, saved?.seq ?? 1, max + 1);
    // alarms that ended while the gateway was down settle the incident now (cleared, still to acknowledge, ...)
    for (const inc of this.open.values()) this.refresh(inc, t);
  }

  // ---------------------------------------------------------------- operator actions
  /** the incident the note was added to, or null when it has closed */
  addNote(id: string, user: string, text: string): Incident | null {
    const inc = this.open.get(id);
    if (!inc) return null;
    this.push(inc, { t: this.now(), kind: "note", user, text: text.trim().slice(0, 500) });
    inc.updatedAt = this.now();
    this.emit(inc);
    return inc;
  }

  /** a line from the BMS itself on an open incident's timeline (an escalation, a message sent) */
  addSystem(id: string, text: string) {
    const inc = this.open.get(id);
    if (!inc) return;
    this.push(inc, { t: this.now(), kind: "system", text: text.slice(0, 500) });
    inc.updatedAt = this.now();
    this.emit(inc);
  }

  /** close incidents that are cleared and acknowledged (called every second) */
  tick() {
    if (this.passive) return;
    const t = this.now();
    for (const inc of [...this.open.values()]) {
      if (inc.state !== "cleared" || !inc.acked || !inc.clearedAt || t - inc.clearedAt < CLOSE_MS) continue;
      inc.closedAt = t;
      this.open.delete(inc.id);
      for (const [k, v] of this.byKey) if (v === inc.id) this.byKey.delete(k);
      for (const [k, v] of this.byAlarm) if (v === inc.id) this.byAlarm.delete(k);
      this.closed.unshift(inc);
      if (this.closed.length > MAX_CLOSED) this.closed.pop();
      this.emit(inc, true);
    }
  }

}
