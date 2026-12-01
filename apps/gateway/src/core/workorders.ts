import type { Alarm, FloorId, Priority, Registry, SystemId, WoEntry, WoSource, WoStatus, WorkOrder } from "@bms/shared";
import { alarmIdOf, WO_DUE_HOURS, woTeamFor } from "@bms/shared";
import type { AlarmEngine } from "./alarms";
import type { EventLog } from "./events";

/**
 * Maintenance work orders (F7): the register the maintenance desk works from. An order is raised from an operator
 * alarm, a maintenance item (lamp, filter, service interval), an HVAC insight, or by hand; it goes to a team with a
 * due time from its priority, and moves open → in progress ⇄ on hold → done (or cancelled), each step logged with
 * who and when. When the BMS sees the fault clear, the order says so, as evidence for whoever closes it.
 * Open orders survive a restart (restart state); closed ones go to the audit journal. A site CMMS can take a copy of
 * every change through a webhook (BMS_CMMS_WEBHOOK); nothing is sent unless one is configured.
 */
export const WO_NEXT: Record<WoStatus, WoStatus[]> = {
  open: ["in-progress", "on-hold", "done", "cancelled"],
  "in-progress": ["on-hold", "done", "cancelled"],
  "on-hold": ["in-progress", "done", "cancelled"],
  done: ["open"],
  cancelled: ["open"],
};
export const WO_STATUS_LABEL: Record<WoStatus, string> = { open: "Open", "in-progress": "In progress", "on-hold": "On hold", done: "Done", cancelled: "Cancelled" };
export const isClosedWo = (w: WorkOrder) => w.status === "done" || w.status === "cancelled";

export interface NewWorkOrder {
  title: string;
  priority: Priority;
  system: SystemId;
  team?: string;
  device?: string;
  room?: string;
  floor?: FloorId;
  source: WoSource;
  ref?: string;
  code?: string;
  note?: string;
}
export interface SavedWorkOrders {
  seq: number;
  open: WorkOrder[];
}
export type WoChange = { status?: WoStatus; assignee?: string; note?: string };

const MAX_CLOSED = 500;
const MAX_LOG = 60;

export class WorkOrderBook {
  seq = 1;
  private open = new Map<string, WorkOrder>();
  /** closed orders, newest first */
  closed: WorkOrder[] = [];
  private listeners: ((w: WorkOrder, why?: string) => void)[] = [];
  private closedListeners: ((w: WorkOrder) => void)[] = [];

  constructor(private reg: Registry, private events: EventLog, private now: () => number, private roomName: (room: string) => string) {}

  /** every change; `why` says what happened (created, status:done, assigned, note, cleared), empty for bookkeeping */
  onChange(l: (w: WorkOrder, why?: string) => void) {
    this.listeners.push(l);
  }
  onClosed(l: (w: WorkOrder) => void) {
    this.closedListeners.push(l);
  }
  private changed(w: WorkOrder, why?: string) {
    for (const l of this.listeners) l(w, why);
  }

  /** open orders, most urgent first, then oldest */
  list() {
    return [...this.open.values()].sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);
  }
  get(id: string) {
    return this.open.get(id) ?? this.closed.find((w) => w.id === id);
  }
  /** the open order already raised from this alarm or insight, if any */
  openFor(ref: string) {
    for (const w of this.open.values()) if (w.ref === ref) return w;
    return undefined;
  }

  private where(w: Pick<WorkOrder, "device" | "room">) {
    const d = w.device ? this.reg.deviceById.get(w.device) : undefined;
    const room = w.room ? this.roomName(w.room) : "";
    return [d?.tag, room].filter(Boolean).join(" · ");
  }
  private entry(w: WorkOrder, e: Omit<WoEntry, "t">) {
    w.log.push({ t: this.now(), ...e });
    if (w.log.length > MAX_LOG) w.log.splice(1, w.log.length - MAX_LOG); // the first entry (created) always stays
  }

  create(input: NewWorkOrder, user: string, id?: string): WorkOrder {
    const t = this.now();
    const d = input.device ? this.reg.deviceById.get(input.device) : undefined;
    const w: WorkOrder = {
      id: id ?? `WO-${String(this.seq++).padStart(4, "0")}`,
      title: input.title.trim().slice(0, 160),
      status: "open",
      priority: input.priority,
      system: input.system,
      team: input.team ?? woTeamFor(input.system, d?.kind),
      device: input.device,
      room: input.room ?? d?.room,
      floor: input.floor ?? d?.floor,
      source: input.source,
      ref: input.ref,
      code: input.code,
      createdAt: t,
      createdBy: user,
      due: t + WO_DUE_HOURS[input.priority] * 3600_000,
      log: [],
    };
    this.entry(w, { user, kind: "created", text: input.note?.trim() ? input.note.trim().slice(0, 500) : `Raised from ${SOURCE_TEXT[input.source]}` });
    this.open.set(w.id, w);
    const where = this.where(w);
    this.events.add({ kind: "command", system: w.system, device: w.device, user, text: `Work order ${w.id} raised: ${w.title}${where ? " · " + where : ""} (${w.team}, P${w.priority})` });
    this.changed(w, "created");
    return w;
  }

  /** the order for an alarm or maintenance item: its existing open order, or a new one */
  fromAlarm(a: Alarm, user: string): WorkOrder {
    const existing = (a.wo && this.open.get(a.wo)) || this.openFor(a.id);
    if (existing) return existing;
    return this.create({ title: a.message, priority: a.priority, system: a.system, device: a.device, room: a.room, floor: a.floor, source: a.category === "maintenance" ? "maintenance" : "alarm", ref: a.id, code: a.code }, user);
  }

  /**
   * Move an order on, assign it or add a note. Cancelling and reopening are a supervisor's call; the rest anyone
   * who can acknowledge alarms may do. Returns the order, or why the change was refused.
   */
  update(id: string, change: WoChange, user: string, supervisor: boolean): { ok: true; wo: WorkOrder } | { ok: false; error: string; code: number } {
    const w = this.get(id);
    if (!w) return { ok: false, error: "No such work order", code: 404 };
    const note = change.note?.trim().slice(0, 500);
    let moved = false;
    if (change.status && change.status !== w.status) {
      moved = true;
      const to = change.status;
      if (!WO_NEXT[w.status].includes(to)) return { ok: false, error: `A work order that is ${WO_STATUS_LABEL[w.status].toLowerCase()} cannot be set to ${WO_STATUS_LABEL[to].toLowerCase()}`, code: 409 };
      if ((to === "cancelled" || to === "open") && !supervisor) return { ok: false, error: "Cancelling or reopening a work order needs a supervisor", code: 403 };
      const t = this.now();
      const from = w.status;
      w.status = to;
      if (to === "in-progress") w.startedAt ??= t;
      if (to === "done" || to === "cancelled") {
        w.doneAt = t;
        w.closedBy = user;
      }
      if (to === "open") {
        w.doneAt = undefined;
        w.closedBy = undefined;
      }
      this.entry(w, { user, kind: "status", text: `${WO_STATUS_LABEL[from]} → ${WO_STATUS_LABEL[to]}${note ? `: ${note}` : ""}` });
      const where = this.where(w);
      this.events.add({ kind: "command", system: w.system, device: w.device, user, text: `Work order ${w.id} ${to === "open" ? "reopened" : WO_STATUS_LABEL[to].toLowerCase()}: ${w.title}${where ? " · " + where : ""}${note ? ` — ${note}` : ""}` });
      if (isClosedWo(w)) {
        this.open.delete(w.id);
        this.closed = [w, ...this.closed.filter((x) => x.id !== w.id)].slice(0, MAX_CLOSED);
        for (const l of this.closedListeners) l(w);
      } else if (!this.open.has(w.id)) {
        this.closed = this.closed.filter((x) => x.id !== w.id);
        this.open.set(w.id, w);
      }
    }
    if (change.assignee !== undefined) {
      const who = change.assignee.trim().slice(0, 60);
      if (who !== (w.assignee ?? "")) {
        w.assignee = who || undefined;
        this.entry(w, { user, kind: "assign", text: who ? `Assigned to ${who}` : "Unassigned" });
        this.events.add({ kind: "command", system: w.system, device: w.device, user, text: `Work order ${w.id} ${who ? `assigned to ${who}` : "unassigned"}` });
      }
    }
    if (note && !moved) this.entry(w, { user, kind: "note", text: note });
    this.changed(w, moved ? `status:${w.status}` : change.assignee !== undefined ? "assigned" : "note");
    return { ok: true, wo: w };
  }

  /** the BMS saw the fault behind an order clear: say so on the order (whoever closes it has the evidence) */
  cleared(id: string, text: string) {
    const w = this.open.get(id);
    if (!w || w.clearedAt) return;
    w.clearedAt = this.now();
    this.entry(w, { user: "BMS", kind: "system", text });
    this.changed(w, "cleared");
  }

  /** the site CMMS's answer to a webhook call */
  cmms(id: string, r: WorkOrder["cmms"]) {
    const w = this.get(id);
    if (!w) return;
    w.cmms = { ...w.cmms, ...r };
    this.changed(w);
  }

  save(): SavedWorkOrders {
    return { seq: this.seq, open: this.list() };
  }
  /**
   * Restore after a restart: open orders from the restart state, closed ones from the journal (the latest record of
   * each wins), and an order for any alarm that carries a work-order number the book does not know (raised before
   * the register existed), so the alarm and the register always agree.
   */
  restore(saved: SavedWorkOrders | null | undefined, journalled: WorkOrder[], alarms: Alarm[], legacySeq = 1) {
    // due times follow priority from the moment an order was raised (orders carried over from before the register
    // were once given theirs from the restart instead)
    for (const w of saved?.open ?? []) if (w?.id && !isClosedWo(w)) this.open.set(w.id, { ...w, log: Array.isArray(w.log) ? w.log : [], due: Math.min(w.due, w.createdAt + WO_DUE_HOURS[w.priority] * 3600_000) });
    const seen = new Set<string>();
    for (const w of [...journalled].reverse()) {
      if (!w?.id || seen.has(w.id) || this.open.has(w.id)) continue;
      seen.add(w.id);
      this.closed.push(w);
    }
    this.closed.sort((a, b) => (b.doneAt ?? b.createdAt) - (a.doneAt ?? a.createdAt));
    this.closed.splice(MAX_CLOSED);
    const num = (id?: string) => (id && /^WO-\d+$/.test(id) ? Number(id.slice(3)) : 0);
    for (const a of alarms) {
      if (!a.wo || this.get(a.wo)) continue;
      const w = this.create({ title: a.message, priority: a.priority, system: a.system, device: a.device, room: a.room, floor: a.floor, source: a.category === "maintenance" ? "maintenance" : "alarm", ref: a.id, code: a.code, note: "Carried over from the maintenance queue" }, a.ackBy ?? "BMS", a.wo);
      w.createdAt = Math.min(w.createdAt, a.ackAt ?? a.activeAt);
      w.due = w.createdAt + WO_DUE_HOURS[w.priority] * 3600_000;
      w.log[0].t = w.createdAt;
    }
    this.seq = Math.max(this.seq, saved?.seq ?? 1, legacySeq, ...[...this.open.values(), ...this.closed].map((w) => num(w.id) + 1));
  }

  /** the demo's history: closed orders for the seeded maintenance items, marked synthetic (never in a real installation) */
  seedDemo(history: Alarm[]) {
    // seeded records may predate their alarm becoming a maintenance item: judge them by today's definition
    const maintenance = (a: Alarm) => {
      if (a.category) return a.category === "maintenance";
      const p = this.reg.pointById.get(a.point);
      return p?.alarms?.find((d) => alarmIdOf(p.id, d) === a.id)?.category === "maintenance";
    };
    const items = history.filter((a) => a.rtnAt && maintenance(a)).slice(-12);
    const people = ["M. Aslam", "S. Raza", "K. Bibi", "A. Hussain"];
    items.forEach((a, i) => {
      const createdAt = a.activeAt + 25 * 60_000;
      const doneAt = Math.max(createdAt + 40 * 60_000, a.rtnAt! - 5 * 60_000);
      const d = this.reg.deviceById.get(a.device);
      const who = people[i % people.length];
      this.closed.push({
        id: `DEMO-WO-${i + 1}`, title: a.message, status: "done", priority: a.priority, system: a.system, team: woTeamFor(a.system, d?.kind),
        device: a.device, room: a.room, floor: a.floor, source: "maintenance", ref: a.id, code: a.code, createdAt, createdBy: "operator",
        due: createdAt + WO_DUE_HOURS[a.priority] * 3600_000, assignee: who, startedAt: createdAt + 15 * 60_000, doneAt, closedBy: "supervisor", clearedAt: a.rtnAt,
        log: [{ t: createdAt, user: "operator", kind: "created", text: "Raised from the maintenance queue" }, { t: doneAt, user: "supervisor", kind: "status", text: "In progress → Done: replaced and tested" }],
        synthetic: true,
      });
    });
    this.closed.sort((a, b) => (b.doneAt ?? b.createdAt) - (a.doneAt ?? a.createdAt));
  }
}

const SOURCE_TEXT: Record<WoSource, string> = { alarm: "an alarm", maintenance: "the maintenance queue", insight: "an HVAC insight", manual: "a request" };

/** raise (or return) the work order for an active alarm or maintenance item, and mark the alarm with it */
export function raiseForAlarm(alarms: AlarmEngine, book: WorkOrderBook, id: string, user: string): { alarm: Alarm; wo: WorkOrder } | null {
  const a = alarms.active.get(id);
  if (!a) return null;
  const wo = book.fromAlarm(a, user);
  const alarm = alarms.attachWorkOrder(id, wo.id, user) ?? a;
  return { alarm, wo };
}

/**
 * Send an order to the site CMMS (F7): a JSON POST of the whole order, with a bearer token when one is set. Called
 * only when BMS_CMMS_WEBHOOK is configured; never throws, and records the answer (or the error) on the order.
 */
export async function postToCmms(url: string, token: string | undefined, w: WorkOrder, why: string): Promise<WorkOrder["cmms"]> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ event: why, site: "SIUT GRK", workOrder: { ...w, log: w.log.slice(-5) } }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { error: `CMMS answered ${res.status}` };
    const body = (await res.json().catch(() => null)) as { id?: unknown; ref?: unknown } | null;
    const ref = !body ? undefined : typeof body.ref === "string" ? body.ref : typeof body.id === "string" || typeof body.id === "number" ? String(body.id) : undefined;
    return { sentAt: Date.now(), ref, error: undefined };
  } catch (e) {
    return { error: `CMMS not reached: ${(e as Error).message}` };
  }
}
