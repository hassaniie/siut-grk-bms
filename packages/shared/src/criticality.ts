import type { AlarmDef, Priority } from "./types";

/**
 * Room criticality (ISA-18.2 alarm rationalisation): the same fault matters more where it reaches patients or
 * critical equipment, so alarms there are given a higher priority per instance, with the reason recorded.
 * - patient: resuscitation, emergency, dialysis and isolation, procedure rooms, and the RO plant that feeds dialysis;
 * - equipment: imaging, IT and comms, UPS and electrical, BMS and command rooms, the laboratory and pharmacy stock.
 */
export type Criticality = "patient" | "equipment";

export const PATIENT_CRITICAL_ROOMS = [
  "GF-EMR", "GF-RES", "GF-PROC", "FF-PROC", "FF-BAY1", "FF-BAY2", "FF-BAY3", "FF-BAY4", "FF-BAY5", "FF-BAY6", "FF-ISO1", "FF-ISO2", "FF-RO",
];
export const EQUIPMENT_CRITICAL_ROOMS = [
  "GF-CT", "GF-XRAY", "GF-LITHO", "GF-TECH", "GF-IT", "GF-CCTV", "FF-IT", "FF-CCTV", "GF-UPS", "GF-ELW", "GF-ELE", "GF-ELSE", "FF-ELW", "FF-ELE",
  "RF-LV", "RF-ELE", "RF-BMS", "RF-CC", "GF-LAB", "GF-PHA",
];
const BY_ROOM = new Map<string, Criticality>([
  ...EQUIPMENT_CRITICAL_ROOMS.map((r) => [r, "equipment"] as const),
  ...PATIENT_CRITICAL_ROOMS.map((r) => [r, "patient"] as const),
]);
export const roomCriticality = (room?: string): Criticality | undefined => (room ? BY_ROOM.get(room) : undefined);
export const CRITICALITY_LABEL: Record<Criticality, string> = { patient: "Patient-critical", equipment: "Equipment-critical" };
export const CRITICALITY_NOTE: Record<Criticality, string> = {
  patient: "Faults here reach patients directly: HVAC and lighting alarms are raised one priority.",
  equipment: "Faults here stop critical equipment: HVAC alarms are raised one priority.",
};

/**
 * An alarm's priority in a room of the given criticality: one step higher than its base (never above P1), with
 * the reason kept on the definition. `only` limits the raise to one kind of room.
 */
export function raiseFor(crit: Criticality | undefined, base: Priority, only?: Criticality): Pick<AlarmDef, "priority" | "base" | "why"> {
  if (!crit || (only && crit !== only) || base === 1) return { priority: base };
  return { priority: (base - 1) as Priority, base, why: `${CRITICALITY_LABEL[crit]} room` };
}

/**
 * Clinical room conditions (F10): the band each monitored room is held to, with its own room sensor. Patient areas
 * follow typical hospital design (20–25 °C, 30–60 % RH); imaging rooms follow scanner makers' limits (18–24 °C,
 * 30–70 % RH); airborne-isolation rooms must stay at −2.5 Pa or lower against the corridor. Confirm with SIUT's
 * infection-control and biomedical teams before go-live.
 */
export type ClinicalBand = "patient" | "isolation" | "imaging";
export const CLINICAL_BANDS: Record<ClinicalBand, { label: string; temp: [number, number]; rh: [number, number]; pressurePa?: number }> = {
  patient: { label: "Patient area", temp: [20, 25], rh: [30, 60] },
  isolation: { label: "Airborne isolation", temp: [20, 25], rh: [30, 60], pressurePa: -2.5 },
  imaging: { label: "Imaging room", temp: [18, 24], rh: [30, 70] },
};
export const CLINICAL_ROOMS: Record<string, ClinicalBand> = {
  "GF-EMR": "patient", "GF-RES": "patient", "GF-PROC": "patient", "FF-PROC": "patient",
  "FF-BAY1": "patient", "FF-BAY2": "patient", "FF-BAY3": "patient", "FF-BAY4": "patient", "FF-BAY5": "patient", "FF-BAY6": "patient",
  "FF-ISO1": "isolation", "FF-ISO2": "isolation",
  "GF-CT": "imaging", "GF-XRAY": "imaging", "GF-LITHO": "imaging",
};
export const clinicalBand = (room?: string): ClinicalBand | undefined => (room ? CLINICAL_ROOMS[room] : undefined);

/** the id an alarm definition raises on a point (the gateway's alarm engine and the HMI agree on it) */
export const alarmIdOf = (pointId: string, def: Pick<AlarmDef, "cond" | "limit">) => `${pointId}:${def.cond}${def.limit !== undefined ? ":" + String(def.limit) : ""}`;
