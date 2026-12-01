import { useMemo } from "react";
import type { Alarm, Priority, SystemId } from "@bms/shared";
import { useLive } from "./live";

export const isUnack = (a: Alarm) => a.state === "UNACK_ACTIVE" || a.state === "UNACK_RTN";
/** active first, then returned to normal (still to acknowledge), then shelved */
const stateRank = (a: Alarm) => (a.state === "UNACK_RTN" ? 1 : a.state === "SHELVED" ? 2 : 0);
/**
 * Alarm order everywhere (summary, cards, banner): active alarms by priority, unacknowledged before
 * acknowledged within a priority, newest first; returned-to-normal alarms after them. An active P1 never
 * sorts below a P4, acknowledged or not.
 */
export const sortAlarms = (a: Alarm, b: Alarm) =>
  stateRank(a) - stateRank(b) || a.priority - b.priority || Number(!isUnack(a)) - Number(!isUnack(b)) || b.activeAt - a.activeAt;

export function useAlarmList(filter?: (a: Alarm) => boolean) {
  const alarms = useLive((s) => s.alarms);
  return useMemo(() => Object.values(alarms).filter((a) => a.state !== "SHELVED" && (!filter || filter(a))).sort(sortAlarms), [alarms, filter]);
}

export interface AlarmCounts { total: number; unack: number; byP: Record<Priority, number>; unackByP: Record<Priority, number>; top?: Alarm }
export function countAlarms(list: Alarm[]): AlarmCounts {
  const byP = { 1: 0, 2: 0, 3: 0, 4: 0 } as Record<Priority, number>;
  const unackByP = { 1: 0, 2: 0, 3: 0, 4: 0 } as Record<Priority, number>;
  let unack = 0;
  for (const a of list) {
    byP[a.priority]++;
    if (isUnack(a)) { unack++; unackByP[a.priority]++; }
  }
  return { total: list.length, unack, byP, unackByP, top: list[0] };
}
export function useAlarmCounts(system?: SystemId | "all") {
  const alarms = useLive((s) => s.alarms);
  return useMemo(() => countAlarms(Object.values(alarms).filter((a) => a.state !== "SHELVED" && (!system || system === "all" || a.system === system)).sort(sortAlarms)), [alarms, system]);
}
/** highest active priority per room (for 3D tinting) */
export function roomAlarmMap(alarms: Record<string, Alarm>, system?: SystemId) {
  const m = new Map<string, { p: Priority; unack: boolean }>();
  for (const a of Object.values(alarms)) {
    if (!a.room || a.state === "SHELVED") continue;
    if (system && a.system !== system) continue;
    const cur = m.get(a.room);
    const un = isUnack(a);
    if (!cur || a.priority < cur.p || (a.priority === cur.p && un && !cur.unack)) m.set(a.room, { p: a.priority, unack: un });
  }
  return m;
}
