import type { Priority, PublicSummary, Registry, SystemId } from "@bms/shared";
import type { AlarmEngine } from "./alarms";
import type { TagDB } from "./tagdb";

const SOLAR_KWP = 120; // two roof arrays, see building.json (PV-W, PV-E)
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Building vitals for the unauthenticated sign-in screen. Aggregates only: no device names,
 * rooms or alarm texts, so nothing here helps an outsider locate equipment.
 */
export function publicSummary(reg: Registry, db: TagDB, alarms: AlarmEngine, clock: { now(): number; speed: number }): PublicSummary {
  const num = (id: string) => (db.has(id) ? db.num(id) : 0);
  const str = (id: string) => (db.has(id) ? db.str(id) : "");
  const kind = (sys: SystemId, k: string) => (reg.devicesBySystem.get(sys) ?? []).filter((d) => d.kind === k);

  // HVAC units: the AHUs, split ACs and exhaust fans; the indoor temperature is the AHUs' return air
  const units = [...kind("hvac", "ahu"), ...kind("hvac", "split"), ...kind("hvac", "ef")];
  let running = 0, tSum = 0, tN = 0;
  for (const d of units) {
    if (["run", "standby"].includes(str(`${d.id}.status`))) running++;
    const t = d.kind === "ahu" ? num(`${d.id}.rat`) : 0;
    if (t > 0) { tSum += t; tN++; }
  }

  const groups = kind("lighting", "lt-group");
  let on = 0, lvl = 0;
  for (const g of groups) {
    if (num(`${g.id}.on`) > 0) on++;
    lvl += num(`${g.id}.level`);
  }

  // mirrors supplyState() in the HMI energy module
  const live = num("RF.LV.EN.BUSLV.live") > 0;
  const gens = ["SITE.GEN.EN.GEN1", "SITE.GEN.EN.GEN2"].map((g) => str(`${g}.status`));
  const supply: PublicSummary["supply"] = !live
    ? gens.some((g) => g === "cranking" || g === "running") ? "transfer" : "none"
    : str("RF.LV.EN.ACBI2.state") === "closed" ? "generator" : "grid";

  const counts: PublicSummary["alarms"] = [0, 0, 0, 0];
  const systems: Partial<Record<SystemId, Priority>> = {};
  for (const a of alarms.active.values()) {
    if (a.state === "SHELVED" || a.category) continue;
    counts[a.priority - 1]++;
    const cur = systems[a.system];
    if (!cur || a.priority < cur) systems[a.system] = a.priority;
  }

  const solarKw = num("RF.LV.EN.INV1.kw") + num("RF.LV.EN.INV2.kw");
  return {
    time: clock.now(),
    speed: clock.speed,
    weather: { t: round(num("RF.ROOF.ST.WX01.temp")), rh: Math.round(num("RF.ROOF.ST.WX01.rh")) },
    supply,
    demandKw: round(num("RF.LV.EN.EMI1.kw") + num("RF.LV.EN.EMI2.kw") + Math.abs(num("RF.LV.EN.EMPV.kw"))),
    solarKw: round(solarKw),
    solarKwp: SOLAR_KWP,
    hvac: { running, total: units.length, avgT: tN ? round(tSum / tN) : 0 },
    lighting: { on, total: groups.length, level: groups.length ? Math.round(lvl / groups.length) : 0 },
    water: {
      ohwt: Math.round(num("RF.BMW.WT.OHWT.level")),
      ugt: Math.round((num("SITE.WH1.WT.UGT1.level") + num("SITE.WH2.WT.UGT2.level")) / 2),
    },
    pa: { onAir: !["", "none"].includes(str("GF.SEC.PA.SYS.source")) },
    fire: str("GF.SEC.FA.FACP.status") || "normal",
    alarms: counts,
    systems,
    devices: reg.devices.length,
    points: reg.points.length,
  };
}
