import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Alarm, Bench3D, BmsEvent, BuildingDef, DevicesFile, Incident, OutboxMessage, WorkOrder } from "@bms/shared";
import { buildRegistry, DEFAULT_SCHEDULES } from "@bms/shared";
import { CONFIG } from "./config";
import { AlarmEngine, type AlarmRecord } from "./core/alarms";
import { loadUsers } from "./core/auth";
import { SimClock } from "./core/clock";
import { CommandService } from "./core/commands";
import { EventLog } from "./core/events";
import { History } from "./core/history";
import { seedHistory } from "./core/seed";
import { TagDB } from "./core/tagdb";
import { SimulatorDriver } from "./drivers/sim-driver";
import { Automation } from "./core/automation";
import { loadFieldConfig } from "./drivers/field-config";
import { FieldSupervisor } from "./drivers/field-supervisor";
import { FieldRouter } from "./drivers/router";
import { CalcEngine } from "./core/calc";
import { IncidentManager, type SavedIncidents } from "./core/incidents";
import { type OutageRecord, OutageLog } from "./core/outages";
import { Journal, StateFile } from "./core/journal";
import { postToCmms, type SavedWorkOrders, WorkOrderBook } from "./core/workorders";
import { type SavedShifts, ShiftBook, type ShiftRecord } from "./core/shifts";
import { EscalationEngine, loadRoster, outboxOnly, type SavedEscalations, webhookNotifier } from "./core/escalation";
import { BenchLog } from "./core/bench";
import { SystemMonitor } from "./core/monitor";
import { type HistoryBackend, HistoryStore } from "./core/store";
import { PgHistoryStore } from "./core/store-pg";
import { type HaRole, peerHealth, readRole, ReplicaFollower, type ReplicaPayload, restartSelf, writeRole } from "./core/replica";
import { type Session, SessionStore } from "./core/sessions";
import { startServer } from "./server";
import { Simulator } from "./sim";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = path.resolve(here, "../../../packages/shared/src/config");
const building = JSON.parse(fs.readFileSync(path.join(cfg, "building.json"), "utf8")) as BuildingDef;
const devicesFile = JSON.parse(fs.readFileSync(path.join(cfg, "devices.json"), "utf8")) as DevicesFile;

const reg = buildRegistry(devicesFile.devices);
const clock = new SimClock(CONFIG.simSpeed);
const db = new TagDB(reg, () => clock.now());
const events = new EventLog(() => clock.now());
const alarms = new AlarmEngine(reg, db, events, () => clock.now(), building);
// synthetic past (30 days of alarms and events) so a demo's reports are populated; never in a real installation
if (CONFIG.demo) seedHistory(reg, alarms, events, clock.now());

// ---- durable records: the audit journal and the state that must survive a restart
interface SavedState {
  v: 1;
  savedAt: number;
  alarms: Alarm[];
  incidents: SavedIncidents;
  schedules: Record<string, boolean>;
  /** before F7 the alarm engine numbered work orders itself */
  woSeq?: number;
  workorders?: SavedWorkOrders;
  shifts?: SavedShifts;
  escalations?: SavedEscalations;
  bench?: Bench3D[];
  sessions?: Session[];
  idleMin?: number;
  /** S7: on a standby, the recent closed records of the gateway in control (which live in that one's journal) */
  recent?: Recent;
}
interface Recent {
  events: BmsEvent[];
  alarms: AlarmRecord[];
  incidents: Incident[];
  outages: OutageRecord[];
  workorders: WorkOrder[];
  shifts: ShiftRecord[];
  outbox: OutboxMessage[];
}
const journal = new Journal(path.join(CONFIG.dataDir, "journal"), CONFIG.journalKey);
const stateFile = new StateFile<SavedState>(path.join(CONFIG.dataDir, "state.json"));
const past = { events: [] as BmsEvent[], alarms: [] as AlarmRecord[], incidents: [] as Incident[], outages: [] as OutageRecord[], workorders: [] as WorkOrder[], shifts: [] as ShiftRecord[], outbox: [] as OutboxMessage[] };
const keep = <T>(a: T[], x: T, max: number) => {
  a.push(x);
  if (a.length > max * 2) a.splice(0, a.length - max);
};
const check = journal.open((r) => {
  if (r.type === "event") keep(past.events, r.data as BmsEvent, 5000);
  else if (r.type === "alarm") keep(past.alarms, r.data as AlarmRecord, 5000);
  else if (r.type === "incident") keep(past.incidents, r.data as Incident, 200);
  else if (r.type === "outage") keep(past.outages, r.data as OutageRecord, 200);
  else if (r.type === "workorder") keep(past.workorders, r.data as WorkOrder, 500);
  else if (r.type === "shift") keep(past.shifts, r.data as ShiftRecord, 3000);
  else if (r.type === "escalation") keep(past.outbox, r.data as OutboxMessage, 1000);
});
const saved = stateFile.read();
// S7: a gateway that took over brings the recent records of the one it replaced (they live in that one's journal)
if (saved?.v === 1 && saved.recent) {
  const merge = <T>(into: T[], from: T[] | undefined, key: (x: T) => string) => {
    const seen = new Set(into.map(key));
    for (const x of from ?? []) if (!seen.has(key(x))) { into.push(x); seen.add(key(x)); }
  };
  merge(past.events, saved.recent.events, (e) => `${e.t}|${e.text}`);
  merge(past.alarms, saved.recent.alarms, (a) => `${a.id}|${a.activeAt}`);
  merge(past.incidents, saved.recent.incidents, (i) => i.id);
  merge(past.outages, saved.recent.outages, (o) => o.id);
  merge(past.workorders, saved.recent.workorders, (w) => `${w.id}|${w.status}|${w.doneAt ?? ""}`);
  merge(past.shifts, saved.recent.shifts, (r) => (r.kind === "entry" ? `e${r.entry.id}|${r.entry.t}` : `h${r.handover.id}`));
  merge(past.outbox, saved.recent.outbox, (m) => `${m.id}|${m.status}|${m.respondedAt ?? ""}`);
  past.events.sort((a, b) => a.t - b.t);
}
for (const e of past.events.slice(-5000)) {
  const { id: _id, ...rest } = e;
  events.seed(rest);
}
events.sort();
alarms.history.push(...past.alarms.slice(-5000));
alarms.history.sort((a, b) => a.activeAt - b.activeAt);
if (alarms.history.length > 5000) alarms.history.splice(0, alarms.history.length - 5000);
// S7: this instance's role (resolved with its peer before the drivers start; see below)
const ha: { role: HaRole; epoch: number; follower: ReplicaFollower | null } = { role: "primary", epoch: 0, follower: null };
const restoredAlarms = saved?.v === 1 && Array.isArray(saved.alarms) ? alarms.restore(saved.alarms) : 0;
for (const s of DEFAULT_SCHEDULES) if (typeof saved?.schedules?.[s.id] === "boolean") s.enabled = saved.schedules[s.id];
// signed-in consoles survive a restart (their tokens stay valid until they expire or are signed out)
const sessions = new SessionStore(CONFIG.sessionTtlMs, CONFIG.idleReauthMin * 60_000);
sessions.restore(saved?.sessions);
if (typeof saved?.idleMin === "number" && saved.idleMin >= 0) sessions.idleMs = saved.idleMin * 60_000; // an administrator's setting wins over the default

// cause & effect: triggered by the plant's points and acting through the driver, so it runs on a real site as in the demo
const automation: Automation = new Automation({ reg, db, events, now: () => clock.now(), roomName: (r): string => sim.ctx.roomName(r) });
const sim: Simulator = new Simulator(reg, db, clock, building, events, alarms, { ats: CONFIG.atsTimers, automation });
// S7/S11: the gateway's own health (field drivers, role, clock), written into the "BMS gateway" device's points
const monitor = new SystemMonitor(db, events, CONFIG.ntpServer);
// real field drivers for the points in data/field.json, in their own process under a watchdog (S7); the simulator
// serves the rest in demo mode (or everything when no field configuration exists)
const field = loadFieldConfig(path.join(CONFIG.dataDir, "field.json"), (id) => reg.pointById.has(id), (id) => reg.deviceById.has(id));
if (field?.errors.length) console.error("[bms-gateway] field.json problems:", field.errors);
const supervisor = field && Object.keys(field.config.points).length ? new FieldSupervisor(field.config, reg, db, events, monitor) : null;
monitor.historian = () => store?.health() ?? null;
monitor.connections = () => [...(supervisor?.connections ?? new Map()).entries()].map(([name, c]) => ({ name, ...c }));
// the demo plant runs in demo mode, or for everything when no field configuration exists
const simulated = CONFIG.demo || !supervisor;
const driver = new FieldRouter(simulated ? new SimulatorDriver(sim, CONFIG.tickMs) : null, supervisor, db);
automation.bind(driver, simulated);
// S9: durable history behind the live 12-hour buffer: SQLite in the data folder, or the site's PostgreSQL/TimescaleDB
const store: HistoryBackend | undefined =
  CONFIG.historyStore === "postgres" && CONFIG.pgUrl ? new PgHistoryStore(CONFIG.pgUrl, { manageTimescale: CONFIG.pgManageTimescale })
  : CONFIG.historyStore === "memory" ? undefined
  : new HistoryStore(path.join(CONFIG.dataDir, "history.db"));
if (CONFIG.historyStore === "postgres" && !CONFIG.pgUrl) console.error("[bms-gateway] BMS_HISTORY=postgres needs BMS_PG_URL: history is kept in data/history.db instead");
const history = new History(reg, db, clock, CONFIG.historySampleSec, CONFIG.historyKeepHours, store, CONFIG.demo);
const commands = new CommandService(reg, driver, events);
loadUsers();
const incidents = new IncidentManager(reg, alarms, events, () => clock.now(), (room) => sim.ctx.roomName(room), () => sim.automation.runs);
// F8: every WAPDA outage with its transfer time, retransfer and diesel (watching from before the driver starts)
const outages = new OutageLog(reg, db, () => clock.now());
outages.restore(past.outages);
if (CONFIG.demo) {
  // the demo's synthetic outages (from the seeded alarm history), so the log has a past
  const demo = alarms.history.filter((a) => a.code === "EN-101" && a.rtnAt).map((a, i): OutageRecord => {
    const transferS = 11 + ((i * 7) % 5) / 10 * 3;
    const hours = (a.rtnAt! - a.activeAt) / 3600_000;
    return { id: `DEMO-${i + 1}`, start: a.activeAt, onGenAt: a.activeAt + transferS * 1000, transferS: +transferS.toFixed(1), gridBackAt: a.rtnAt, end: a.rtnAt! + 15_000, retransferS: 15, fuelUsedL: Math.round(hours * 2 * (14 + 0.24 * 95)), gensets: ["GEN-1", "GEN-2"], synthetic: true };
  });
  outages.restore(demo);
}
incidents.restore(saved?.v === 1 ? saved.incidents : null, past.incidents.slice(-200).reverse());
// F7: the work-order register (open orders from the restart state, closed ones from the journal)
const workorders = new WorkOrderBook(reg, events, () => clock.now(), (room) => sim.ctx.roomName(room));
workorders.restore(saved?.v === 1 ? saved.workorders : null, past.workorders, alarms.list(), Number(saved?.woSeq) || 1);
if (CONFIG.demo) workorders.seedDemo(alarms.history);
// F6: the shift log and handovers (entries and accepted handovers from the journal, a pending one from the state)
const shifts = new ShiftBook(events, () => clock.now());
shifts.restore(saved?.v === 1 ? saved.shifts : null, past.shifts);
// F5: escalation to on-call staff. Messages are held in the outbox unless a messaging gateway is configured AND
// switched to live: a demo or a commissioning test never texts anyone
const notifier = CONFIG.notifyWebhook && CONFIG.notifyLive
  ? webhookNotifier(CONFIG.notifyWebhook, CONFIG.notifyToken || undefined)
  : outboxOnly(CONFIG.notifyWebhook ? "Messaging gateway configured but not live (BMS_NOTIFY_LIVE is not true): messages are held in the outbox" : undefined);
const escalation = new EscalationEngine(reg, incidents, events, () => clock.now(), loadRoster(path.join(CONFIG.dataDir, "oncall.json")), notifier);
escalation.restore(saved?.v === 1 ? saved.escalations : null, past.outbox);
// G4: 3D benchmark results from the site's consoles
const bench = new BenchLog();
bench.restore(saved?.v === 1 ? saved.bench : undefined);

// from here on every event, closed alarm and closed incident is journalled as it happens
events.onEvent((e) => journal.append("event", e, e.t));
alarms.onClosed((r) => journal.append("alarm", r, r.closedAt));
incidents.onChange((i, removed) => void (removed && ha.role !== "standby" && journal.append("incident", i, i.closedAt ?? clock.now())));
outages.onClosed((o) => void (ha.role !== "standby" && journal.append("outage", o, o.end ?? clock.now())));
workorders.onClosed((w) => journal.append("workorder", w, w.doneAt ?? clock.now()));
// the BMS saw the fault behind an order clear (the lamp reports OK, the unit runs again): evidence on the order
alarms.onClosed((r) => r.wo && workorders.cleared(r.wo, `Fault cleared: the BMS no longer reports "${r.message}"`));

// restart state, written a second after the last change (and on shutdown)
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const buildState = (): SavedState => ({ v: 1, savedAt: Date.now(), alarms: alarms.list(), incidents: incidents.saveState(), schedules: Object.fromEntries(DEFAULT_SCHEDULES.map((s) => [s.id, s.enabled])), workorders: workorders.save(), shifts: shifts.save(), escalations: escalation.save(), bench: bench.list, sessions: sessions.save(), idleMin: sessions.idleMs / 60_000 });
const saveState = () => {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (ha.role === "standby") return; // a standby keeps the instance in control's state instead (see keepState)
  try {
    stateFile.write(buildState());
  } catch (e) {
    console.error("[bms-gateway] could not save restart state:", e);
  }
};
const saveSoon = () => void (saveTimer ??= setTimeout(saveState, 1000));
// S7: what a standby gets: the restart state, and every 10 s the recent closed records too (it keeps the last copy)
let recentAt = 0;
const replicaState = (): ReplicaPayload["state"] => {
  const st = buildState() as SavedState;
  if (Date.now() - recentAt > 10_000) {
    recentAt = Date.now();
    st.recent = {
      events: events.recent(500),
      alarms: alarms.history.slice(-300),
      incidents: incidents.closed.slice(0, 50),
      outages: outages.recent.slice(0, 50),
      workorders: workorders.closed.filter((w) => !w.synthetic).slice(0, 100),
      shifts: [...shifts.entries.slice(-300).map((entry) => ({ kind: "entry" as const, entry })), ...shifts.handovers.slice(0, 10).map((handover) => ({ kind: "handover" as const, handover }))],
      outbox: escalation.outbox.slice(0, 100),
    };
  }
  return st as unknown as ReplicaPayload["state"];
};
alarms.onChange(saveSoon);
incidents.onChange(saveSoon);
bench.onChange(saveSoon);
escalation.onChange((m) => {
  saveSoon();
  journal.append("escalation", m, clock.now());
});
shifts.onChange((r) => {
  saveSoon();
  if (r) journal.append("shift", r, clock.now());
});
workorders.onChange((w, why) => {
  saveSoon();
  // F7: a copy of every change to the site CMMS, only when one is configured
  if (CONFIG.cmmsWebhook && why && !w.synthetic) void postToCmms(CONFIG.cmmsWebhook, CONFIG.cmmsToken || undefined, w, why).then((r) => workorders.cmms(w.id, r));
});
events.onEvent((e) => void ((e.kind === "command" || e.kind === "login") && saveSoon())); // schedule changes, sign-ins and sign-outs
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    saveState();
    journal.close();
    supervisor?.stop();
    void store?.close();
    console.log(`[bms-gateway] ${sig}: restart state saved, journal closed`);
    process.exit(0);
  });
}

// ---- S7: which role this instance takes (alone, in control, or standby to its peer)
if (CONFIG.peerUrl && CONFIG.replicaKey) {
  const mine = readRole(CONFIG.dataDir);
  const peer = await peerHealth(CONFIG.peerUrl);
  const peerInControl = peer.ok && (peer.role === "primary" || peer.role === "active");
  const myEpoch = mine?.epoch ?? 0;
  ha.epoch = myEpoch;
  if (mine?.role === "active" && !(peerInControl && (peer.epoch ?? 0) > myEpoch)) ha.role = "active";
  else if (peerInControl && ((peer.epoch ?? 0) > myEpoch || CONFIG.haRole === "standby" || mine?.role === "standby")) ha.role = "standby";
  else if (CONFIG.haRole === "standby" && !peerInControl) ha.role = "standby"; // the follower takes over if the peer stays silent
  else ha.role = "primary";
}
if (ha.role === "standby") {
  // mirror the instance in control: no drivers, no alarm evaluation, no escalation; consoles get a read-only view
  alarms.passive = true;
  incidents.passive = true;
  escalation.passive = true;
  automation.passive = true;
  ha.follower = new ReplicaFollower({
    peer: CONFIG.peerUrl, key: CONFIG.replicaKey, hash: reg.hash, dataDir: CONFIG.dataDir, db, alarms, incidents, events, sessions,
    keepState: (state) => { try { stateFile.write(state as unknown as SavedState); } catch (e) { console.error("[bms-gateway] could not keep the replicated state:", e); } },
    promote: (reason, epoch) => {
      events.add({ kind: "system", text: `Standby taking over: ${reason}` });
      writeRole(CONFIG.dataDir, { role: "active", epoch, since: Date.now(), reason });
      console.log(`[bms-gateway] taking over (epoch ${epoch}): ${reason}`);
      restartSelf();
    },
  });
  ha.follower.start();
} else {
  await driver.start();
  // fencing: a peer in control with a newer epoch means this instance has been replaced: step down to standby
  if (CONFIG.peerUrl && CONFIG.replicaKey) {
    setInterval(async () => {
      const peer = await peerHealth(CONFIG.peerUrl);
      if (!peer.ok || (peer.role !== "primary" && peer.role !== "active")) return;
      if ((peer.epoch ?? 0) > ha.epoch || ((peer.epoch ?? 0) === ha.epoch && CONFIG.haRole === "standby" && peer.role === "active")) {
        events.add({ kind: "system", text: `Another gateway is in control (epoch ${peer.epoch}): stepping down to standby` });
        writeRole(CONFIG.dataDir, { role: "standby", epoch: peer.epoch ?? 0, since: Date.now(), reason: "peer in control with a newer epoch" });
        saveState();
        restartSelf();
      }
    }, 5000);
  }
}
monitor.setRole(ha.role === "standby" ? "standby" : ha.role === "active" ? "active" : "primary");
alarms.recheck(); // restored alarms against the plant as it reads now
// F8/F11: forecasts and autonomy, recomputed from the live values every 5 s
const calc = new CalcEngine(reg, db, () => clock.now());
if (ha.role !== "standby") calc.tick();
setInterval(() => void (ha.role !== "standby" && calc.tick()), 5000);
// F5: unacknowledged incidents against the escalation policy, every 5 s
setInterval(() => escalation.tick(), 5000);
// alarm on-delays and shelving times: the demo plant's cycle checks them; without it (a real site) this does
if (!simulated) setInterval(() => void (ha.role !== "standby" && alarms.tick()), 1000);
// S7/S11: the gateway's own health as points (event-loop delay, uptime, clock against NTP, field drivers, role)
monitor.start();
if (field?.errors.length) events.add({ kind: "system", text: `Field configuration: ${field.errors.length} problem${field.errors.length > 1 ? "s" : ""}: ${field.errors.slice(0, 3).join("; ")}${field.errors.length > 3 ? "…" : ""}` });
events.add({ kind: "system", text: `BMS gateway started — ${reg.devices.length} devices, ${reg.points.length} points (driver: ${driver.name})` });
if (check.records) {
  events.add({
    kind: "system",
    text: check.ok
      ? `Audit journal checked: ${check.records.toLocaleString("en-GB")} records in ${check.files} file${check.files > 1 ? "s" : ""}, chain intact${restoredAlarms ? `; ${restoredAlarms} active alarm${restoredAlarms > 1 ? "s" : ""} restored` : ""}`
      : `Audit journal check FAILED: ${check.breaks[0].reason} (${check.breaks[0].file}, line ${check.breaks[0].line})${check.breaks.length > 1 ? ` and ${check.breaks.length - 1} more` : ""}`,
  });
}
if (!check.ok) console.error("[bms-gateway] audit journal check failed:", check.breaks);
history.sample();
let lastSample = clock.now();
setInterval(() => {
  if (clock.now() - lastSample >= CONFIG.historySampleSec * 1000) {
    history.sample();
    lastSample = clock.now();
  }
}, 1000);

// last line of defence: log and keep serving (handlers validate their input and catch their own errors)
process.on("unhandledRejection", (e) => console.error("[bms-gateway] unhandled rejection:", e));
await startServer({ devicesFile, hash: reg.hash, db, alarms, events, history, commands, sim, incidents, journal, sessions, outages, workorders, shifts, escalation, bench, monitor, ha: { ...ha, get role() { return ha.role; }, get epoch() { return ha.epoch; }, follower: ha.follower, buildState: () => replicaState(), peer: CONFIG.peerUrl } });
console.log(`[bms-gateway] listening on ${CONFIG.tlsCert && CONFIG.tlsKey ? "https" : "http"}://${CONFIG.host}:${CONFIG.port}  (demo=${CONFIG.demo}, devices=${reg.devices.length}, points=${reg.points.length}, hash=${reg.hash}, journal=${check.records} records${check.ok ? "" : " BROKEN"})`);
