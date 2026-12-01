import { type ChildProcess, fork } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Quality, Registry, Scalar } from "@bms/shared";
import type { EventLog } from "../core/events";
import type { SystemMonitor } from "../core/monitor";
import type { TagDB } from "../core/tagdb";
import type { DriverResult } from "./driver";
import type { FieldAction, FieldConfig } from "./field-config";
import type { PointMeta } from "./field-engine";

/**
 * The field drivers' watchdog (S7). It runs the drivers in their own process, hands them the field points (the
 * simulator no longer writes those), applies the values they report, and restarts the process when it exits or stops
 * sending its heartbeat for 5 s, waiting 1, 2, 5, 10 then 30 s between attempts. While the process is down its
 * points read "bad", the gateway's "Field drivers" point says so, and the alarm SY-201 is raised.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const BACKOFF_S = [1, 2, 5, 10, 30];
const HEARTBEAT_MS = 5000;

/** how a panel command reaches the field: the connection and what to send there, or why it cannot */
export type ActionRoute = { conn: string; spec: FieldAction; object?: string; label: string } | { refuse: string };

export interface SupervisorOpts {
  /** the worker's entry file and the node flags to run it (tests swap in a stub) */
  entry?: string;
  execArgv?: string[];
}

export class FieldSupervisor {
  private child: ChildProcess | null = null;
  private lastHb = 0;
  private restarts = 0;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private rid = 0;
  private waiting = new Map<number, (r: DriverResult) => void>();
  private stopped = false;
  readonly points: string[];
  connections = new Map<string, { state: "up" | "down"; detail?: string; since: number }>();

  constructor(private config: FieldConfig, private reg: Registry, private db: TagDB, private events: EventLog, private monitor: SystemMonitor, private opts: SupervisorOpts = {}) {
    this.points = Object.keys(config.points).filter((id) => reg.pointById.has(id));
  }

  private meta(): [string, PointMeta][] {
    return this.points.map((id) => {
      const p = this.reg.pointById.get(id)!;
      return [id, { id, type: p.enum ? "enum" : p.type === "bool" ? "bool" : p.type === "number" ? "number" : "string", enum: p.enum }];
    });
  }

  start() {
    this.stopped = false;
    this.db.claim(this.points);
    for (const id of this.points) this.db.setQuality(id, "init");
    this.monitor.setField("starting", `Field drivers starting: ${this.points.length} points on ${Object.keys(this.config.connections).length} connections`);
    this.spawn();
    this.watch = setInterval(() => {
      if (this.child && this.lastHb && Date.now() - this.lastHb > HEARTBEAT_MS) {
        this.events.add({ kind: "system", text: `Field driver process stopped answering for ${Math.round((Date.now() - this.lastHb) / 1000)} s: restarting it` });
        this.child.kill("SIGKILL");
      }
    }, 1000);
  }

  private spawn() {
    if (this.stopped) return;
    const entry = this.opts.entry ?? path.join(here, "field-worker.ts");
    const child = fork(entry, [], { execArgv: this.opts.execArgv ?? ["--import", "tsx"], stdio: ["ignore", "inherit", "inherit", "ipc"] });
    this.child = child;
    this.lastHb = Date.now();
    child.on("message", (m: Record<string, unknown>) => this.onMessage(m));
    child.on("exit", (code, signal) => this.onExit(child, code, signal));
    child.on("error", (e) => this.events.add({ kind: "system", text: `Field driver process error: ${e.message}` }));
    child.send({ t: "config", config: this.config, points: this.meta() });
  }

  private onMessage(m: Record<string, unknown>) {
    if (m.t === "hb") this.lastHb = Date.now();
    else if (m.t === "ready") {
      this.lastHb = Date.now();
      this.monitor.setField("running", this.restarts ? `Field drivers running again (restart ${this.restarts})` : "Field drivers running");
      // a restart counts as recovered once the process has stayed up a minute
      if (this.stableTimer) clearTimeout(this.stableTimer);
      this.stableTimer = setTimeout(() => (this.restarts = 0), 60_000);
    } else if (m.t === "values") {
      for (const [id, v, q, ts] of m.rows as [string, Scalar, Quality, number | undefined][]) {
        // "manual": a value set by hand at the device (BACnet out-of-service or overridden): shown, and marked so
        if (q === "good" || q === "manual") this.db.setField(id, v, q, ts);
        else this.db.setQuality(id, q);
      }
    } else if (m.t === "status") {
      const conn = String(m.conn), state = m.state as "up" | "down";
      this.connections.set(conn, { state, detail: m.detail ? String(m.detail) : undefined, since: Date.now() });
      this.events.add({ kind: "system", text: state === "up" ? `Field connection "${conn}" online` : `Field connection "${conn}" lost: ${String(m.detail ?? "no answer")}` });
    } else if (m.t === "writeResult") {
      const done = this.waiting.get(Number(m.rid));
      if (done) {
        this.waiting.delete(Number(m.rid));
        done({ ok: Boolean(m.ok), reason: m.reason ? String(m.reason) : undefined });
      }
    }
  }

  private onExit(child: ChildProcess, code: number | null, signal: string | null) {
    if (this.child !== child) return;
    this.child = null;
    for (const done of this.waiting.values()) done({ ok: false, reason: "Field driver process restarted" });
    this.waiting.clear();
    for (const id of this.points) this.db.setQuality(id, "bad");
    if (this.stopped) return;
    const wait = BACKOFF_S[Math.min(this.restarts, BACKOFF_S.length - 1)];
    this.restarts++;
    // after repeated failures the BMS is blind to the field: say so loudly (SY-201) while it keeps trying
    this.monitor.setField(this.restarts >= 3 ? "down" : "restarting", `Field driver process exited (${signal ?? `code ${code}`}): restarting in ${wait} s`);
    this.retry = setTimeout(() => this.spawn(), wait * 1000);
  }

  /** a command to a field point, answered when the device confirms it (or why not) */
  write(id: string, value: Scalar): Promise<DriverResult> {
    if (!this.child) return Promise.resolve({ ok: false, reason: "Field drivers are restarting" });
    const rid = ++this.rid;
    return new Promise<DriverResult>((resolve) => {
      this.waiting.set(rid, resolve);
      this.child!.send({ t: "write", rid, id, value });
      setTimeout(() => {
        if (this.waiting.delete(rid)) resolve({ ok: false, reason: "No confirmation from the field driver" });
      }, 4500);
    });
  }

  /**
   * Whether a panel command goes to the field. Commands mapped in field.json "actions" for the device go to its
   * connection; a command for a device whose points come from a field connection (a detector on the BACnet panel) uses
   * that connection's actions, or is refused when it has none for it: the simulator must not pretend to act on a real
   * device. Anything else (null) stays with the simulator.
   */
  routeAction(deviceId: string | undefined, action: string, targetId: string | undefined): ActionRoute | null {
    const actions = this.config.actions ?? {};
    const tag = (id?: string) => (id ? this.reg.deviceById.get(id)?.tag ?? id : "");
    const mapped = (id?: string) => (id ? Object.entries(this.config.points).filter(([pid]) => pid.startsWith(`${id}.`)) : []);
    const direct = deviceId ? actions[deviceId] : undefined;
    const target = mapped(targetId);
    const tconn = target[0]?.[1].conn;
    const entry = direct?.map[action] ? direct : tconn ? Object.values(actions).find((a) => a.conn === tconn && a.map[action]) : undefined;
    if (entry) {
      const spec = entry.map[action];
      const own = target.find(([pid]) => pid === `${targetId}.state`)?.[1] ?? target[0]?.[1];
      const object = own && "object" in own ? own.object : undefined;
      if ("write" in spec && spec.write.object === "$device" && !object) return { refuse: `${tag(targetId)} is not on the field connection "${entry.conn}"` };
      return { conn: entry.conn, spec, object, label: `${action} on ${tag(targetId ?? deviceId)}` };
    }
    if (tconn) return { refuse: `${tag(targetId)} is on the field connection "${tconn}": "${action}" is not mapped there, so do it at the device (or map it in data/field.json "actions")` };
    if (direct) return { refuse: `"${action}" is not mapped for ${tag(deviceId)} on "${direct.conn}" (data/field.json "actions")` };
    return null;
  }

  /** carry out a routed panel command; answered when the device has done it (or why not) */
  action(route: Exclude<ActionRoute, { refuse: string }>, user: string): Promise<DriverResult> {
    if (!this.child) return Promise.resolve({ ok: false, reason: "Field drivers are restarting" });
    const rid = ++this.rid;
    return new Promise<DriverResult>((resolve) => {
      this.waiting.set(rid, (r) => {
        this.events.add({ kind: "command", user, text: r.ok ? `Field: ${route.label} done by "${route.conn}"` : `Field: ${route.label} failed on "${route.conn}": ${r.reason}` });
        resolve(r);
      });
      this.child!.send({ t: "action", rid, conn: route.conn, spec: route.spec, object: route.object, user });
      setTimeout(() => {
        if (this.waiting.delete(rid)) resolve({ ok: false, reason: "No confirmation from the field driver" });
      }, 4500);
    });
  }

  stop() {
    this.stopped = true;
    if (this.watch) clearInterval(this.watch);
    if (this.retry) clearTimeout(this.retry);
    if (this.stableTimer) clearTimeout(this.stableTimer);
    if (this.child) {
      this.child.send({ t: "stop" });
      const c = this.child;
      setTimeout(() => c.kill("SIGKILL"), 1000).unref();
    }
    this.child = null;
  }
}
