import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Alarm, BmsEvent, Incident, Quality, Scalar, WirePoint } from "@bms/shared";
import { QUALITY_CODES } from "@bms/shared";
import type { AlarmEngine } from "./alarms";
import type { EventLog } from "./events";
import type { IncidentManager } from "./incidents";
import { GATEWAY_DEVICE } from "./monitor";
import type { Session, SessionStore } from "./sessions";
import type { TagDB } from "./tagdb";

/**
 * Hot standby (S7). Two gateways name each other (BMS_PEER_URL) and share a replication key (BMS_REPLICA_KEY), the
 * session secret (BMS_JWT_SECRET) and the same device registry. The one in control serves the plant; the standby pulls
 * its restart state, point values and recent events every 2 s and serves consoles read-only. When the one in control
 * stops answering for 10 s, the standby takes over: it keeps the last state it pulled as its own restart state and
 * restarts itself in control, through the same restore path as any gateway restart (alarms, acknowledgements,
 * incidents, work orders, shifts, sessions). A larger epoch marks the newer instance in control: one that comes back
 * and finds its peer in control with a newer epoch steps down to standby, so the two never both control the plant.
 */
export type HaRole = "primary" | "standby" | "active";
export interface RoleFile {
  role: HaRole;
  epoch: number;
  since: number;
  reason?: string;
}
export interface PeerHealth {
  ok: boolean;
  role?: HaRole;
  epoch?: number;
  hash?: string;
}
/** what the instance in control hands its standby */
export interface ReplicaPayload {
  hash: string;
  role: HaRole;
  epoch: number;
  savedAt: number;
  state: Record<string, unknown> & { alarms: Alarm[]; incidents: { open?: Incident[] } | null; sessions?: Session[] };
  events: BmsEvent[];
  values: WirePoint[];
}

const roleFile = (dir: string) => path.join(dir, "role.json");
export function readRole(dir: string): RoleFile | null {
  try {
    const r = JSON.parse(fs.readFileSync(roleFile(dir), "utf8")) as RoleFile;
    return r && (r.role === "primary" || r.role === "standby" || r.role === "active") && typeof r.epoch === "number" ? r : null;
  } catch {
    return null;
  }
}
export function writeRole(dir: string, r: RoleFile) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${roleFile(dir)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 1));
  fs.renameSync(tmp, roleFile(dir));
}

export async function peerHealth(url: string, timeoutMs = 2000): Promise<PeerHealth> {
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false };
    const b = (await res.json()) as { role?: HaRole; epoch?: number; hash?: string };
    return { ok: true, role: b.role, epoch: b.epoch ?? 0, hash: b.hash };
  } catch {
    return { ok: false };
  }
}

/** constant-time check of the replication key */
export function keyOk(given: unknown, key: string) {
  if (!key || typeof given !== "string") return false;
  const a = Buffer.from(given), b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Start this process again, in its new role. Under a supervisor (npm start, a service) exiting is enough; on its own
 * it starts a detached copy of itself first (the copy waits for the port to be free).
 */
export function restartSelf(code = 75) {
  if (process.env.BMS_SUPERVISED === "1") {
    setTimeout(() => process.exit(code), 100);
    return;
  }
  const child = spawn(process.execPath, [...process.execArgv.filter((a) => a !== "--watch"), ...process.argv.slice(1)], { detached: true, stdio: "inherit", env: process.env });
  child.unref();
  setTimeout(() => process.exit(0), 200);
}

export interface FollowerDeps {
  peer: string;
  key: string;
  hash: string;
  dataDir: string;
  db: TagDB;
  alarms: AlarmEngine;
  incidents: IncidentManager;
  events: EventLog;
  sessions: SessionStore;
  /** keep the instance in control's restart state as ours (written to data/state.json) */
  keepState: (state: ReplicaPayload["state"]) => void;
  /** take over: called once, with the reason */
  promote: (reason: string, epoch: number) => void;
  intervalMs?: number;
  takeoverAfterMs?: number;
}

export class ReplicaFollower {
  lastOk = 0;
  lastError = "";
  peerEpoch = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastEventId = -1;
  private lastRecent: unknown = undefined;
  private promoted = false;
  private busy = false;
  private started = Date.now();

  constructor(private d: FollowerDeps) {}

  start() {
    this.started = Date.now();
    void this.pull();
    this.timer = setInterval(() => void this.pull(), this.d.intervalMs ?? 2000);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }
  /** how long since the last good copy, ms */
  lag() {
    return this.lastOk ? Date.now() - this.lastOk : Infinity;
  }

  async pull() {
    if (this.busy || this.promoted) return;
    this.busy = true;
    try {
      const res = await fetch(`${this.d.peer.replace(/\/$/, "")}/api/replica/state`, { headers: { "x-bms-replica": this.d.key }, signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error(`peer answered HTTP ${res.status}`);
      const p = (await res.json()) as ReplicaPayload;
      if (p.hash !== this.d.hash) throw new Error("the peer runs a different device registry: not mirrored");
      this.apply(p);
      this.lastOk = Date.now();
      this.lastError = "";
    } catch (e) {
      this.lastError = (e as Error).message;
      await this.checkTakeover();
    } finally {
      this.busy = false;
    }
  }

  private apply(p: ReplicaPayload) {
    this.peerEpoch = p.epoch;
    const qn = (q: number) => (QUALITY_CODES[q] ?? "good") as Quality;
    for (const [idx, v, q, ts] of p.values) {
      const pt = this.d.db.reg.points[idx];
      if (!pt || pt.device === GATEWAY_DEVICE) continue; // the standby reports its own health
      if (this.d.db.get(idx) !== v || this.d.db.quality[idx] !== q) this.d.db.set(idx, v as Scalar, qn(q), ts);
    }
    this.d.alarms.mirror(p.state.alarms ?? []);
    this.d.incidents.mirror(p.state.incidents?.open ?? []);
    for (const e of p.events) {
      if (e.id <= this.lastEventId) continue;
      this.lastEventId = e.id;
      const { id: _id, ...rest } = e;
      this.d.events.seed(rest);
    }
    this.d.sessions.restore(p.state.sessions);
    // the recent closed records come every 10 s: keep the last copy with every state written
    if (p.state.recent) this.lastRecent = p.state.recent;
    this.d.keepState({ ...p.state, recent: this.lastRecent });
  }

  /** the instance in control has gone quiet for 10 s and its health check fails too: take over */
  private async checkTakeover() {
    const quietSince = this.lastOk || this.started;
    if (Date.now() - quietSince < (this.d.takeoverAfterMs ?? 10_000)) return;
    const h = await peerHealth(this.d.peer);
    if (h.ok && (h.role === "primary" || h.role === "active")) return; // it answers its health check: only replication is broken
    this.promoted = true;
    this.d.promote(`the gateway in control (${this.d.peer}) has not answered since ${new Date(quietSince).toISOString()}${this.lastError ? ` (${this.lastError})` : ""}`, Math.max(this.peerEpoch, h.epoch ?? 0) + 1);
  }

  /** an administrator asks this standby to take control now */
  promoteNow(user: string) {
    if (this.promoted) return false;
    this.promoted = true;
    this.d.promote(`promoted by ${user}`, this.peerEpoch + 1);
    return true;
  }
}
