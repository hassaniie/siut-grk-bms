import type { DeviceDef, PointDef, Scalar } from "@bms/shared";
import { QUALITY_CODES } from "@bms/shared";
import { clamp, hashStr, noise1 } from "../core/rng";
import { latency, type SimCtx, type SimModule, type WriteResult } from "./context";
import type { HvacSim } from "./hvac";

interface Det {
  d: DeviceDef;
  kind: "smoke" | "heat" | "mcp";
  base: number;
  value: number;
  inject?: { rate: number; peak: number; decay?: boolean };
  state: "normal" | "prealarm" | "alarm" | "fault" | "disabled";
  latched: boolean;
  alarmAt?: number;
}

const SMOKE_PRE = 2.5, SMOKE_ALM = 4.0, HEAT_PRE = 50, HEAT_ALM = 57;
const FACP = "GF.SEC.FA.FACP";
const STATES: Det["state"][] = ["normal", "prealarm", "alarm", "fault", "disabled"];

export class FireSim implements SimModule {
  name = "fire" as const;
  dets: Det[] = [];
  sounders: DeviceDef[] = [];
  zones: DeviceDef[] = [];
  private silenced = false;
  private acked = false;
  private firstAlarm = "";
  /** a detector on the real panel (field.json) went into alarm: its reset at the panel ends the incident here too */
  private fieldAlarm = false;
  constructor(private ctx: SimCtx, private hvac: HvacSim) {}

  init() {
    const { db } = this.ctx;
    for (const kind of ["smoke", "heat", "mcp"] as const)
      for (const d of this.ctx.devices(kind)) {
        const base = kind === "smoke" ? 0.15 + (hashStr(d.id) % 40) / 100 : kind === "heat" ? 24 : 0;
        this.dets.push({ d, kind, base, value: base, state: "normal", latched: false });
      }
    this.sounders = this.ctx.devices("sounder");
    this.zones = this.ctx.devices("fa-zone");
    // realistic standing conditions: one dirty detector (fault) and one disabled during works
    const smokes = this.dets.filter((x) => x.kind === "smoke" && !x.d.room?.startsWith("GF-EMR") && !x.d.room?.startsWith("FF-BAY3"));
    smokes[Math.floor(smokes.length * 0.37)].state = "fault";
    smokes[Math.floor(smokes.length * 0.81)].state = "disabled";
    for (const c of this.ctx.devices("fa-controller")) {
      db.set(this.ctx.p(c.id, "status"), "active");
      db.set(this.ctx.p(c.id, "ip"), String((c.meta as { ip: string }).ip));
      db.set(this.ctx.p(c.id, "devices"), this.dets.filter((x) => (x.d.meta as { controller: string })?.controller === c.id).length + this.sounders.filter((s) => (s.meta as { controller: string })?.controller === c.id).length);
    }
    db.set(this.ctx.p(FACP, "comms"), "online");
    for (const s of this.sounders) db.set(this.ctx.p(s.id, "fault"), false);
    this.step(0.5, this.ctx.clock.now());
  }

  step(dt: number, now: number) {
    const { db } = this.ctx;
    const zoneState = new Map<string, { alarm: number; fault: number; disabled: number }>();
    for (const z of this.zones) zoneState.set(z.zone!, { alarm: 0, fault: 0, disabled: 0 });
    let alarmCount = 0, faultCount = 0, disabledCount = 0;
    for (const x of this.dets) {
      const si = this.ctx.p(x.d.id, "state");
      if (db.isFieldPoint(si)) {
        // a detector on the real panel: its state is the panel's (latched, silenced and reset there); one that cannot
        // be read counts as a fault, as the panel itself would count a missing device (not yet read: not counted)
        const v = db.get(si), q = QUALITY_CODES[db.quality[si]];
        x.state = q === "init" ? "normal" : (q === "good" || q === "manual") && STATES.includes(v as Det["state"]) ? (v as Det["state"]) : "fault";
        if (x.state === "alarm" && !x.alarmAt) {
          this.fieldAlarm = true;
          this.newAlarm(x, now);
        } else if (x.state !== "alarm") x.alarmAt = undefined;
        this.count(x, zoneState, (a, f, d) => { alarmCount += a; faultCount += f; disabledCount += d; });
        continue;
      }
      const k = hashStr(x.d.id);
      if (x.kind === "smoke") {
        const n = noise1(k, now / 40_000) * 0.06;
        if (x.inject) {
          if (x.inject.decay) x.value = Math.max(x.base, x.value - dt * 0.05);
          else x.value = Math.min(x.inject.peak, x.value + dt * x.inject.rate);
        } else x.value += (x.base + n - x.value) * Math.min(1, dt / 20);
      } else if (x.kind === "heat") {
        const room = this.hvac.rooms.get(x.d.room ?? "");
        const amb = room ? room.T + 2 : 26;
        if (x.inject) {
          if (x.inject.decay) x.value = Math.max(amb, x.value - dt * 0.4);
          else x.value = Math.min(x.inject.peak, x.value + dt * x.inject.rate);
        } else x.value += (amb + noise1(k, now / 60_000) * 0.4 - x.value) * Math.min(1, dt / 30);
      }
      if (x.state !== "fault" && x.state !== "disabled") {
        if (x.kind !== "mcp") {
          const pre = x.kind === "smoke" ? SMOKE_PRE : HEAT_PRE, alm = x.kind === "smoke" ? SMOKE_ALM : HEAT_ALM;
          if (x.value >= alm) x.latched = true;
          x.state = x.latched ? "alarm" : x.value >= pre ? "prealarm" : "normal";
        } else x.state = x.latched ? "alarm" : "normal";
        if (x.state === "alarm" && !x.alarmAt) this.newAlarm(x, now);
      }
      this.count(x, zoneState, (a, f, d) => { alarmCount += a; faultCount += f; disabledCount += d; });
      db.set(si, x.state);
      if (x.kind !== "mcp") db.set(this.ctx.p(x.d.id, "value"), +x.value.toFixed(x.kind === "smoke" ? 2 : 1));
    }
    if (this.fieldAlarm && alarmCount === 0) {
      // the real panel has been reset (from the BMS or at the panel) and every device reports normal: the BMS's side follows
      this.fieldAlarm = false;
      this.silenced = false;
      this.acked = false;
      this.firstAlarm = "";
      this.ctx.log("fire", "Fire panel reset: every device back to normal", "fire panel");
    }
    for (const z of this.zones) {
      const s = zoneState.get(z.zone!)!;
      db.set(this.ctx.p(z.id, "state"), s.alarm ? "alarm" : s.fault ? "fault" : "normal");
      db.set(this.ctx.p(z.id, "alarms"), s.alarm);
    }
    const fire = alarmCount > 0;
    const sounders = fire && !this.silenced;
    for (const s of this.sounders) db.set(this.ctx.p(s.id, "on"), sounders);
    const p = (k: string) => this.ctx.p(FACP, k);
    db.set(p("fire"), fire);
    db.set(p("fault"), faultCount > 0);
    db.set(p("disabled"), disabledCount > 0);
    db.set(p("supervisory"), false);
    db.set(p("silenced"), this.silenced && fire);
    db.set(p("sounders"), sounders);
    db.set(p("buzzer"), (fire || faultCount > 0) && !this.acked);
    db.set(p("acked"), this.acked);
    db.set(p("alarmCount"), alarmCount);
    db.set(p("faultCount"), faultCount);
    db.set(p("disabledCount"), disabledCount);
    db.set(p("firstAlarm"), this.firstAlarm);
    db.set(p("status"), fire ? "fire" : faultCount ? "fault" : disabledCount ? "disabled" : "normal");
  }

  async action(d: DeviceDef | undefined, action: string, args: Record<string, unknown>, user: string): Promise<WriteResult> {
    await latency();
    switch (action) {
      case "ack":
        this.acked = true;
        this.ctx.alarms.ack(this.ctx.alarms.list().filter((a) => a.system === "fire").map((a) => a.id), user);
        this.ctx.log("fire", "Fire panel: alarms acknowledged", user, "command");
        return { ok: true };
      case "silence":
        this.silenced = true;
        this.ctx.log("fire", "Fire panel: sounders silenced", user, "command");
        return { ok: true };
      case "resound":
        this.silenced = false;
        this.ctx.log("fire", "Fire panel: sounders re-sounded", user, "command");
        return { ok: true };
      case "reset": {
        // detectors on the real panel are reset there (the panel refuses while one still senses); only simulated ones here
        const still = this.dets.filter((x) => !this.isField(x) && x.kind !== "mcp" && x.state !== "disabled" && x.value >= (x.kind === "smoke" ? SMOKE_ALM : HEAT_ALM));
        if (still.length) return { ok: false, reason: `Reset refused: ${still.length} detector(s) still sensing (${still[0].d.tag})` };
        for (const x of this.dets) {
          if (this.isField(x)) continue;
          if (x.state === "alarm" || x.latched) { x.latched = false; x.alarmAt = undefined; x.state = "normal"; }
          x.inject = undefined;
        }
        this.silenced = false;
        this.acked = false;
        if (this.dets.some((x) => this.isField(x) && x.state === "alarm")) {
          // the real panel has the reset; cause & effect is restored once every detector reports normal (automation),
          // so a panel that accepts a reset while a detector still senses does not get the HVAC back on
          this.ctx.log("fire", "Fire panel RESET sent — waiting for the panel's devices to report normal", user, "command");
          return { ok: true };
        }
        this.fieldAlarm = false;
        this.firstAlarm = "";
        this.ctx.log("fire", "Fire panel RESET — system normal", user, "command");
        return { ok: true };
      }
      case "disable":
      case "enable": {
        const x = this.dets.find((y) => y.d.id === (args.device as string ?? d?.id));
        if (!x) return { ok: false, reason: "Unknown device" };
        x.state = action === "disable" ? "disabled" : "normal";
        x.latched = false;
        this.ctx.log("fire", `${x.d.tag} ${action}d`, user, "command");
        return { ok: true };
      }
      case "test": {
        const x = this.dets.find((y) => y.d.id === (args.device as string ?? d?.id));
        if (!x || x.kind === "mcp") return { ok: false, reason: "Only detectors can be walk-tested" };
        x.inject = { rate: 0.6, peak: x.kind === "smoke" ? 3.0 : 52 };
        setTimeout(() => { if (x.inject && x.inject.peak < 4) x.inject = { ...x.inject, decay: true }; }, 6000);
        this.ctx.log("fire", `${x.d.tag} test pulse`, user, "command");
        return { ok: true };
      }
    }
    return { ok: false, reason: "Unknown panel command" };
  }

  write(_p: PointDef, _v: Scalar): WriteResult {
    return { ok: false, reason: "Use panel commands" };
  }

  /** a detector into alarm: the panel annunciates again and notes the first alarm (cause & effect reads the points) */
  private newAlarm(x: Det, now: number) {
    x.alarmAt = now;
    this.acked = false;
    this.silenced = false;
    if (!this.firstAlarm) this.firstAlarm = `${x.d.tag} · ${this.ctx.roomName(x.d.room)} · ${this.ctx.hhmm(now)}`;
  }
  private count(x: Det, zoneState: Map<string, { alarm: number; fault: number; disabled: number }>, add: (alarm: number, fault: number, disabled: number) => void) {
    const zs = zoneState.get(x.d.zone!);
    if (x.state === "alarm") { add(1, 0, 0); if (zs) zs.alarm++; }
    if (x.state === "fault") { add(0, 1, 0); if (zs) zs.fault++; }
    if (x.state === "disabled") { add(0, 0, 1); if (zs) zs.disabled++; }
  }
  /** served by a real panel (data/field.json), not simulated */
  private isField(x: Det) {
    return this.ctx.db.isFieldPoint(this.ctx.p(x.d.id, "state"));
  }

  // ---- scenario hooks ----
  smoke(room: string, opts: { index?: number; rate?: number; peak?: number } = {}) {
    const ds = this.dets.filter((x) => x.d.room === room && x.kind === "smoke");
    const x = ds[clamp(opts.index ?? 0, 0, ds.length - 1)];
    if (x && x.state !== "disabled") x.inject = { rate: opts.rate ?? 0.18, peak: opts.peak ?? 6.5 };
    return x?.d;
  }
  heat(room: string) {
    const x = this.dets.find((y) => y.d.room === room && y.kind === "heat");
    if (x) x.inject = { rate: 1.2, peak: 72 };
    return x?.d;
  }
  callPoint(room: string) {
    const x = this.dets.find((y) => y.d.room === room && y.kind === "mcp");
    if (x && x.state !== "disabled") x.latched = true;
    return x?.d;
  }
  clearSmoke(room?: string) {
    for (const x of this.dets) if (x.inject && (!room || x.d.room === room)) x.inject = { ...x.inject, decay: true };
  }
  fullReset() {
    for (const x of this.dets) { if (this.isField(x)) continue; x.inject = undefined; x.value = x.base; if (x.state === "alarm" || x.state === "prealarm") x.state = "normal"; x.latched = false; x.alarmAt = undefined; }
    this.silenced = false; this.acked = false; this.firstAlarm = "";
  }
}
