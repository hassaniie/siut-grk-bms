// Where the HMI reads a room's temperature from, now that the HVAC plant is the one on the tender drawings: a clinical
// room's own sensor (F10), a technical room's split AC, an isolation room's CAV box, or else the return air of the AHU
// that supplies the room (one reading for its whole zone). Rooms with none of these show no temperature.
import type { FloorId, Registry } from "@bms/shared";
import { AHUS, ahuServing } from "@bms/shared";
import { tags } from "./tags";

export interface TempSource {
  /** point id of the reading */
  point: string;
  /** where it comes from */
  from: "sensor" | "split" | "cav" | "ahu";
  device: string;
}

export function roomTempSource(reg: Registry | null | undefined, room: string): TempSource | undefined {
  const devs = reg?.devicesByRoom.get(room) ?? [];
  const env = devs.find((d) => d.kind === "env");
  if (env) return { point: `${env.id}.temp`, from: "sensor", device: env.id };
  const split = devs.find((d) => d.kind === "split");
  if (split) return { point: `${split.id}.rt`, from: "split", device: split.id };
  const cav = devs.find((d) => d.kind === "cav");
  if (cav) return { point: `${cav.id}.rt`, from: "cav", device: cav.id };
  const ahu = ahuServing(room);
  if (ahu && reg?.deviceById.has(ahu.id)) return { point: `${ahu.id}.rat`, from: "ahu", device: ahu.id };
  return undefined;
}

/** the reading, or NaN when there is none or it cannot be trusted (bad quality, a unit offline) */
export function readTemp(src: TempSource | undefined): number {
  if (!src) return NaN;
  const q = tags.q(src.point);
  if (q === "bad" || q === "init") return NaN;
  if (src.from === "split" && tags.str(`${src.device}.status`) === "offline") return NaN;
  return tags.num(src.point, NaN);
}

export const roomTemp = (reg: Registry | null | undefined, room: string) => readTemp(roomTempSource(reg, room));

export type HvacMode = "cool" | "heat" | "fan" | "dry" | "off" | "fault" | "offline";
export interface RoomHvac {
  /** what the unit conditioning the room is doing */
  mode: HvacMode;
  /** the room temperature the BMS reads (NaN when there is none it can trust) and the set point the unit works to */
  t: number;
  sp: number;
  unit: string;
}

/**
 * What conditions a room and what it is doing: a technical room's split AC (its own mode; auto heats when the room is
 * below its set point), else the AHU that supplies the room (heating while its heater or the room's CAV reheat runs,
 * cooling while its coil cools, fan only while the coil idles; off or fire stop is "off"; a trip, airflow failure or
 * lost cooling is "fault"). The temperature is the room's own reading (sensor, CAV box, else return air) and the set
 * point the CAV box's or the AHU's.
 */
export function roomHvac(reg: Registry | null | undefined, room: string): RoomHvac | undefined {
  const devs = reg?.devicesByRoom.get(room) ?? [];
  const split = devs.find((d) => d.kind === "split");
  if (split) {
    const s = tags.str(`${split.id}.status`);
    const t = readTemp({ point: `${split.id}.rt`, from: "split", device: split.id });
    const sp = tags.num(`${split.id}.sp`);
    if (s === "offline") return { mode: "offline", t, sp, unit: split.id };
    if (s === "fault") return { mode: "fault", t, sp, unit: split.id };
    if (s !== "run") return { mode: "off", t, sp, unit: split.id };
    const m = tags.str(`${split.id}.mode`);
    const mode: HvacMode = m === "heat" ? "heat" : m === "fan" ? "fan" : m === "dry" ? "dry" : m === "auto" && t < sp - 0.5 ? "heat" : "cool";
    return { mode, t, sp, unit: split.id };
  }
  const ahu = ahuServing(room);
  if (!ahu || !reg?.deviceById.has(ahu.id)) return undefined;
  const id = ahu.id;
  const cav = devs.find((d) => d.kind === "cav");
  const t = readTemp(roomTempSource(reg, room));
  const sp = tags.num(`${cav ? cav.id : id}.sp`);
  const s = tags.str(`${id}.status`);
  if (s === "fault" || tags.str(`${id}.flow`) === "no-flow" || tags.str(`${id}.cool`) === "no-cooling") return { mode: "fault", t, sp, unit: id };
  if (s !== "run") return { mode: "off", t, sp, unit: id };
  if (cav && tags.num(`${cav.id}.reheat`) > 1) return { mode: "heat", t, sp, unit: cav.id };
  if (tags.num(`${id}.heater`) > 1) return { mode: "heat", t, sp, unit: id };
  return { mode: tags.str(`${id}.cool`) === "cooling" ? "cool" : "fan", t, sp, unit: id };
}

/** a floor's indoor temperature: the return air of the AHUs supplying it, and its split ACs */
export function floorTemp(reg: Registry | null | undefined, floor: FloorId): number {
  if (!reg) return NaN;
  const vals: number[] = [];
  for (const a of AHUS) if (a.rooms.some((r) => r.startsWith(`${floor}-`))) vals.push(readTemp({ point: `${a.id}.rat`, from: "ahu", device: a.id }));
  for (const d of reg.devices) if (d.kind === "split" && d.floor === floor) vals.push(readTemp({ point: `${d.id}.rt`, from: "split", device: d.id }));
  const ok = vals.filter((v) => !Number.isNaN(v));
  return ok.length ? ok.reduce((s, v) => s + v, 0) / ok.length : NaN;
}

/** HVAC units running, out of the AHUs, split ACs and exhaust fans */
export function hvacRunning(reg: Registry | null | undefined, floor?: FloorId): { on: number; total: number } {
  const units = (reg?.devicesBySystem.get("hvac") ?? []).filter((d) => (d.kind === "ahu" || d.kind === "split" || d.kind === "ef") && (!floor || d.floor === floor));
  return { on: units.filter((d) => ["run", "standby"].includes(tags.str(`${d.id}.status`))).length, total: units.length };
}
