import type { Priority, Registry, SystemId } from "@bms/shared";
import type { AlarmEngine } from "./alarms";
import type { EventLog } from "./events";
import { mulberry32 } from "./rng";

/** Seeds 30 days of plausible alarm & event history so reports and history views are populated. */
export function seedHistory(reg: Registry, alarms: AlarmEngine, events: EventLog, now: number) {
  const rnd = mulberry32(20261123);
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const users = ["operator", "operator", "supervisor", "operator"];
  const devs = (kind: string) => reg.devices.filter((d) => d.kind === kind);
  type Tpl = { kind: string; key: string; cond: string; limit?: string | number; message: string; code: string; priority: Priority; system: SystemId; n: number; dur: [number, number]; value: string | number; hours?: [number, number] };
  const T: Tpl[] = [
    { kind: "split", key: "status", cond: "EQ", limit: "fault", message: "Split AC fault", code: "HV-301", priority: 2, system: "hvac", n: 5, dur: [20, 600], value: "fault" },
    { kind: "split", key: "status", cond: "EQ", limit: "offline", message: "Split AC communication lost", code: "HV-401", priority: 3, system: "hvac", n: 4, dur: [5, 120], value: "offline" },
    { kind: "cu", key: "status", cond: "EQ", limit: "fault", message: "Condensing unit fault", code: "HV-215", priority: 2, system: "hvac", n: 2, dur: [30, 240], value: "fault" },
    { kind: "ef", key: "status", cond: "EQ", limit: "trip", message: "Exhaust fan tripped", code: "HV-231", priority: 3, system: "hvac", n: 5, dur: [30, 900], value: "trip" },
    { kind: "ahu", key: "g4", cond: "HI", limit: 150, message: "AHU pre-filter (G4) dirty", code: "HV-411", priority: 4, system: "hvac", n: 3, dur: [600, 2400], value: 156 },
    { kind: "ahu", key: "f9", cond: "HI", limit: 250, message: "AHU bag filter (F9) dirty", code: "HV-412", priority: 4, system: "hvac", n: 2, dur: [600, 2400], value: 256 },
    { kind: "fixture", key: "fail", cond: "TRUE", message: "DALI lamp failure", code: "LT-401", priority: 4, system: "lighting", n: 18, dur: [600, 4000], value: "true" },
    { kind: "dali-line", key: "status", cond: "EQ", limit: "fault", message: "DALI line fault", code: "LT-301", priority: 3, system: "lighting", n: 1, dur: [40, 90], value: "fault" },
    { kind: "smoke", key: "state", cond: "EQ", limit: "prealarm", message: "Smoke pre-alarm", code: "FA-102", priority: 2, system: "fire", n: 3, dur: [2, 10], value: "prealarm" },
    { kind: "smoke", key: "state", cond: "EQ", limit: "fault", message: "Smoke detector fault", code: "FA-301", priority: 3, system: "fire", n: 4, dur: [60, 1500], value: "fault" },
    { kind: "meter", key: "pf", cond: "LO", limit: 0.9, message: "Low power factor", code: "EN-301", priority: 3, system: "energy", n: 9, dur: [10, 70], value: 0.88, hours: [11, 16] },
    { kind: "meter", key: "load", cond: "HI", limit: 90, message: "Feeder near overload", code: "EN-202", priority: 2, system: "energy", n: 6, dur: [3, 25], value: 93, hours: [10, 14] },
    { kind: "pa-zone", key: "state", cond: "EQ", limit: "fault", message: "PA zone amplifier fault", code: "PA-301", priority: 3, system: "pa", n: 2, dur: [30, 300], value: "fault" },
    { kind: "tank", key: "level", cond: "LO", limit: 20, message: "Tank low level", code: "WT-301", priority: 3, system: "water", n: 4, dur: [20, 90], value: 18.6 },
    { kind: "pump", key: "status", cond: "EQ", limit: "tripped", message: "Pump tripped", code: "WT-211", priority: 2, system: "water", n: 1, dur: [25, 50], value: "tripped" },
  ];
  const span = 30 * 86400_000;
  const add = (tpl: Tpl, devId: string, t: number) => {
    const d = reg.deviceById.get(devId)!;
    const dur = (tpl.dur[0] + rnd() * (tpl.dur[1] - tpl.dur[0])) * 60_000;
    const ackAt = t + (2 + rnd() * 25) * 60_000;
    const user = pick(users);
    const id = `${devId}.${tpl.key}:${tpl.cond}${tpl.limit !== undefined ? ":" + tpl.limit : ""}`;
    alarms.history.push({
      id, point: `${devId}.${tpl.key}`, device: devId, system: tpl.system, floor: d.floor, room: d.room, zone: d.zone, priority: tpl.priority,
      message: tpl.message, code: tpl.code, value: tpl.value, state: "ACK_ACTIVE", activeAt: t, ackAt, ackBy: user, rtnAt: t + dur, count: 1, closedAt: Math.max(t + dur, ackAt),
    });
    events.seed({ t, kind: "alarm", system: tpl.system, device: devId, priority: tpl.priority, text: `${tpl.message} · ${d.tag}` });
    events.seed({ t: ackAt, kind: "ack", user, text: "1 alarm acknowledged" });
    events.seed({ t: t + dur, kind: "rtn", system: tpl.system, device: devId, priority: tpl.priority, text: `Returned to normal: ${tpl.message} · ${d.tag}` });
  };
  for (const tpl of T) {
    const pool = devs(tpl.kind);
    if (!pool.length) continue;
    for (let i = 0; i < tpl.n; i++) {
      let t = now - span + rnd() * (span - 3600_000);
      if (tpl.hours) {
        const d = new Date(t + 5 * 3600_000);
        t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), tpl.hours[0] + Math.floor(rnd() * (tpl.hours[1] - tpl.hours[0])), Math.floor(rnd() * 60)) - 5 * 3600_000;
      }
      add(tpl, pick(pool).id, t);
    }
  }
  // WAPDA outages (load-shedding) with genset operation
  const grid = reg.deviceById.get("SITE.WAPDA.EN.GRID")!;
  for (let k = 0; k < 3; k++) {
    const t = now - (4 + k * 9 + rnd() * 3) * 86400_000;
    const dur = (35 + rnd() * 50) * 60_000;
    alarms.history.push({ id: "SITE.WAPDA.EN.GRID.status:EQ:outage", point: "SITE.WAPDA.EN.GRID.status", device: grid.id, system: "energy", floor: "SITE", priority: 1, message: "WAPDA 11 kV supply failure", code: "EN-101", value: "outage", state: "ACK_ACTIVE", activeAt: t, ackAt: t + 90_000, ackBy: "operator", rtnAt: t + dur, count: 1, closedAt: t + dur });
    events.seed({ t, kind: "alarm", system: "energy", device: grid.id, priority: 1, text: "WAPDA 11 kV supply failure · WAPDA" });
    events.seed({ t: t + 12_000, kind: "automation", system: "energy", text: "Building on standby generation" });
    events.seed({ t: t + dur, kind: "automation", system: "energy", text: "WAPDA restored — load retransferred, generators cooling down" });
  }
  // monthly fire drill
  const mcp = devs("mcp")[0];
  const drill = now - 12 * 86400_000 + 3600_000 * 3;
  alarms.history.push({ id: `${mcp.id}.state:EQ:alarm`, point: `${mcp.id}.state`, device: mcp.id, system: "fire", floor: mcp.floor, room: mcp.room, zone: mcp.zone, priority: 1, message: "FIRE — manual call point activated", code: "FA-121", value: "alarm", state: "ACK_ACTIVE", activeAt: drill, ackAt: drill + 45_000, ackBy: "supervisor", rtnAt: drill + 14 * 60_000, count: 1, closedAt: drill + 14 * 60_000 });
  events.seed({ t: drill - 60_000, kind: "system", system: "fire", user: "supervisor", text: "Monthly fire drill started (announced)" });
  events.seed({ t: drill, kind: "alarm", system: "fire", priority: 1, device: mcp.id, text: `FIRE — manual call point activated · ${mcp.tag}` });
  events.seed({ t: drill + 14 * 60_000, kind: "command", system: "fire", user: "supervisor", text: "Fire panel RESET — system normal" });
  // daily logins & routine commands
  for (let d = 29; d >= 0; d--) {
    const base = now - d * 86400_000;
    const day = new Date(base + 5 * 3600_000);
    const at = (h: number, m: number) => Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m) - 5 * 3600_000;
    if (at(7, 55) < now) events.seed({ t: at(7, 55), kind: "login", user: "operator", text: "operator signed in (morning shift)" });
    if (at(15, 58) < now) events.seed({ t: at(15, 58), kind: "login", user: "operator", text: "operator signed in (evening shift)" });
    if (at(9, 10) < now) events.seed({ t: at(9, 10), kind: "login", user: "supervisor", text: "supervisor signed in" });
    if (at(7, 0) < now) events.seed({ t: at(7, 0), kind: "system", system: "hvac", user: "scheduler", text: 'Schedule "West waiting & OPD day set point 24 °C" applied to AHU-01' });
    if (at(22, 0) < now) events.seed({ t: at(22, 0), kind: "system", system: "lighting", user: "scheduler", text: 'Schedule "Corridor night scene" started' });
    if (at(20, 0) < now) events.seed({ t: at(20, 0), kind: "command", system: "pa", user: "scheduler", text: 'PA "Visiting hours end" → PA-Z01 … PA-Z09' });
  }
  alarms.history.sort((a, b) => a.activeAt - b.activeAt);
  events.sort();
}
