import fs from "node:fs";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import type { ClientMsg, CommandRequest, DevicesFile, Priority, PublicSummary, Role, ServerMsg, SystemId, UserInfo, WoStatus, WorkOrder } from "@bms/shared";
import { alarmIdOf, can, canReport, DEFAULT_SCHEDULES, ESCALATION_MIN, PA_MESSAGES, previousShift, SCENARIOS, SYSTEM_BY_ID, WO_TEAMS } from "@bms/shared";
import { CONFIG } from "./config";
import type { AlarmEngine } from "./core/alarms";
import { clearCookie, cookieToken, demoUser, issueToken, sessionCookie, verifyLogin, verifyToken } from "./core/auth";
import type { CommandService } from "./core/commands";
import type { EventLog } from "./core/events";
import type { History } from "./core/history";
import type { IncidentManager } from "./core/incidents";
import type { Journal } from "./core/journal";
import type { SessionStore } from "./core/sessions";
import { alarmKpis } from "./core/kpi";
import type { OutageLog } from "./core/outages";
import { raiseForAlarm, WO_STATUS_LABEL, type WorkOrderBook } from "./core/workorders";
import { buildHandover, SHIFT_TAGS, type ShiftBook } from "./core/shifts";
import type { EscalationEngine } from "./core/escalation";
import { BenchLog } from "./core/bench";
import type { SystemMonitor } from "./core/monitor";
import { type HaRole, keyOk, type ReplicaFollower, type ReplicaPayload } from "./core/replica";
import { publicSummary } from "./core/summary";
import { originAllowed, parseClientMsg } from "./core/validate";
import type { StoreStats } from "./core/store";
import type { TagDB } from "./core/tagdb";
import type { Simulator } from "./sim";

interface Deps {
  devicesFile: DevicesFile;
  hash: string;
  db: TagDB;
  alarms: AlarmEngine;
  events: EventLog;
  history: History;
  commands: CommandService;
  sim: Simulator;
  incidents: IncidentManager;
  journal: Journal;
  sessions: SessionStore;
  outages: OutageLog;
  workorders: WorkOrderBook;
  shifts: ShiftBook;
  escalation: EscalationEngine;
  bench: BenchLog;
  monitor: SystemMonitor;
  /** S7: this instance's role in a hot-standby pair */
  ha: { readonly role: HaRole; readonly epoch: number; follower: ReplicaFollower | null; buildState: () => ReplicaPayload["state"]; peer: string };
}

type Authed = UserInfo & { sid: string };
const IDLE_REFUSAL = "This console has been idle: confirm it is you before controlling the plant";

export async function startServer(deps: Deps) {
  const { db, alarms, events, history, commands, sim, incidents, journal, sessions, outages, workorders, shifts, escalation, bench, monitor, ha } = deps;
  const STANDBY_REFUSAL = () => `This is the standby gateway: a read-only view. Control is on ${ha.peer || "the other gateway"}.`;
  // TLS on the gateway itself when certificate files are given (S5); in production it usually ends at a reverse proxy
  const tls = CONFIG.tlsCert && CONFIG.tlsKey ? { cert: fs.readFileSync(CONFIG.tlsCert), key: fs.readFileSync(CONFIG.tlsKey) } : null;
  const opts = { logger: false, bodyLimit: 1_048_576, trustProxy: CONFIG.trustProxy };
  const app = (tls ? Fastify({ ...opts, https: tls }) : Fastify(opts)) as unknown as FastifyInstance;
  const secure = (req: FastifyRequest) => req.protocol === "https";
  // CORS: only the HMI on this host (any port) and configured origins, with credentials (the session cookie)
  await app.register(cors, { delegator: (req, cb) => cb(null, { origin: originAllowed(req.headers.origin, req.headers.host, CONFIG.allowedOrigins), credentials: true }) });
  // over TLS, browsers must never fall back to plain HTTP for this host
  app.addHook("onSend", async (req, reply) => {
    if (secure(req)) reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
  });

  /** the signed-in user: the HttpOnly session cookie (browsers) or a Bearer token (integrations), with a live session */
  const authOf = async (req: FastifyRequest): Promise<(Authed & { bearer: boolean }) | null> => {
    const h = req.headers.authorization;
    const bearer = h?.startsWith("Bearer ") ? h.slice(7) : null;
    const u = await verifyToken(bearer ?? cookieToken(req.headers.cookie));
    if (!u || !sessions.get(u.sid)) return null;
    return { ...u, bearer: Boolean(bearer) };
  };
  const simInfo = () => ({ speed: sim.clock.speed, time: sim.clock.now(), scenario: sim.scenario });

  // public: load balancers, the watchdog and the peer read it (the role says which instance is in control). A proxy in
  // front of a pair checks /api/health?active=1, which answers 503 on the standby, so it always routes to the one in control
  app.get<{ Querystring: { active?: string } }>("/api/health", async (req, reply) => {
    const body = { ok: true, demo: CONFIG.demo, summary: CONFIG.loginSummary, points: db.values.length, hash: deps.hash, time: Date.now(), role: ha.role, epoch: ha.epoch, field: monitor.field };
    if (req.query.active && ha.role === "standby") return reply.code(503).send({ ...body, ok: false });
    return body;
  });
  // S7: what the instance in control hands its standby (replication key, not a session)
  app.get("/api/replica/state", async (req, reply) => {
    if (!keyOk(req.headers["x-bms-replica"], CONFIG.replicaKey)) return reply.code(401).send({ error: "Replication key missing or wrong" });
    if (ha.role === "standby") return reply.code(409).send({ error: "This instance is the standby" });
    const payload: ReplicaPayload = { hash: deps.hash, role: ha.role, epoch: ha.epoch, savedAt: Date.now(), state: ha.buildState(), events: events.recent(200), values: db.snapshot() };
    return payload;
  });

  // Sign-in screen vitals: aggregates only, recomputed at most once a second however many screens poll.
  let summary: { at: number; v: PublicSummary } | null = null;
  app.get("/api/public/summary", async (_req, reply) => {
    if (!CONFIG.loginSummary) return reply.code(404).send({ error: "Not enabled" });
    if (!summary || Date.now() - summary.at > 1000) summary = { at: Date.now(), v: publicSummary(db.reg, db, alarms, sim.clock) };
    return summary.v;
  });

  // Sign-in throttling: 5 failures for one username, or 20 from one address (a shared console), within 5 min
  // lock that username or address out of password sign-in for 5 min.
  const USER_LIMIT = 5, IP_LIMIT = 20, FAIL_WINDOW = 5 * 60_000, LOCK_MS = 5 * 60_000;
  const failures = new Map<string, { n: number; first: number; lockedUntil: number }>();
  const lockLeft = (k: string) => Math.max(0, (failures.get(k)?.lockedUntil ?? 0) - Date.now());
  const recordFailure = (k: string, limit: number): boolean => {
    const now = Date.now();
    if (failures.size > 5000) for (const [key, f] of failures) if (f.lockedUntil < now && now - f.first > FAIL_WINDOW) failures.delete(key);
    const f = failures.get(k);
    if (!f || (f.lockedUntil < now && now - f.first > FAIL_WINDOW)) {
      failures.set(k, { n: 1, first: now, lockedUntil: 0 });
      return false;
    }
    f.n++;
    if (f.n >= limit && f.lockedUntil < now) {
      f.lockedUntil = now + LOCK_MS;
      return true;
    }
    return false;
  };

  app.post<{ Body: { username: string; password: string } }>("/api/auth/login", async (req, reply) => {
    const username = String(req.body?.username ?? "").slice(0, 100);
    const keys = [`ip:${req.ip}`, `user:${username.toLowerCase()}`];
    const wait = Math.max(...keys.map(lockLeft));
    if (wait > 0) {
      const min = Math.ceil(wait / 60_000);
      return reply.code(429).header("retry-after", String(Math.ceil(wait / 1000))).send({ error: `Too many failed sign-ins. Try again in ${min} minute${min > 1 ? "s" : ""}.` });
    }
    const u = verifyLogin(username, String(req.body?.password ?? "").slice(0, 200));
    if (!u) {
      events.add({ kind: "login", user: username || "?", text: `Failed sign-in attempt from ${req.ip}` });
      const ipLocked = recordFailure(keys[0], IP_LIMIT), userLocked = recordFailure(keys[1], USER_LIMIT);
      if (userLocked) events.add({ kind: "login", user: username || "?", text: `Sign-in locked for ${LOCK_MS / 60_000} min after ${USER_LIMIT} failed attempts` });
      if (ipLocked) events.add({ kind: "login", user: username || "?", text: `Sign-ins from ${req.ip} locked for ${LOCK_MS / 60_000} min after ${IP_LIMIT} failed attempts` });
      return reply.code(401).send({ error: "Invalid username or password" });
    }
    for (const k of keys) failures.delete(k);
    events.add({ kind: "login", user: u.username, text: `${u.username} signed in from ${req.ip}` });
    return startSession(req, reply, u, false);
  });
  app.post<{ Body: { role: Role; want?: string } }>("/api/auth/demo", async (req, reply) => {
    const u = demoUser(req.body?.role);
    if (!u) return reply.code(403).send({ error: "Demo sign-in disabled" });
    events.add({ kind: "login", user: u.username, text: `${u.username} signed in (demo) from ${req.ip}` });
    return startSession(req, reply, u, true);
  });
  /** a server-side session, its token in an HttpOnly cookie; the body carries the token only for integrations that ask */
  async function startSession(req: FastifyRequest, reply: FastifyReply, u: UserInfo, demo: boolean) {
    const s = sessions.create(u, req.ip, demo);
    const token = await issueToken(u, s.sid);
    reply.header("set-cookie", sessionCookie(token, secure(req), Math.round(CONFIG.sessionTtlMs / 1000)));
    return { user: u, ...((req.body as { want?: string } | undefined)?.want === "token" ? { token } : {}) };
  }

  // Guard for the rest of /api. A request that changes something must carry the HMI's x-bms-csrf header: a page on
  // another origin cannot add it without a CORS preflight, which this gateway refuses (CSRF defence beside SameSite).
  const isPublic = (url: string) => /^\/api\/(auth\/(login|demo|logout)|health|public\/|replica\/state)/.test(url);
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    const changes = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    if (changes && req.headers["x-bms-csrf"] !== "1" && !req.headers.authorization) return reply.code(403).send({ error: "Request refused: missing x-bms-csrf header" });
    if (isPublic(req.url)) return;
    const u = await authOf(req);
    if (!u) return reply.code(401).send({ error: "Not signed in" });
    (req as FastifyRequest & { user: Authed }).user = u;
    // S7: a standby changes nothing (its state is the instance in control's); signing in and out, and promotion, still work
    if (changes && ha.role === "standby" && !/^\/api\/(auth|replica)\//.test(req.url)) return reply.code(503).send({ error: STANDBY_REFUSAL() });
  });
  // S7: an administrator tells this standby to take control now (the other instance steps down when it sees the newer epoch)
  app.post("/api/replica/promote", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "admin")) return reply.code(403).send({ error: "Only an administrator can switch gateways" });
    if (ha.role !== "standby" || !ha.follower) return reply.code(409).send({ error: "This gateway is already in control" });
    ha.follower.promoteNow(u.username);
    return { ok: true, restarting: true };
  });
  const reqUser = (req: FastifyRequest) => (req as FastifyRequest & { user: Authed }).user;
  /** control from a console idle too long needs the user confirmed first (S4); otherwise it counts as activity */
  const activeOr403 = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const u = reqUser(req);
    if (sessions.idle(u.sid)) {
      void reply.code(403).send({ error: IDLE_REFUSAL, reauth: true });
      return false;
    }
    sessions.touch(u.sid);
    return true;
  };

  // a one-minute ticket for the live socket when the HMI's pages come from another host (hosted demo: the API is proxied
  // through the HMI's host, so the session cookie belongs to that host and never reaches this one). The socket checks
  // the ticket's session is still live, exactly as for the cookie.
  app.post("/api/auth/ws-ticket", async (req) => {
    const { sid, ...u } = reqUser(req);
    return { token: await issueToken(u, sid, "60s") };
  });
  app.get("/api/auth/me", async (req) => {
    const { sid: _sid, ...u } = reqUser(req);
    return u;
  });
  // signing out ends the session on the server: its token stops working everywhere, its sockets close
  app.post("/api/auth/logout", async (req, reply) => {
    const u = await authOf(req);
    if (u) {
      sessions.revoke(u.sid);
      events.add({ kind: "login", user: u.username, text: `${u.username} signed out` });
    }
    reply.header("set-cookie", clearCookie(secure(req)));
    return { ok: true };
  });
  // confirm the user at an idle console: password (or one click for a demo role in demo mode)
  app.post<{ Body: { password?: string } }>("/api/auth/reauth", async (req, reply) => {
    const u = reqUser(req);
    const s = sessions.get(u.sid)!;
    const key = `user:${u.username.toLowerCase()}`;
    const wait = lockLeft(key);
    if (wait > 0) return reply.code(429).send({ error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60_000)} min.` });
    const ok = (s.demo && CONFIG.demo) || Boolean(verifyLogin(u.username, String(req.body?.password ?? "").slice(0, 200)));
    if (!ok) {
      if (recordFailure(key, USER_LIMIT)) events.add({ kind: "login", user: u.username, text: `Sign-in locked for ${LOCK_MS / 60_000} min after ${USER_LIMIT} failed attempts` });
      events.add({ kind: "login", user: u.username, text: `Failed confirmation at an idle console (${req.ip})` });
      return reply.code(403).send({ error: "That password is not right" });
    }
    failures.delete(key);
    sessions.confirm(u.sid);
    events.add({ kind: "login", user: u.username, text: `${u.username} confirmed at an idle console` });
    return { ok: true };
  });
  // site policy: minutes without input before control needs the user confirmed (administrators; kept across restarts)
  app.get("/api/auth/policy", async () => ({ idleMin: Math.round(sessions.idleMs / 60_000) }));
  app.post<{ Body: { idleMin: number } }>("/api/auth/policy", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "admin")) return reply.code(403).send({ error: "Changing the idle policy requires an administrator" });
    const m = Number(req.body?.idleMin);
    if (!Number.isFinite(m) || m < 0 || m > 240) return reply.code(400).send({ error: "Idle minutes must be 0 (off) to 240" });
    sessions.idleMs = Math.round(m * 60_000);
    events.add({ kind: "command", user: u.username, text: m ? `Idle consoles must confirm the user after ${m} min without input` : "Idle confirmation turned off" });
    return { idleMin: m };
  });
  // signed-in consoles, for administrators, and ending one remotely (a lost tablet, a shift that forgot to sign out)
  app.get("/api/auth/sessions", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "admin")) return reply.code(403).send({ error: "Sessions are visible to administrators" });
    return sessions.list().map(({ expiresAt: _e, ...s }) => ({ ...s, current: s.sid === u.sid }));
  });
  app.delete<{ Params: { sid: string } }>("/api/auth/sessions/:sid", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "admin")) return reply.code(403).send({ error: "Ending sessions requires an administrator" });
    const s = sessions.revoke(String(req.params.sid));
    if (!s) return reply.code(404).send({ error: "That session has already ended" });
    events.add({ kind: "login", user: u.username, text: `${u.username} ended the session of ${s.username} (${s.ip ?? "unknown address"})` });
    return { ok: true };
  });
  app.get("/api/registry", async () => ({ hash: deps.hash, ...deps.devicesFile }));

  app.get<{ Querystring: { points: string; from?: string; to?: string; step?: string } }>("/api/history", async (req) => {
    const ids = String(req.query.points ?? "").split(",").filter(Boolean).slice(0, 24);
    const to = Number(req.query.to ?? sim.clock.now());
    const from = Number(req.query.from ?? to - 24 * 3600_000);
    const step = Number(req.query.step ?? Math.max(60_000, Math.round((to - from) / 300)));
    return await history.query(ids, from, to, step);
  });
  app.get<{ Querystring: { meters: string; from: string; to: string; bucket: "hour" | "day" | "month" } }>("/api/energy/consumption", async (req) => {
    const ids = String(req.query.meters ?? "").split(",").filter(Boolean).slice(0, 40);
    return await history.consumption(ids, Number(req.query.from), Number(req.query.to), req.query.bucket ?? "day");
  });
  app.get<{ Querystring: { from?: string; to?: string; system?: string; limit?: string } }>("/api/alarms/history", async (req) => {
    const from = Number(req.query.from ?? 0), to = Number(req.query.to ?? Infinity), lim = Number(req.query.limit ?? 2000);
    const out = alarms.history.filter((a) => a.activeAt >= from && a.activeAt <= to && (!req.query.system || a.system === req.query.system));
    return out.slice(-lim).reverse();
  });
  app.get<{ Querystring: { from?: string; to?: string; kind?: string; system?: string; limit?: string } }>("/api/events", async (req) =>
    events.query(Number(req.query.from ?? 0), Number(req.query.to ?? Infinity), Number(req.query.limit ?? 500), req.query.kind, req.query.system),
  );
  app.get("/api/hvac/ida", async () => sim.hvac.ida());
  app.get<{ Querystring: { from?: string; to?: string } }>("/api/lighting/switching", async (req) => {
    const from = Number(req.query.from ?? 0), to = Number(req.query.to ?? Infinity);
    return sim.lighting.switching.filter((s) => s.t >= from && s.t <= to).slice(-1500).reverse();
  });
  app.get("/api/pa/log", async () => sim.pa.log.slice(-200).reverse());
  app.get("/api/catalog", async () => ({ paMessages: PA_MESSAGES, schedules: DEFAULT_SCHEDULES, scenarios: SCENARIOS }));
  // shared calendar (HVAC / lighting / PA). The simulators read these entries live.
  app.get("/api/schedules", async () => DEFAULT_SCHEDULES);
  app.post<{ Params: { id: string }; Body: { enabled: boolean } }>("/api/schedules/:id", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "supervise")) return reply.code(403).send({ error: "Changing schedules requires a supervisor" });
    if (!activeOr403(req, reply)) return reply;
    const s = DEFAULT_SCHEDULES.find((x) => x.id === req.params.id);
    if (!s) return reply.code(404).send({ error: "Unknown schedule" });
    s.enabled = Boolean(req.body?.enabled);
    events.add({ kind: "command", system: s.system, user: u.username, text: `Schedule "${s.title}" ${s.enabled ? "enabled" : "disabled"}` });
    return s;
  });
  app.get("/api/energy/loads", async () => Object.fromEntries(sim.energy.loads));
  app.post<{ Params: { id: string } }>("/api/scenarios/:id", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "admin") && !(CONFIG.demo && can(u.role, "supervise"))) return reply.code(403).send({ error: "Scenario Director requires an administrator" });
    if (!activeOr403(req, reply)) return reply;
    return sim.runScenario(req.params.id, u.username);
  });
  app.post<{ Body: { speed: number } }>("/api/sim", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "admin") && !(CONFIG.demo && can(u.role, "supervise"))) return reply.code(403).send({ error: "Admin only" });
    if (!activeOr403(req, reply)) return reply;
    sim.clock.setSpeed(Number(req.body?.speed ?? 1));
    events.add({ kind: "scenario", user: u.username, text: `Simulation speed set to ×${sim.clock.speed}` });
    return simInfo();
  });
  // F7: raise (or return) the work order for an active alarm or maintenance item; answers with the alarm, marked
  app.post<{ Params: { id: string } }>("/api/alarms/:id/work-order", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot raise work orders" });
    const r = raiseForAlarm(alarms, workorders, String(req.params.id).slice(0, 300), u.username);
    if (!r) return reply.code(404).send({ error: "That alarm has cleared" });
    return r.alarm;
  });
  // F6: the shift log and handover
  const handoverDeps = { reg: db.reg, db, alarms, incidents, workorders, outages, events, shifts, roomName: (r: string) => sim.ctx.roomName(r) };
  const shiftOf = (which?: string) => (which === "previous" ? previousShift(shifts.current()) : shifts.current());
  app.get("/api/shifts", async () => {
    const current = shifts.current(), previous = previousShift(current);
    return { current, previous, log: shifts.log(current), previousLog: shifts.log(previous), pending: shifts.pending, handovers: shifts.handovers.slice(0, 10) };
  });
  app.get<{ Querystring: { shift?: string } }>("/api/shifts/report", async (req) => buildHandover(handoverDeps, shiftOf(req.query.shift), sim.clock.now()));
  app.post<{ Body: Record<string, unknown> }>("/api/shifts/log", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot write in the shift log" });
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (text.length < 2 || text.length > 500) return reply.code(400).send({ error: "Write 2–500 characters" });
    const tag = SHIFT_TAGS.includes(req.body?.tag as never) ? (req.body!.tag as (typeof SHIFT_TAGS)[number]) : "general";
    return shifts.add(text, tag, u.username);
  });
  app.post<{ Body: Record<string, unknown> }>("/api/shifts/handover", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot hand over a shift" });
    if (shifts.pending) return reply.code(409).send({ error: `The ${shifts.pending.shift.label.toLowerCase()} shift's handover is still waiting to be accepted` });
    const note = typeof req.body?.note === "string" ? req.body.note : undefined;
    return shifts.handOver(buildHandover(handoverDeps, shiftOf(typeof req.body?.shift === "string" ? req.body.shift : undefined), sim.clock.now()), u.username, note);
  });
  app.post<{ Body: Record<string, unknown> }>("/api/shifts/accept", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot accept a handover" });
    // a demo is often run by one person playing both shifts
    const r = shifts.accept(u.username, typeof req.body?.note === "string" ? req.body.note : undefined, CONFIG.demo);
    if (!r.ok) return reply.code(r.code).send({ error: r.error });
    return r.handover;
  });
  // S7/S11: the gateway's own state for signed-in users (role, field drivers, event-loop delay, uptime, clock vs NTP)
  let storeStats: { at: number; v: StoreStats | null } = { at: 0, v: null };
  app.get("/api/system", async () => {
    const store = history.store;
    if (store && Date.now() - storeStats.at > 60_000) storeStats = { at: Date.now(), v: await store.stats().catch(() => storeStats.v) };
    return { ...monitor.status(), time: Date.now(), simTime: sim.clock.now(), simSpeed: sim.clock.speed, demo: CONFIG.demo, history: store ? { ...storeStats.v, health: store.health() } : null };
  });
  // G4: 3D benchmark results from the site's consoles (any signed-in user may add the one their console measured)
  app.get("/api/bench", async () => bench.list);
  app.post<{ Body: unknown }>("/api/bench", async (req, reply) => {
    const r = BenchLog.parse(req.body, reqUser(req).username, Date.now());
    if (!r) return reply.code(400).send({ error: "Not a benchmark result" });
    bench.add(r);
    return r;
  });
  // F5: the on-call roster, the escalation policy, how messages are delivered, and the outbox
  app.get("/api/oncall", async () => ({
    roster: escalation.roster, policy: ESCALATION_MIN, onDuty: escalation.onDuty()?.id ?? null, shift: shifts.current(),
    delivery: { live: escalation.notifier.live, describe: escalation.notifier.describe }, outbox: escalation.outbox.slice(0, 200),
  }));
  app.post<{ Params: { id: string } }>("/api/oncall/outbox/:id/responded", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot record responses" });
    const m = escalation.responded(String(req.params.id).slice(0, 20), u.username);
    if (!m) return reply.code(404).send({ error: "No such message" });
    return m;
  });
  // F7: the work-order register: open orders and the latest closed ones (or a CSV of both, for a CMMS import)
  app.get<{ Querystring: { format?: string } }>("/api/workorders", async (req, reply) => {
    const open = workorders.list(), closed = workorders.closed.slice(0, 200);
    if (req.query.format === "csv") {
      const iso = (t?: number) => (t ? new Date(t).toISOString() : "");
      const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const head = ["id", "status", "priority", "title", "team", "device", "room", "source", "raised", "raised_by", "due", "assignee", "started", "done", "closed_by", "fault_cleared"];
      const rows = [...open, ...closed].map((w) => [w.id, WO_STATUS_LABEL[w.status], w.priority, w.title, w.team, db.reg.deviceById.get(w.device ?? "")?.tag ?? "", w.room ? sim.ctx.roomName(w.room) : "", w.source, iso(w.createdAt), w.createdBy, iso(w.due), w.assignee ?? "", iso(w.startedAt), iso(w.doneAt), w.closedBy ?? "", iso(w.clearedAt)].map(q).join(","));
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="work-orders.csv"').send([head.join(","), ...rows].join("\r\n"));
    }
    return { open, closed, teams: WO_TEAMS, cmms: Boolean(CONFIG.cmmsWebhook) };
  });
  // F7: a work order by hand, or from an HVAC insight
  app.post<{ Body: Record<string, unknown> }>("/api/workorders", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot raise work orders" });
    const b = req.body ?? {};
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (title.length < 3 || title.length > 160) return reply.code(400).send({ error: "Give the work order a title (3–160 characters)" });
    const priority = Number(b.priority);
    if (![1, 2, 3, 4].includes(priority)) return reply.code(400).send({ error: "Priority must be 1 to 4" });
    const source = b.source === "insight" ? "insight" : "manual";
    const device = typeof b.device === "string" && b.device ? db.reg.deviceById.get(b.device) : undefined;
    if (b.device && !device) return reply.code(400).send({ error: "Unknown device" });
    const room = typeof b.room === "string" && b.room ? b.room : device?.room;
    if (room && !sim.ctx.rooms.has(room)) return reply.code(400).send({ error: "Unknown room" });
    const system = (device?.system ?? (typeof b.system === "string" ? b.system : "site")) as SystemId;
    if (system !== "site" && !SYSTEM_BY_ID[system]) return reply.code(400).send({ error: "Unknown system" });
    const team = typeof b.team === "string" && b.team ? b.team : undefined;
    if (team && !(WO_TEAMS as readonly string[]).includes(team)) return reply.code(400).send({ error: "Unknown team" });
    const ref = typeof b.ref === "string" ? b.ref.slice(0, 200) : undefined;
    const note = typeof b.note === "string" ? b.note.slice(0, 500) : undefined;
    // one open order per insight: asking again returns it
    const existing = ref ? workorders.openFor(ref) : undefined;
    if (existing) return { wo: existing, existing: true };
    const wo = workorders.create({ title, priority: priority as Priority, system, team, device: device?.id, room, floor: device?.floor ?? (room ? sim.ctx.rooms.get(room)?.floor : undefined), source, ref, note }, u.username);
    return { wo, existing: false };
  });
  // F7: move an order on, assign it, or add a note (cancel and reopen need a supervisor)
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/workorders/:id", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "ack")) return reply.code(403).send({ error: "Your role cannot change work orders" });
    const b = req.body ?? {};
    const status = typeof b.status === "string" ? (b.status as WoStatus) : undefined;
    if (status && !(status in WO_STATUS_LABEL)) return reply.code(400).send({ error: "Unknown status" });
    const assignee = typeof b.assignee === "string" ? b.assignee : undefined;
    const note = typeof b.note === "string" ? b.note : undefined;
    if (!status && assignee === undefined && !note?.trim()) return reply.code(400).send({ error: "Nothing to change" });
    const r = workorders.update(String(req.params.id).slice(0, 40), { status, assignee, note }, u.username, can(u.role, "supervise"));
    if (!r.ok) return reply.code(r.code).send({ error: r.error });
    return r.wo satisfies WorkOrder;
  });
  // F8: WAPDA outages with transfer and retransfer times and diesel used (newest first)
  app.get("/api/energy/outages", async () => ({ current: outages.current, recent: outages.recent.slice(0, 100), targetTransferS: 10 }));
  // F4: alarm-system KPIs over a range (24h, 7d or 30d back from the plant clock)
  app.get<{ Querystring: { range?: string } }>("/api/kpi/alarms", async (req) => {
    const days = req.query.range === "30d" ? 30 : req.query.range === "7d" ? 7 : 1;
    const to = sim.clock.now();
    // judged by today's definition, so records from before an alarm became a maintenance item are left out too
    const isAlert = (a: { category?: string; point: string; id: string }) => {
      if (a.category) return true;
      const p = db.reg.pointById.get(a.point);
      return Boolean(p?.alarms?.find((d) => alarmIdOf(p.id, d) === a.id)?.category);
    };
    return alarmKpis(alarms.history, alarms.list(), to - days * 86400_000, to, to, isAlert);
  });
  app.get("/api/incidents", async () => ({ open: incidents.list(), closed: incidents.closed.slice(0, 100) }));
  // audit journal: status for any signed-in user; a full re-check (reads every file) for supervisors, at most every 10 s
  app.get("/api/audit", async () => journal.status());
  app.post("/api/audit/verify", async (req, reply) => {
    const u = reqUser(req);
    if (!can(u.role, "supervise")) return reply.code(403).send({ error: "Checking the audit journal requires a supervisor" });
    const last = journal.lastCheck;
    if (last && Date.now() - last.checkedAt < 10_000) return journal.status();
    const c = journal.check();
    events.add({ kind: "system", user: u.username, text: c.ok ? `Audit journal checked by ${u.username}: ${c.records.toLocaleString("en-GB")} records, chain intact` : `Audit journal check FAILED: ${c.breaks[0].reason} (${c.breaks[0].file}, line ${c.breaks[0].line})` });
    return journal.status();
  });
  app.get("/api/reports/allowed", async (req) => ({ allowed: canReport(reqUser(req).role) }));

  // ---------------- WebSocket ----------------
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Map<WebSocket, Authed>();
  const send = (ws: WebSocket, m: ServerMsg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
  const broadcast = (m: ServerMsg) => { const s = JSON.stringify(m); for (const ws of clients.keys()) if (ws.readyState === WebSocket.OPEN) ws.send(s); };
  // a session that ends (sign-out, an administrator, expiry on the next message) closes its sockets at once
  sessions.onRevoke((ended) => { for (const [ws, c] of clients) if (c.sid === ended.sid) ws.close(4401, "Session ended"); });

  app.server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "", "http://x");
    if (url.pathname !== "/ws") { socket.destroy(); return; }
    if (!originAllowed(req.headers.origin, req.headers.host, CONFIG.allowedOrigins)) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return; }
    // a browser is identified by its session cookie; any other client sends its token as the first message.
    // A token never travels in the URL (where proxies, logs and browser history would keep it).
    const fromCookie = await verifyToken(cookieToken(req.headers.cookie));
    const pre = fromCookie && sessions.get(fromCookie.sid) ? fromCookie : null;
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (pre) return start(ws, pre);
      const timer = setTimeout(() => ws.close(4401, "Not signed in"), 5000);
      ws.once("message", async (raw) => {
        clearTimeout(timer);
        const m = parseClientMsg(String(raw));
        const u = m?.t === "auth" ? await verifyToken(m.token) : null;
        if (!u || !sessions.get(u.sid)) return ws.close(4401, "Not signed in");
        start(ws, u);
      });
    });
  });

  function start(ws: WebSocket, auth: Authed) {
    const { sid, ...user } = auth;
    clients.set(ws, auth);
    send(ws, { t: "hello", v: 1, hash: deps.hash, user, serverTime: Date.now(), sim: simInfo(), role: ha.role, peer: ha.role === "standby" ? ha.peer : undefined });
    send(ws, { t: "snap", points: db.snapshot(), alarms: alarms.list(), events: events.recent(80), ce: sim.automation.runs, incidents: incidents.list(), sim: simInfo() });
    ws.on("message", async (raw) => {
      if (!sessions.get(sid)) return ws.close(4401, "Session ended");
      const m: ClientMsg | null = parseClientMsg(String(raw));
      if (!m) return send(ws, { t: "error", message: "Message ignored: not a valid request" });
      try {
        if (m.t === "ping" || m.t === "auth") return;
        if (m.t === "active") return sessions.touch(sid);
        // control from a console left idle needs the user confirmed first; acknowledging and notes never wait
        const control = m.t === "cmd" || m.t === "shelve" || m.t === "unshelve";
        if (control && sessions.idle(sid)) {
          if (m.t === "cmd") return send(ws, { t: "cmd", r: { id: m.c.id, status: "rejected", reason: IDLE_REFUSAL, reauth: true } });
          return send(ws, { t: "error", message: IDLE_REFUSAL, reauth: true });
        }
        sessions.touch(sid);
        if (ha.role === "standby" && (m.t === "cmd" || m.t === "ack" || m.t === "shelve" || m.t === "unshelve" || m.t === "incNote")) {
          if (m.t === "cmd") return send(ws, { t: "cmd", r: { id: m.c.id, status: "rejected", reason: STANDBY_REFUSAL() } });
          return send(ws, { t: "error", message: STANDBY_REFUSAL() });
        }
        if (m.t === "ack") {
          if (!can(user.role, "ack")) return send(ws, { t: "error", message: "Your role cannot acknowledge alarms" });
          alarms.ack(m.ids, user.username);
        } else if (m.t === "shelve") {
          if (!can(user.role, "supervise")) return send(ws, { t: "error", message: "Shelving requires a supervisor" });
          alarms.shelve(m.id, m.minutes, user.username);
        } else if (m.t === "unshelve") {
          if (!can(user.role, "supervise")) return send(ws, { t: "error", message: "Unshelving requires a supervisor" });
          if (!alarms.unshelve(m.id, user.username)) send(ws, { t: "error", message: "That alarm is no longer shelved" });
        } else if (m.t === "incNote") {
          if (!can(user.role, "ack")) return send(ws, { t: "error", message: "Your role cannot add incident notes" });
          const inc = incidents.addNote(m.id, user.username, m.text);
          if (!inc) send(ws, { t: "error", message: "That incident is closed" });
          // notes are part of the audit trail: journalled at once, not only when the incident closes
          else events.add({ kind: "note", system: inc.system, user: user.username, text: `${inc.id} · ${m.text.slice(0, 500)}` });
        } else if (m.t === "cmd") {
          const c: CommandRequest = m.c;
          send(ws, { t: "cmd", r: { id: c.id, status: "pending" } });
          const r = await commands.handle(c, user);
          send(ws, { t: "cmd", r });
        }
      } catch (e) {
        console.error("[bms-gateway] request failed:", e);
        send(ws, { t: "error", message: "Request failed on the gateway; it was not carried out" });
      }
    });
    ws.on("close", () => clients.delete(ws));
  }

  alarms.onChange((a, id) => broadcast(a ? { t: "alarm", a } : { t: "alarmDel", id }));
  incidents.onChange((i, removed) => broadcast(removed ? { t: "incDel", id: i.id } : { t: "inc", i }));
  setInterval(() => incidents.tick(), 1000); // no-op on a standby (incidents are mirrored there)
  events.onEvent((e) => broadcast({ t: "evt", e }));
  sim.automation.onRun = (run) => broadcast({ t: "ce", run });
  let lastSim = 0;
  setInterval(() => {
    const p = db.drain();
    const now = Date.now();
    const includeSim = now - lastSim > 1000;
    if (includeSim) lastSim = now;
    if (p.length || includeSim) broadcast({ t: "d", p, sim: includeSim ? simInfo() : undefined });
  }, CONFIG.deltaMs);

  // a gateway restarting itself (S7 take-over) may find its port still held for a moment: try again for 10 s
  for (let attempt = 0; ; attempt++) {
    try {
      await app.listen({ port: CONFIG.port, host: CONFIG.host });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || attempt >= 20) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return app;
}
