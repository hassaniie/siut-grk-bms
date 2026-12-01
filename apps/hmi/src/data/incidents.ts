import { useMemo } from "react";
import { create } from "zustand";
import type { Alarm, Incident } from "@bms/shared";
import { useView } from "@/state/view";
import { isUnack, sortAlarms } from "./alarms";
import { ackAlarms, send, useLive } from "./live";

/** active before cleared, then needing acknowledgement, then priority, newest first */
export const sortIncidents = (a: Incident, b: Incident) =>
  Number(a.state !== "active") - Number(b.state !== "active") || Number(a.acked) - Number(b.acked) || a.priority - b.priority || b.openedAt - a.openedAt;

export function useIncidents() {
  const incs = useLive((s) => s.incidents);
  return useMemo(() => Object.values(incs).sort(sortIncidents), [incs]);
}

/** member alarms still to acknowledge */
export const unackedOf = (i: Incident, alarms: Record<string, Alarm>) => i.alarms.filter((id) => alarms[id] && isUnack(alarms[id]));
export const activeOf = (i: Incident, alarms: Record<string, Alarm>) =>
  i.alarms.filter((id) => alarms[id] && (alarms[id].state === "UNACK_ACTIVE" || alarms[id].state === "ACK_ACTIVE")).length;

export function ackIncident(i: Incident): number {
  const ids = unackedOf(i, useLive.getState().alarms);
  if (ids.length) ackAlarms(ids);
  return ids.length;
}
export const addIncidentNote = (id: string, text: string) => send({ t: "incNote", id, text });

/**
 * What the alarm banner shows (shared with the A / L shortcuts): the top incident that is active (P1/P2)
 * or still needs acknowledging; otherwise the highest-priority unacknowledged alarm that is in no incident.
 */
export function pickBanner(incidents: Record<string, Incident>, alarms: Record<string, Alarm>): { incident?: Incident; alarm?: Alarm } {
  const incs = Object.values(incidents).sort(sortIncidents);
  const incident = incs.find((i) => i.state === "active" && i.priority <= 2) ?? incs.find((i) => !i.acked);
  if (incident) return { incident };
  const inIncident = new Set(Object.values(incidents).flatMap((i) => i.alarms));
  const alarm = Object.values(alarms).filter((a) => a.state !== "SHELVED" && !inIncident.has(a.id)).sort(sortAlarms).find(isUnack);
  return { alarm };
}

/** which incident the Incidents tab shows, and the tab the alarm tool should open on */
export const useIncidentUi = create<{ focus: string | null; tab: "incidents" | "active" | "history" | "events" | "maintenance" | "overrides" | "kpis" | null }>(() => ({ focus: null, tab: null }));
export function openIncident(id?: string) {
  useIncidentUi.setState({ focus: id ?? null, tab: "incidents" });
  useView.getState().setTool("alarms");
}
