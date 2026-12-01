import { monitorEventLoopDelay } from "node:perf_hooks";
import type { EventLog } from "./events";
import type { StoreHealth } from "./store";
import { type NtpReading, sntp } from "./ntp";
import type { TagDB } from "./tagdb";

/**
 * The gateway watching itself (S7, S11). It writes its own health into the points of the "BMS gateway" device, so it
 * is trended, alarmed and shown like any plant item: the event-loop delay (a busy or stuck gateway), uptime, the
 * clock's offset from the site time server, the field-driver process state and the instance's role.
 */
export type FieldState = "running" | "starting" | "restarting" | "down" | "simulator";
export type Role = "primary" | "standby" | "active";
export const GATEWAY_DEVICE = "RF.BMS.ST.GW01";

export interface MonitorStatus {
  role: Role;
  field: FieldState;
  lagMs: number;
  uptimeS: number;
  ntp: { server: string; ok: boolean; at?: number; offsetMs?: number; delayMs?: number; error?: string } | null;
  connections: { name: string; state: "up" | "down"; detail?: string; since: number }[];
}

export class SystemMonitor {
  private hist = monitorEventLoopDelay({ resolution: 20 });
  private started = Date.now();
  private timers: ReturnType<typeof setInterval>[] = [];
  private lagMs = 0;
  field: FieldState = "simulator";
  role: Role = "primary";
  ntp: MonitorStatus["ntp"] = null;
  /** the history store's health (S9); null when history is kept in memory only */
  historian: () => StoreHealth | null = () => null;
  /** the field connections and their state (set by the field supervisor's owner) */
  connections: () => { name: string; state: "up" | "down"; detail?: string; since: number }[] = () => [];

  constructor(private db: TagDB, private events: EventLog, private ntpServer: string, private query: (host: string) => Promise<NtpReading> = (h) => sntp(h)) {}

  private set(key: string, v: string | number | null) {
    const id = `${GATEWAY_DEVICE}.${key}`;
    if (this.db.has(id)) this.db.set(id, v);
  }

  start(sampleMs = 10_000, ntpMs = 600_000) {
    this.hist.enable();
    this.set("field", this.field);
    this.set("role", this.role);
    this.sample();
    void this.checkClock();
    this.timers.push(setInterval(() => this.sample(), sampleMs));
    this.timers.push(setInterval(() => void this.checkClock(), ntpMs));
  }
  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.hist.disable();
  }

  /** the event loop's 99th-percentile delay over the last window, and uptime */
  sample() {
    const p99 = this.hist.percentile(99) / 1e6;
    this.hist.reset();
    this.lagMs = Number.isFinite(p99) ? Math.round(p99) : 0;
    this.set("lag", this.lagMs);
    this.set("uptime", +((Date.now() - this.started) / 3600_000).toFixed(2));
    const h = this.historian();
    this.set("historian", !h ? "off" : h.state === "ok" ? "ok" : "buffering");
  }

  /** compare the clock with the site time server (BMS_NTP_SERVER); without one, say so */
  async checkClock() {
    if (!this.ntpServer) {
      this.ntp = null;
      this.set("ntp", "not set");
      return;
    }
    const was = this.ntp?.ok;
    try {
      const r = await this.query(this.ntpServer);
      this.ntp = { server: this.ntpServer, ok: true, at: Date.now(), offsetMs: Math.round(r.offsetMs), delayMs: Math.round(r.delayMs) };
      this.set("ntp", "ok");
      this.set("clockSkew", Math.abs(Math.round(r.offsetMs)));
      if (was !== true) this.events.add({ kind: "system", text: `Clock checked against ${this.ntpServer}: ${r.offsetMs >= 0 ? "+" : ""}${Math.round(r.offsetMs)} ms (round trip ${Math.round(r.delayMs)} ms)` });
    } catch (e) {
      this.ntp = { server: this.ntpServer, ok: false, at: Date.now(), error: (e as Error).message };
      this.set("ntp", "unreachable");
      if (was !== false) this.events.add({ kind: "system", text: `Time server ${this.ntpServer} not answering: ${(e as Error).message}` });
    }
  }

  setField(s: FieldState, why?: string) {
    if (s === this.field) return;
    this.field = s;
    this.set("field", s);
    if (why) this.events.add({ kind: "system", text: why });
  }
  setRole(r: Role, why?: string) {
    if (r === this.role) return;
    this.role = r;
    this.set("role", r);
    if (why) this.events.add({ kind: "system", text: why });
  }

  status(): MonitorStatus {
    return { role: this.role, field: this.field, lagMs: this.lagMs, uptimeS: Math.round((Date.now() - this.started) / 1000), ntp: this.ntp, connections: this.connections() };
  }
}
