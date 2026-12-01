import type { CERun, CEStep, DeviceDef, FloorId, Registry, Scalar } from "@bms/shared";
import { ADJACENT_ZONES, CE_RULES, CE_WATER, PA_ZONES, QUALITY_CODES, ZONE_BY_ID } from "@bms/shared";
import type { Driver, DriverResult } from "../drivers/driver";
import type { EventLog } from "./events";
import type { TagDB } from "./tagdb";

/**
 * Inter-system automation (FRS 3.1.1: the cause & effect matrix in CE_RULES), whoever serves the plant. Triggers are
 * read from the point database, so a detector on the real fire panel starts the response as a simulated one does, and
 * every action is a command through the gateway's driver: to the field drivers for mapped devices, to the simulator for
 * the rest in demo mode. A step is "done" only when its commands were confirmed, and "failed" with the device's reason
 * otherwise (an AHU that is not connected yet says so instead of pretending to stop).
 *
 * - CE-01 fire: a detector or call point in alarm starts the response for its zone (every AHU and exhaust fan stops, as
 *   the fire interlock on the tender drawings does; the zone's split ACs off; PA Code Red; escape lighting); when every
 *   detector reports normal again (the panel has been reset) what was switched off is
 *   switched back on, escape lighting is released and All Clear is broadcast. A detector whose reading is lost keeps
 *   its last state: losing a detector never ends a fire response.
 * - CE-02 WAPDA failure: followed from the ATS's transfer sequence (the ATS controller acts; the BMS records it).
 * - CE-03 tank low-low: both underground tanks below 10 % stop the transfer pumps and open the municipal inlet; the
 *   pumps go back to automatic when a tank is above 15 % again.
 */
type Commander = Pick<Driver, "write" | "action">;
const TIMEOUT_MS = 6000;
const FIRE_KINDS = new Set(["smoke", "heat", "mcp"]);
const KNOWN = new Set(["good", "manual", "stale"].map((q) => QUALITY_CODES.indexOf(q as (typeof QUALITY_CODES)[number])));
const BAD = QUALITY_CODES.indexOf("bad");

export interface AutomationDeps {
  reg: Registry;
  db: TagDB;
  events: EventLog;
  now: () => number;
  roomName: (room?: string) => string;
}
interface Outcome {
  target: string;
  ok: boolean;
  reason?: string;
}

export class Automation {
  readonly runs: CERun[] = [];
  onRun?: (r: CERun) => void;
  /** the zones where the fire response is active (the simulated AHUs show their fire interlock from this) */
  onFireZones?: (zones: string[]) => void;
  /** a standby mirrors the gateway in control: it does not act */
  passive = false;
  private driver: Commander | null = null;
  private simulated = false;
  private queue: Promise<unknown> = Promise.resolve();
  private detectors = new Map<number, DeviceDef>();
  private inAlarm = new Set<number>();
  private fireZones = new Set<string>();
  /** what the fire response switched off (point → value before), switched back on at the reset */
  private restoreTo = new Map<string, Scalar>();
  private emergencyFloors = new Set<FloorId>();
  private atsIdx = -1;
  private atsRunId?: string;
  private tanks = new Set<number>();
  private waterActive = false;
  private pumpModes = new Map<string, Scalar>();

  constructor(private d: AutomationDeps) {
    for (const dev of d.reg.devices) {
      const st = FIRE_KINDS.has(dev.kind) ? d.reg.pointById.get(`${dev.id}.state`) : undefined;
      if (st) this.detectors.set(st.idx, dev);
      if (dev.kind === "ats" && this.atsIdx < 0) this.atsIdx = d.reg.pointById.get(`${dev.id}.phase`)?.idx ?? -1;
    }
    for (const t of CE_WATER.tanks) {
      const p = d.reg.pointById.get(`${t}.level`);
      if (p) this.tanks.add(p.idx);
    }
    d.db.onChange((p, v) => this.onChange(p.idx, v));
  }

  /** where commands go (the gateway's driver), and whether the demo plant runs (it plays the lift and door signals) */
  bind(driver: Commander, simulated: boolean) {
    this.driver = driver;
    this.simulated = simulated;
  }

  private onChange(idx: number, v: Scalar) {
    if (this.passive) return;
    const det = this.detectors.get(idx);
    if (det) {
      if (v === "alarm") {
        this.inAlarm.add(idx);
        const zone = det.zone;
        if (zone && !this.fireZones.has(zone)) {
          this.fireZones.add(zone);
          this.onFireZones?.([...this.fireZones]);
          this.enqueue(() => this.fireRun(zone, det));
        }
      } else if (this.inAlarm.delete(idx) && !this.inAlarm.size && this.fireZones.size) {
        // every detector reports normal again: the panel has been reset
        this.fireZones.clear();
        this.onFireZones?.([]);
        this.enqueue(() => this.fireRestore());
      }
    } else if (idx === this.atsIdx) this.atsUpdate(String(v));
    else if (this.tanks.has(idx)) this.waterCheck();
  }

  /** one response at a time, in order (a reset waits for the response it ends) */
  private enqueue(fn: () => Promise<void>) {
    this.queue = this.queue.then(fn).catch((e: Error) => console.error("[bms-gateway] automation:", e));
  }
  /** waits for the responses under way (tests) */
  settled() {
    return this.queue;
  }

  // ---------------------------------------------------------------- commands
  private within(p: Promise<DriverResult>): Promise<DriverResult> {
    return Promise.race([
      p.catch((e: Error) => ({ ok: false, reason: e.message })),
      new Promise<DriverResult>((r) => setTimeout(() => r({ ok: false, reason: `no confirmation within ${TIMEOUT_MS / 1000} s` }), TIMEOUT_MS)),
    ]);
  }
  private write(pointId: string, value: Scalar): Promise<DriverResult> {
    const p = this.d.reg.pointById.get(pointId);
    if (!p) return Promise.resolve({ ok: false, reason: `unknown point ${pointId}` });
    if (!this.driver) return Promise.resolve({ ok: false, reason: "no driver" });
    return this.within(this.driver.write(p, value, "automation"));
  }
  private act(system: string, action: string, args: Record<string, unknown>): Promise<DriverResult> {
    if (!this.driver) return Promise.resolve({ ok: false, reason: "no driver" });
    return this.within(this.driver.action(undefined, system, action, args, "automation"));
  }
  private tag(id: string) {
    return this.d.reg.deviceById.get(id)?.tag ?? id;
  }
  /** on, off, or not known: no reading yet, or the device not answering (a unit not connected to the BMS) */
  private onState(id: string): "on" | "off" | "unknown" {
    const on = this.d.reg.pointById.get(`${id}.on`), st = this.d.reg.pointById.get(`${id}.status`);
    if (!on || !KNOWN.has(this.d.db.quality[on.idx]) || typeof this.d.db.get(on.idx) !== "boolean") return "unknown";
    // a status that says the unit is not answering overrides its last on/off (a status never read does not)
    if (st && (this.d.db.quality[st.idx] === BAD || (KNOWN.has(this.d.db.quality[st.idx]) && this.d.db.get(st.idx) === "offline"))) return "unknown";
    return this.d.db.get(on.idx) ? "on" : "off";
  }
  /** switch devices off, remembering the ones known to be on, to switch back on at the reset (not the unknown ones) */
  private async switchOff(ids: string[]): Promise<Outcome[]> {
    return Promise.all(ids.map(async (id) => {
      const wasOn = this.onState(id) === "on";
      const r = await this.write(`${id}.on`, false);
      if (r.ok && wasOn && !this.restoreTo.has(`${id}.on`)) this.restoreTo.set(`${id}.on`, true);
      return { target: this.tag(id), ok: r.ok, reason: r.reason };
    }));
  }

  // ---------------------------------------------------------------- runs and steps
  private emit(r: CERun) {
    this.onRun?.(r);
  }
  private newRun(rule: string, trigger: string, zone?: string, floor?: FloorId): CERun {
    const def = CE_RULES.find((x) => x.id === rule)!;
    const r: CERun = {
      id: `${rule}-${Math.round(this.d.now())}`, rule, title: def.title, trigger, zone, floor, startedAt: this.d.now(), active: true,
      steps: def.actions.map((a, i): CEStep => ({ id: `${rule}-${i + 1}`, label: a.label, system: a.system, status: "pending" })),
    };
    this.runs.unshift(r);
    if (this.runs.length > 30) this.runs.pop();
    this.emit(r);
    return r;
  }
  private step(r: CERun, i: number, label: string, status: CEStep["status"] = "done") {
    r.steps[i].status = status;
    r.steps[i].t = this.d.now();
    r.steps[i].label = label;
    this.emit(r);
  }
  /** a step from its commands' outcomes: done when all were confirmed, failed (and why) otherwise */
  private outcome(r: CERun, i: number, label: string, outs: Outcome[]) {
    const bad = outs.filter((o) => !o.ok);
    this.step(r, i, bad.length ? `${label}: ${bad.length === outs.length ? "not confirmed" : `${bad.length} of ${outs.length} not confirmed`} (${bad[0].target}: ${bad[0].reason ?? "no reason given"})` : label, bad.length ? "failed" : "done");
  }
  private log(system: "fire" | "energy" | "water", text: string) {
    this.d.events.add({ kind: "automation", system, text });
  }

  // ---------------------------------------------------------------- CE-01 fire
  private async fireRun(zone: string, det: DeviceDef) {
    const floor = det.floor === "SITE" ? undefined : det.floor;
    const r = this.newRun("CE-01", `${det.tag} · ${this.d.roomName(det.room)} · ${ZONE_BY_ID[zone]?.name ?? zone}`, zone, floor);
    this.log("fire", `Cause & effect started for zone ${zone} (${det.tag})`);
    // the fire interlock: every AHU and exhaust fan stops (the tender drawings wire the fire panel to an emergency
    // shutdown on each AC panel). One whose state is not known is commanded all the same: stopping it matters more
    // than knowing it ran. A second zone's response finds them stopped already.
    const air = this.d.reg.devices.filter((x) => x.kind === "ahu" || x.kind === "ef").map((x) => x.id);
    const airOn = air.filter((id) => this.onState(id) !== "off");
    if (!air.length) this.step(r, 0, "No AHU or exhaust fan connected", "skipped");
    else if (!airOn.length) this.step(r, 0, "All AHUs and exhaust fans already stopped");
    else {
      const nAhu = airOn.filter((id) => this.d.reg.deviceById.get(id)?.kind === "ahu").length, nEf = airOn.length - nAhu;
      const what = [nAhu ? `${nAhu} AHU${nAhu > 1 ? "s" : ""}` : "", nEf ? `${nEf} exhaust fan${nEf > 1 ? "s" : ""}` : ""].filter(Boolean).join(" and ");
      this.outcome(r, 0, `Stop ${what} (fire interlock)`, await this.switchOff(airOn));
    }
    const splits = this.d.reg.devices.filter((x) => x.kind === "split" && x.zone === zone);
    const known = splits.filter((x) => this.onState(x.id) !== "unknown");
    const splitOn = known.filter((x) => this.onState(x.id) === "on").map((x) => x.id);
    if (!splits.length) this.step(r, 1, `No split AC in ${zone}`, "skipped");
    else if (!known.length) this.step(r, 1, `Split ACs in ${zone}: no readings (not connected to the BMS)`, "skipped");
    else if (!splitOn.length) this.step(r, 1, `No split AC running in ${zone}`);
    else this.outcome(r, 1, `Switch off ${splitOn.length} split AC${splitOn.length > 1 ? "s" : ""} in ${zone}`, await this.switchOff(splitOn));
    const pa = PA_ZONES.find((z) => z.zone === zone)?.id;
    if (!pa) this.step(r, 2, "No PA zone covers this fire zone", "skipped");
    else this.outcome(r, 2, `Code Red evacuation → ${pa}`, [{ target: pa, ...(await this.act("pa", "broadcast", { zones: [pa], message: "code-red", repeat: 4 })) }]);
    const adj = (ADJACENT_ZONES[zone] ?? []).map((z) => PA_ZONES.find((x) => x.zone === z)?.id).filter((x): x is string => Boolean(x));
    if (!adj.length) this.step(r, 3, "No adjacent PA zone", "skipped");
    else this.outcome(r, 3, `Code Red standby → ${adj.join(", ")}`, [{ target: adj.join(", "), ...(await this.act("pa", "broadcast", { zones: adj, message: "code-red-alert", repeat: 2 })) }]);
    if (!floor) this.step(r, 4, "Escape lighting: a site zone, no building floor", "skipped");
    else {
      const lt = await this.act("lighting", "emergency", { floor, on: true });
      if (lt.ok) this.emergencyFloors.add(floor);
      this.outcome(r, 4, `Escape lighting 100 % on ${floor}`, [{ target: `lighting ${floor}`, ...lt }]);
    }
    // the lifts and access control have no BMS interface: the fire panel's own outputs recall and release them
    if (this.simulated) {
      this.step(r, 5, "Lift recall signal sent — Lift 1 & Lift 2 to ground floor");
      this.step(r, 6, "Door release signal sent to access control (escape routes)");
    } else {
      this.step(r, 5, "Lift recall: the fire panel's own output (no BMS interface to the lifts)", "skipped");
      this.step(r, 6, "Door release: the fire panel's own output (no BMS interface to access control)", "skipped");
    }
    const failed = r.steps.filter((s) => s.status === "failed").length;
    this.log("fire", `Cause & effect complete for zone ${zone}${failed ? `: ${failed} step${failed > 1 ? "s" : ""} not confirmed` : ""}`);
  }

  private async fireRestore() {
    let any = false;
    for (const r of this.runs) if (r.rule === "CE-01" && r.active) { r.active = false; any = true; this.emit(r); }
    if (!any && !this.restoreTo.size) return;
    const back = [...this.restoreTo];
    this.restoreTo.clear();
    const hvac: Outcome[] = await Promise.all(back.map(async ([pid, v]) => ({ target: this.tag(pid.slice(0, pid.lastIndexOf("."))), ...(await this.write(pid, v)) })));
    const lighting: Outcome[] = [];
    if (this.emergencyFloors.size) {
      this.emergencyFloors.clear();
      lighting.push({ target: "escape lighting", ...(await this.act("lighting", "emergency", { on: false })) });
    }
    const pa: Outcome = { target: "PA", ...(await this.act("pa", "broadcast", { zones: ["all"], message: "all-clear" })) };
    // say what was done: an HVAC restore or a lighting release only where the fire response had done something
    const hvacBad = hvac.filter((o) => !o.ok).length;
    const parts = [
      ...(hvac.length ? [hvacBad ? `HVAC restored for ${hvac.length - hvacBad} of ${hvac.length}` : "HVAC restored"] : []),
      ...lighting.map((o) => (o.ok ? "escape lighting released" : "escape lighting release not confirmed")),
      pa.ok ? "All Clear broadcast" : "All Clear not confirmed",
    ];
    const bad = [...hvac, ...lighting, pa].filter((o) => !o.ok);
    this.log("fire", `Fire reset — ${parts.join(", ")}${bad.length ? `; not confirmed: ${bad.map((o) => `${o.target} (${o.reason})`).slice(0, 3).join(", ")}${bad.length > 3 ? ` and ${bad.length - 3} more` : ""}` : ""}`);
  }

  // ---------------------------------------------------------------- CE-02 WAPDA failure (the ATS acts; this follows it)
  private atsUpdate(phase: string) {
    let r = this.runs.find((x) => x.id === this.atsRunId && x.active);
    if (phase === "detect" && !r) {
      r = this.newRun("CE-02", "WAPDA 11 kV supply lost");
      this.atsRunId = r.id;
      return;
    }
    if (!r) return;
    if (phase === "starting") this.step(r, 0, r.steps[0].label);
    if (phase === "closing") this.step(r, 1, "GEN-1 & GEN-2 running and synchronised");
    if (phase === "on-gen") {
      this.step(r, 2, r.steps[2].label);
      this.log("energy", "Building on standby generation");
    }
    if (phase === "grid") {
      r.active = false;
      r.trigger += " · restored";
      this.emit(r);
      this.log("energy", "WAPDA restored — load retransferred, generators cooling down");
    }
  }

  // ---------------------------------------------------------------- CE-03 tank low-low
  private waterCheck() {
    const levels = [...this.tanks].map((i) => this.d.db.get(i));
    if (levels.some((v) => typeof v !== "number")) return;
    const low = levels.every((v) => (v as number) < CE_WATER.lowPct);
    if (low && !this.waterActive) {
      this.waterActive = true;
      this.enqueue(() => this.waterRun());
    } else if (this.waterActive && levels.some((v) => (v as number) >= CE_WATER.recoverPct)) {
      this.waterActive = false;
      this.enqueue(() => this.waterRecover());
    }
  }
  private async waterRun() {
    const r = this.newRun("CE-03", `Underground tanks below ${CE_WATER.lowPct} %`);
    const outs: Outcome[] = [];
    for (const pump of CE_WATER.pumps) {
      // manual first, so the pump's own controller does not start it again
      const mode = this.d.reg.pointById.has(`${pump}.mode`) ? this.d.db.get(`${pump}.mode`) : null;
      if (!this.pumpModes.has(pump)) this.pumpModes.set(pump, mode);
      const m = mode === "manual" ? { ok: true } : await this.write(`${pump}.mode`, "manual");
      const s = m.ok ? await this.write(`${pump}.run`, false) : m;
      outs.push({ target: this.tag(pump), ok: s.ok, reason: s.reason });
    }
    this.outcome(r, 0, `Inhibit transfer pumps ${CE_WATER.pumps.map((p) => this.tag(p)).join(" / ")}`, outs);
    this.outcome(r, 1, `Open municipal inlet valve ${this.tag(CE_WATER.inlet)}`, [{ target: this.tag(CE_WATER.inlet), ...(await this.write(`${CE_WATER.inlet}.open`, true)) }]);
    this.log("water", `Underground tanks below ${CE_WATER.lowPct} %: transfer pumps stopped, municipal inlet opened`);
  }
  private async waterRecover() {
    for (const r of this.runs) if (r.rule === "CE-03" && r.active) { r.active = false; r.trigger += " · recovered"; this.emit(r); }
    const back = [...this.pumpModes].filter(([, m]) => m === "auto");
    this.pumpModes.clear();
    const outs = await Promise.all(back.map(async ([p]) => ({ target: this.tag(p), ...(await this.write(`${p}.mode`, "auto")) })));
    const bad = outs.filter((o) => !o.ok);
    this.log("water", `Underground tanks above ${CE_WATER.recoverPct} % again: transfer pumps back to automatic${bad.length ? ` (not confirmed: ${bad.map((o) => `${o.target}: ${o.reason}`).join(", ")})` : ""}; the municipal inlet stays open until an operator closes it`);
  }

  /** the Scenario Director's reset: every response ends, and what it switched off is switched back on, quietly */
  resetAll() {
    for (const r of this.runs) if (r.active) { r.active = false; this.emit(r); }
    this.inAlarm.clear();
    if (this.fireZones.size) {
      this.fireZones.clear();
      this.onFireZones?.([]);
    }
    this.waterActive = false;
    this.atsRunId = undefined;
    const back = [...this.restoreTo], floors = this.emergencyFloors.size, modes = [...this.pumpModes].filter(([, m]) => m === "auto");
    this.restoreTo.clear();
    this.emergencyFloors.clear();
    this.pumpModes.clear();
    this.enqueue(async () => {
      await Promise.all(back.map(([pid, v]) => this.write(pid, v)));
      if (floors) await this.act("lighting", "emergency", { on: false });
      await Promise.all(modes.map(([p]) => this.write(`${p}.mode`, "auto")));
    });
  }
}
