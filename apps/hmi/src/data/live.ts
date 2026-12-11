import { create } from "zustand";
import type { Alarm, BmsEvent, CERun, CommandResult, DevicesFile, Incident, Registry, ServerMsg, SimInfo } from "@bms/shared";
import { buildRegistry } from "@bms/shared";
import { api, wsNeedsTicket, wsUrl } from "./gateway";
import { useSession } from "./session";
import { tags } from "./tags";

export type Conn = "idle" | "connecting" | "online" | "offline";

interface LiveState {
  conn: Conn;
  registry: Registry | null;
  /** operator alarms (ISA-18.2): what counts, sounds, blinks and opens incidents */
  alarms: Record<string, Alarm>;
  /** maintenance and disablement items: the maintenance queue and the overrides register, never annunciated */
  alerts: Record<string, Alarm>;
  incidents: Record<string, Incident>;
  events: BmsEvent[];
  ce: CERun[];
  sim: SimInfo | null;
  /** S7: the gateway this console is connected to: in control, or a read-only standby (and where control is) */
  gatewayRole: "primary" | "standby" | "active";
  gatewayPeer: string;
  lastMsg: number;
  simAt: number;
  hornSilencedAt: number;
}

export const useLive = create<LiveState>(() => ({
  conn: "idle",
  registry: null,
  alarms: {},
  alerts: {},
  incidents: {},
  events: [],
  ce: [],
  sim: null,
  gatewayRole: "primary",
  gatewayPeer: "",
  lastMsg: 0,
  simAt: 0,
  hornSilencedAt: 0,
}));

let ws: WebSocket | null = null;
let reauthHandler: (() => Promise<boolean>) | null = null;
/** how to confirm the user when the gateway refuses control from an idle console (the shell's dialog) */
export const setLiveReauth = (f: () => Promise<boolean>) => void (reauthHandler = f);
let retry = 0;
/** bumped by every connect/disconnect: a socket or a load from an older generation can never touch the current one */
let gen = 0;
/** silence a socket we are done with, so its late onclose cannot null the current socket or schedule a reconnect */
function detach(s: WebSocket) {
  s.onopen = null;
  s.onmessage = null;
  s.onclose = null;
  s.onerror = null;
  try { s.close(); } catch {}
}
let stopped = false;
let staleTimer: ReturnType<typeof setInterval> | null = null;
const pending = new Map<string, (r: CommandResult) => void>();
const cmdListeners = new Set<(r: CommandResult) => void>();

async function loadRegistry(): Promise<Registry> {
  const f = await api<DevicesFile & { hash: string }>("/api/registry");
  const reg = buildRegistry(f.devices);
  tags.init(reg);
  useLive.setState({ registry: reg });
  return reg;
}

export async function connect() {
  stopped = false;
  const my = ++gen;
  if (!useSession.getState().user) return;
  useLive.setState({ conn: "connecting" });
  try {
    if (!useLive.getState().registry) await loadRegistry();
  } catch (e) {
    if (my !== gen) return;
    const err = e as { status?: number };
    if (err.status === 401) { useSession.getState().expire(); return; }
    scheduleReconnect();
    return;
  }
  if (my !== gen || stopped) return; // superseded while the registry loaded
  // hosted demo: the socket goes to another host than the pages, so it signs in with a one-minute ticket
  let ticket: string | null = null;
  if (wsNeedsTicket) {
    try {
      ticket = (await api<{ token: string }>("/api/auth/ws-ticket", { method: "POST" })).token;
    } catch (e) {
      if (my !== gen) return;
      if ((e as { status?: number }).status === 401) { useSession.getState().expire(); return; }
      scheduleReconnect();
      return;
    }
    if (my !== gen || stopped) return;
  }
  if (ws) detach(ws);
  const sock = new WebSocket(wsUrl());
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    if (ticket) sock.send(JSON.stringify({ t: "auth", token: ticket }));
  };
  sock.onmessage = (ev) => { if (ws === sock) handle(JSON.parse(String(ev.data)) as ServerMsg); };
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    ws = null;
    tags.setStale(true);
    useLive.setState({ conn: "offline" });
    if (ev.code === 1008 || ev.code === 4401) { useSession.getState().expire(); return; }
    if (!stopped) scheduleReconnect();
  };
  sock.onerror = () => {};
  if (!staleTimer)
    staleTimer = setInterval(() => {
      const { lastMsg, conn } = useLive.getState();
      if (conn === "online" && Date.now() - lastMsg > 4000) { tags.setStale(true); useLive.setState({ conn: "offline" }); }
    }, 1000);
}
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleReconnect() {
  retry = Math.min(retry + 1, 6);
  // capped at 5 s, with jitter so many consoles do not reconnect in lockstep after a gateway restart
  const delay = Math.min(5000, 500 * 2 ** retry) * (0.8 + Math.random() * 0.4);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => { reconnectTimer = null; if (!stopped) void connect(); }, delay);
}
/** Operator-initiated reconnect ("Reconnect now"): drops a silent or dead link and dials at once. */
export function reconnectNow() {
  if (stopped) return;
  if (ws && ws.readyState === WebSocket.OPEN && useLive.getState().conn === "online") return;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (ws) { detach(ws); ws = null; }
  retry = 0;
  void connect();
}
export function disconnect() {
  stopped = true;
  gen++;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (ws) { detach(ws); ws = null; }
  useLive.setState({ conn: "idle" });
}

function handle(m: ServerMsg) {
  const now = Date.now();
  switch (m.t) {
    case "hello": {
      const reg = useLive.getState().registry;
      if (reg && reg.hash !== m.hash) { void loadRegistry(); }
      useLive.setState({ sim: m.sim, simAt: now, lastMsg: now, gatewayRole: m.role ?? "primary", gatewayPeer: m.peer ?? "" });
      break;
    }
    case "snap": {
      tags.apply(m.points);
      tags.setStale(false);
      const alarms: Record<string, Alarm> = {};
      const alerts: Record<string, Alarm> = {};
      for (const a of m.alarms) (a.category ? alerts : alarms)[a.id] = a;
      useLive.setState({ conn: "online", alarms, alerts, events: m.events.slice().reverse(), ce: m.ce, incidents: Object.fromEntries((m.incidents ?? []).map((i) => [i.id, i])), sim: m.sim, simAt: now, lastMsg: now });
      break;
    }
    case "d":
      if (m.p.length) tags.apply(m.p);
      if (tags.stale) tags.setStale(false);
      useLive.setState(m.sim ? { sim: m.sim, simAt: now, lastMsg: now, conn: "online" } : { lastMsg: now, conn: "online" });
      break;
    case "alarm":
      useLive.setState((s) => (m.a.category ? { alerts: { ...s.alerts, [m.a.id]: m.a } } : { alarms: { ...s.alarms, [m.a.id]: m.a } }));
      break;
    case "inc":
      useLive.setState((s) => ({ incidents: { ...s.incidents, [m.i.id]: m.i } }));
      break;
    case "incDel":
      useLive.setState((s) => {
        const incidents = { ...s.incidents };
        delete incidents[m.id];
        return { incidents };
      });
      break;
    case "alarmDel":
      useLive.setState((s) => {
        if (s.alerts[m.id]) {
          const alerts = { ...s.alerts };
          delete alerts[m.id];
          return { alerts };
        }
        const a = { ...s.alarms };
        delete a[m.id];
        return { alarms: a };
      });
      break;
    case "evt":
      // ids are unique per gateway run; a repeat delivery is ignored rather than listed twice
      useLive.setState((s) => (s.events.some((e) => e.id === m.e.id) ? s : { events: [m.e, ...s.events].slice(0, 300) }));
      break;
    case "ce":
      useLive.setState((s) => {
        const i = s.ce.findIndex((r) => r.id === m.run.id);
        const ce = s.ce.slice();
        if (i >= 0) ce[i] = m.run; else ce.unshift(m.run);
        return { ce: ce.slice(0, 30) };
      });
      break;
    case "cmd": {
      cmdListeners.forEach((l) => l(m.r));
      if (m.r.status !== "pending") {
        const p = pending.get(m.r.id);
        if (p) { pending.delete(m.r.id); p(m.r); }
      }
      break;
    }
    case "error":
      if (m.reauth && reauthHandler && lastControl) {
        const again = lastControl;
        void reauthHandler().then((ok) => { if (ok) send(again); });
        break;
      }
      cmdListeners.forEach((l) => l({ id: "error", status: "rejected", reason: m.message }));
      break;
  }
}

export function send(msg: object) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  const t = (msg as { t?: string }).t;
  if (t === "shelve" || t === "unshelve") lastControl = msg;
}
/** the last shelve/unshelve sent, repeated once the user is confirmed if the gateway refused it as idle */
let lastControl: object | null = null;

/** The user is at this console: report it to the gateway at most once a minute (only real input counts, never a
 *  reconnect), so control keeps working without re-authentication while someone is here. */
let lastActive = 0;
function reportActive() {
  const now = Date.now();
  if (now - lastActive < 60_000) return;
  lastActive = now;
  send({ t: "active" });
}
if (typeof window !== "undefined") {
  for (const ev of ["pointerdown", "keydown", "wheel"] as const) window.addEventListener(ev, reportActive, { passive: true, capture: true });
}
export function request(c: Omit<import("@bms/shared").CommandRequest, "id">): Promise<CommandResult> {
  const id = Math.random().toString(36).slice(2, 10);
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return resolve({ id, status: "failed", reason: "No connection to the gateway" });
    pending.set(id, resolve);
    send({ t: "cmd", c: { ...c, id } });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve({ id, status: "timeout", reason: "No response" }); } }, 8000);
  });
}
export function onCommand(l: (r: CommandResult) => void) {
  cmdListeners.add(l);
  return () => cmdListeners.delete(l);
}
/** current simulated time (gateway clock), interpolated between messages */
export function simNow(): number {
  const { sim, simAt } = useLive.getState();
  if (!sim) return Date.now();
  return sim.time + (Date.now() - (simAt || Date.now())) * (sim.speed ?? 1);
}
export const ackAlarms = (ids: string[]) => send({ t: "ack", ids });
export const shelveAlarm = (id: string, minutes: number) => send({ t: "shelve", id, minutes });
export const unshelveAlarm = (id: string) => send({ t: "unshelve", id });
