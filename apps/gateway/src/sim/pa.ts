import type { DeviceDef, PointDef, Scalar } from "@bms/shared";
import { DEFAULT_SCHEDULES, PA_MESSAGES, PA_ZONES } from "@bms/shared";
import { clamp } from "../core/rng";
import { latency, type SimCtx, type SimModule, type WriteResult } from "./context";

interface ZoneRun { kind: "live" | "message" | "alert"; title: string; until: number; priority: number; by: string }
export interface Broadcast { t: number; zones: string[]; title: string; kind: string; by: string; source: string }

export class PaSim implements SimModule {
  name = "pa" as const;
  zones = new Map<string, DeviceDef>(); // PA-Z01 -> device
  private runs = new Map<string, ZoneRun>();
  private faultZones = new Set<string>();
  readonly log: Broadcast[] = [];
  private lastSched = "";
  constructor(private ctx: SimCtx) {}

  init() {
    const { db } = this.ctx;
    for (const d of this.ctx.devices("pa-zone")) {
      this.zones.set(d.tag, d);
      db.set(this.ctx.p(d.id, "volume"), d.tag === "PA-Z09" ? 85 : d.tag.startsWith("PA-Z05") ? 55 : 65);
      db.set(this.ctx.p(d.id, "mute"), false);
    }
    const sys = "GF.SEC.PA.SYS";
    db.set(this.ctx.p(sys, "status"), "online");
    db.set(this.ctx.p(sys, "volume"), 80);
    const spk = this.ctx.devices("speaker");
    // one standing line fault; each point written once, so a restart does not clear and re-raise its alarm
    const faulty = spk[Math.floor(spk.length * 0.63)];
    for (const s of spk) db.set(this.ctx.p(s.id, "fault"), s === faulty);
    this.step(0.5, this.ctx.clock.now());
  }

  paZoneFor(zone: string): string | undefined {
    return PA_ZONES.find((z) => z.zone === zone)?.id;
  }

  broadcast(zones: string[], messageId: string | null, opts: { repeat?: number; by?: string; source?: string; live?: boolean; vars?: Record<string, string> } = {}) {
    const now = this.ctx.clock.now();
    const msg = messageId ? PA_MESSAGES.find((m) => m.id === messageId) : undefined;
    const kind: ZoneRun["kind"] = opts.live ? "live" : msg?.kind === "routine" ? "message" : "alert";
    const priority = opts.live ? 2 : msg?.kind === "emergency" ? 3 : msg?.kind === "alert" ? 2 : 1;
    const secs = opts.live ? 600 : (msg?.seconds ?? 10) * (opts.repeat ?? 1);
    const title = opts.live ? "Live announcement" : msg?.title ?? "Message";
    const real = zones.includes("all") ? PA_ZONES.map((z) => z.id) : zones;
    const done: string[] = [];
    for (const z of real) {
      if (this.faultZones.has(z)) continue;
      const cur = this.runs.get(z);
      if (cur && cur.priority > priority && cur.until > now) continue;
      this.runs.set(z, { kind, title, until: now + secs * 1000 * Math.max(1, this.ctx.clock.speed), priority, by: opts.by ?? "operator" });
      done.push(z);
    }
    if (done.length) {
      this.log.push({ t: now, zones: done, title, kind, by: opts.by ?? "operator", source: opts.source ?? (opts.live ? "live" : "message") });
      if (this.log.length > 1000) this.log.splice(0, 200);
      this.ctx.log("pa", `PA ${opts.live ? "live page" : `"${title}"`} → ${done.join(", ")}`, opts.by ?? "operator", opts.source === "automation" ? "automation" : "command");
    }
    return done;
  }
  stop(zones: string[], by = "operator") {
    const real = zones.includes("all") ? [...this.runs.keys()] : zones;
    for (const z of real) this.runs.delete(z);
    this.ctx.log("pa", `PA stopped on ${real.length ? real.join(", ") : "—"}`, by, "command");
  }

  step(_dt: number, now: number) {
    const { db } = this.ctx;
    let active = 0;
    let title = "";
    let source = "none";
    for (const [tag, d] of this.zones) {
      const run = this.runs.get(tag);
      if (run && run.until < now) this.runs.delete(tag);
      const r = this.runs.get(tag);
      const st = this.faultZones.has(tag) ? "fault" : r ? r.kind : "idle";
      db.set(this.ctx.p(d.id, "state"), st);
      db.set(this.ctx.p(d.id, "now"), r ? r.title : "");
      if (r) { active++; title ||= r.title; source = r.kind === "live" ? "live" : r.by === "automation" ? "auto" : r.by === "scheduler" ? "schedule" : "message"; }
    }
    db.set(this.ctx.p("GF.SEC.PA.SYS", "source"), active ? source : "none");
    db.set(this.ctx.p("GF.SEC.PA.SYS", "message"), title);
    this.schedules(now);
  }

  private schedules(now: number) {
    const hm = this.ctx.hhmm(now);
    if (hm === this.lastSched) return;
    this.lastSched = hm;
    const wd = this.ctx.clock.weekday(now);
    for (const s of DEFAULT_SCHEDULES) {
      if (s.system !== "pa" || !s.enabled || !s.days.includes(wd) || s.time !== hm) continue;
      const msg = s.action.replace("msg:", "");
      const zones = s.target === "pa:all" ? ["all"] : s.target.replace("pa:", "").split(",");
      this.broadcast(zones, msg, { by: "scheduler", source: "schedule" });
    }
  }

  async write(p: PointDef, v: Scalar, user: string): Promise<WriteResult> {
    await latency();
    if (p.key === "volume") this.ctx.db.set(p.idx, clamp(Number(v), 0, 100));
    else this.ctx.db.set(p.idx, v);
    this.ctx.log("pa", `${this.ctx.device(p.device).tag} ${p.name} → ${String(v)}`, user, "command");
    return { ok: true };
  }

  async action(_d: DeviceDef | undefined, action: string, args: Record<string, unknown>, user: string): Promise<WriteResult> {
    await latency();
    const zones = (args.zones as string[]) ?? [];
    if (action === "broadcast") {
      const done = this.broadcast(zones, (args.message as string) ?? null, { repeat: Number(args.repeat ?? 1), by: user, live: Boolean(args.live), source: user === "automation" ? "automation" : undefined });
      return done.length ? { ok: true } : { ok: false, reason: "No zone available (higher-priority broadcast or fault)" };
    }
    if (action === "stop") { this.stop(zones, user); return { ok: true }; }
    return { ok: false, reason: "Unknown PA command" };
  }
}
