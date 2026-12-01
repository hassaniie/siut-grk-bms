import type { Alarm, Handover, HandoverReport, Priority, Registry, ShiftEntry, ShiftInfo, ShiftTag } from "@bms/shared";
import { alarmIdOf, CLINICAL_BANDS, clinicalBand, DEFAULT_SCHEDULES, shiftAt } from "@bms/shared";
import type { AlarmEngine } from "./alarms";
import type { EventLog } from "./events";
import type { IncidentManager } from "./incidents";
import { alarmKpis } from "./kpi";
import type { OutageLog } from "./outages";
import type { TagDB } from "./tagdb";
import { isClosedWo, type WorkOrderBook } from "./workorders";

/**
 * Shift log and handover (F6). Operators write what the next shift should know into the shift log; at the end of
 * the shift the gateway builds the handover report (the plant as it stands and what happened during the shift)
 * from the same records every console sees, the outgoing operator hands it over with a note, and the incoming one
 * accepts it. Log entries and accepted handovers go to the audit journal; a handover waiting for acceptance
 * survives a restart.
 */
export const SHIFT_TAGS: ShiftTag[] = ["general", "plant", "safety", "maintenance", "visitor"];
export interface SavedShifts {
  seq: number;
  pending: Handover | null;
}
/** a journal record: a log entry or an accepted handover */
export type ShiftRecord = { kind: "entry"; entry: ShiftEntry } | { kind: "handover"; handover: Handover };

const KEEP_ENTRIES = 3000;
const KEEP_HANDOVERS = 60;

export class ShiftBook {
  entries: ShiftEntry[] = [];
  /** accepted handovers, newest first */
  handovers: Handover[] = [];
  pending: Handover | null = null;
  private seq = 1;
  private listeners: ((r: ShiftRecord | null) => void)[] = [];

  constructor(private events: EventLog, private now: () => number) {}

  /** every change: a record to journal (an entry, an accepted handover), or null for a pending handover */
  onChange(l: (r: ShiftRecord | null) => void) {
    this.listeners.push(l);
  }
  private changed(r: ShiftRecord | null) {
    for (const l of this.listeners) l(r);
  }

  current(): ShiftInfo {
    return shiftAt(this.now());
  }
  log(shift: ShiftInfo) {
    return this.entries.filter((e) => e.t >= shift.from && e.t < shift.to);
  }

  add(text: string, tag: ShiftTag, user: string): ShiftEntry {
    const t = this.now();
    const e: ShiftEntry = { id: this.seq++, t, shift: shiftAt(t).key, user, tag, text: text.trim().slice(0, 500) };
    this.entries.push(e);
    if (this.entries.length > KEEP_ENTRIES) this.entries.splice(0, this.entries.length - KEEP_ENTRIES);
    this.events.add({ kind: "shift", user, text: `Shift log${tag !== "general" ? ` (${tag})` : ""}: ${e.text}` });
    this.changed({ kind: "entry", entry: e });
    return e;
  }

  /** the outgoing operator hands the shift over: the report is frozen as it stands, waiting for the next shift */
  handOver(report: HandoverReport, user: string, note?: string): Handover {
    const h: Handover = { id: `HO-${report.shift.key}`, shift: report.shift, report, by: user, at: this.now(), note: note?.trim().slice(0, 1000) || undefined };
    this.pending = h;
    this.events.add({ kind: "shift", user, text: `Shift handover: ${report.shift.label} shift handed over${h.note ? ` — ${h.note}` : ""}; waiting for the next shift to accept` });
    this.changed(null);
    return h;
  }

  /** the incoming operator accepts the handover (anyone but the one who handed over, except in a demo) */
  accept(user: string, note: string | undefined, allowSelf: boolean): { ok: true; handover: Handover } | { ok: false; error: string; code: number } {
    const h = this.pending;
    if (!h) return { ok: false, error: "No handover is waiting", code: 404 };
    if (h.by === user && !allowSelf) return { ok: false, error: "The handover must be accepted by the incoming operator, not the one who handed over", code: 409 };
    h.acceptedBy = user;
    h.acceptedAt = this.now();
    h.acceptNote = note?.trim().slice(0, 1000) || undefined;
    this.pending = null;
    this.handovers = [h, ...this.handovers.filter((x) => x.id !== h.id)].slice(0, KEEP_HANDOVERS);
    this.events.add({ kind: "shift", user, text: `Shift handover accepted: ${h.shift.label} shift, handed over by ${h.by}${h.acceptNote ? ` — ${h.acceptNote}` : ""}` });
    this.changed({ kind: "handover", handover: h });
    return { ok: true, handover: h };
  }

  save(): SavedShifts {
    return { seq: this.seq, pending: this.pending };
  }
  restore(saved: SavedShifts | null | undefined, journalled: ShiftRecord[]) {
    for (const r of journalled) {
      if (r?.kind === "entry" && r.entry?.id) this.entries.push(r.entry);
      else if (r?.kind === "handover" && r.handover?.id) this.handovers = [r.handover, ...this.handovers.filter((x) => x.id !== r.handover.id)];
    }
    this.entries.sort((a, b) => a.t - b.t);
    this.entries.splice(0, Math.max(0, this.entries.length - KEEP_ENTRIES));
    this.handovers.splice(KEEP_HANDOVERS);
    if (saved?.pending?.id && !this.handovers.some((h) => h.id === saved.pending!.id)) this.pending = saved.pending;
    this.seq = Math.max(saved?.seq ?? 1, ...this.entries.map((e) => e.id + 1));
  }
}

export interface HandoverDeps {
  reg: Registry;
  db: TagDB;
  alarms: AlarmEngine;
  incidents: IncidentManager;
  workorders: WorkOrderBook;
  outages: OutageLog;
  events: EventLog;
  shifts: ShiftBook;
  roomName: (room: string) => string;
}

const byP = (): Record<Priority, number> => ({ 1: 0, 2: 0, 3: 0, 4: 0 });

/** build the handover report for a shift, from its start to now (or its end, for a past shift) */
export function buildHandover(x: HandoverDeps, shift: ShiftInfo, now: number): HandoverReport {
  const to = Math.min(now, shift.to);
  const inShift = (t?: number) => t !== undefined && t >= shift.from && t < shift.to && t <= now;
  const { reg, db, alarms } = x;
  const where = (room?: string, floor?: string) => (room ? x.roomName(room) : floor ?? "");
  const tag = (id?: string) => (id ? reg.deviceById.get(id)?.tag ?? id : "");

  // ---- the plant as it stands
  const active = alarms.list();
  const operator = active.filter((a) => !a.category);
  const actP = byP(), unackP = byP();
  for (const a of operator) {
    if (a.state === "SHELVED") continue;
    actP[a.priority]++;
    if (a.state === "UNACK_ACTIVE" || a.state === "UNACK_RTN") unackP[a.priority]++;
  }
  const overrides: HandoverReport["now"]["overrides"] = [];
  for (const p of reg.points) {
    if (p.key !== "mode" || !p.writable || !p.enum?.includes("manual") || db.str(p.idx) !== "manual") continue;
    const d = reg.deviceById.get(p.device)!;
    overrides.push({ kind: "manual", what: `${d.tag} in manual`, where: where(d.room, d.floor) });
  }
  for (const a of active) {
    if (a.state === "SHELVED") overrides.push({ kind: "shelved", what: `${a.message} · ${tag(a.device)}`, where: where(a.room, a.floor), since: a.ackAt, by: a.ackBy });
    else if (a.category === "disablement") overrides.push({ kind: "disabled", what: `${tag(a.device)} disabled`, where: where(a.room, a.floor), since: a.activeAt });
  }
  for (const s of DEFAULT_SCHEDULES) if (!s.enabled) overrides.push({ kind: "schedule", what: `Schedule "${s.title}" switched off` });

  const openWo = x.workorders.list();
  const clinical: HandoverReport["now"]["clinical"] = [];
  for (const d of reg.devices) {
    if (d.kind === "env") {
      const b = CLINICAL_BANDS[clinicalBand(d.room) ?? "patient"];
      const t = db.num(`${d.id}.temp`, NaN), rh = db.num(`${d.id}.rh`, NaN);
      const issue = t > b.temp[1] ? `too warm, ${t.toFixed(1)} °C` : t < b.temp[0] ? `too cold, ${t.toFixed(1)} °C` : rh > b.rh[1] ? `humid, ${Math.round(rh)} %` : rh < b.rh[0] ? `dry, ${Math.round(rh)} %` : "";
      if (issue) clinical.push({ room: where(d.room), issue });
    } else if (d.kind === "dp") {
      const fan = db.str(`${d.id}.fan`), pa = db.num(`${d.id}.pa`, NaN);
      if (fan !== "run") clinical.push({ room: where(d.room), issue: `exhaust fan ${fan}` });
      else if (pa > (CLINICAL_BANDS.isolation.pressurePa ?? -2.5) && !db.bool(`${d.id}.door`)) clinical.push({ room: where(d.room), issue: `not negative, ${pa.toFixed(1)} Pa` });
    }
  }
  const grid = db.str("SITE.WAPDA.EN.GRID.status");
  const onI1 = db.str("RF.LV.EN.ACBI1.state") === "closed", onI2 = db.str("RF.LV.EN.ACBI2.state") === "closed";
  const supply: HandoverReport["now"]["supply"] = onI1
    ? { source: "WAPDA", detail: "On WAPDA, generators on standby" }
    : onI2 ? { source: "Generators", detail: grid === "outage" ? "On generators: WAPDA supply failed" : "On generators: WAPDA back, waiting to retransfer" } : { source: "None", detail: "Main LV bus not supplied" };
  const water = reg.devices.filter((d) => d.kind === "tank").map((d) => {
    const eta = db.get(`${d.id}.eta`);
    return { tank: d.tag, level: Math.round(db.num(`${d.id}.level`, 0)), eta: typeof eta === "number" ? eta : null };
  });
  const maint = active.filter((a) => a.category === "maintenance");

  // ---- what happened during the shift
  const isAlert = (a: Alarm) => {
    if (a.category) return true;
    const p = reg.pointById.get(a.point);
    return Boolean(p?.alarms?.find((def) => alarmIdOf(p.id, def) === a.id)?.category);
  };
  const k = alarmKpis(alarms.history, active, shift.from, Math.max(shift.from + 60_000, to), now, isAlert);
  const allInc = [...x.incidents.list(), ...x.incidents.closed];
  const outages = [...(x.outages.current ? [x.outages.current] : []), ...x.outages.recent].filter((o) => inShift(o.start) && !o.synthetic);
  const allWo = [...openWo, ...x.workorders.closed];

  return {
    shift,
    generatedAt: now,
    now: {
      incidents: x.incidents.list().map((i) => ({ id: i.id, title: i.title, where: i.where, priority: i.priority, state: i.state, acked: i.acked, openedAt: i.openedAt })),
      active: actP,
      unacked: unackP,
      standing: k.standing,
      overrides,
      workorders: {
        open: openWo.filter((w) => w.status === "open").length,
        inProgress: openWo.filter((w) => w.status === "in-progress").length,
        onHold: openWo.filter((w) => w.status === "on-hold").length,
        overdue: openWo.filter((w) => now > w.due).map((w) => ({ id: w.id, title: w.title, team: w.team, due: w.due })),
      },
      clinical,
      supply,
      water,
      maintenance: { items: maint.length, withoutOrder: maint.filter((a) => !a.wo).length },
    },
    during: {
      alarms: { total: k.total, byPriority: k.byPriority, perTenMin: k.perTenMin.avg, peak: k.perTenMin.peak, floods: k.floods.windows, p1AckMedianS: k.ackSeconds.p1Median, top: k.top.slice(0, 5).map((t) => ({ message: t.message, device: tag(t.device), n: t.activations })) },
      incidents: {
        opened: allInc.filter((i) => inShift(i.openedAt)).map((i) => ({ id: i.id, title: i.title, priority: i.priority, openedAt: i.openedAt })),
        closed: allInc.filter((i) => inShift(i.closedAt)).map((i) => ({ id: i.id, title: i.title, closedAt: i.closedAt! })),
      },
      outages: outages.map((o) => ({ id: o.id, start: o.start, transferS: o.transferS, minutes: Math.round(((o.end ?? now) - o.start) / 60_000) })),
      workorders: {
        opened: allWo.filter((w) => inShift(w.createdAt) && !w.synthetic).map((w) => ({ id: w.id, title: w.title, team: w.team, priority: w.priority })),
        closed: allWo.filter((w) => isClosedWo(w) && inShift(w.doneAt) && !w.synthetic).map((w) => ({ id: w.id, title: w.title, status: w.status })),
      },
      commands: x.events.query(shift.from, to, 5000, "command").length,
      log: x.shifts.log(shift),
    },
  };
}
