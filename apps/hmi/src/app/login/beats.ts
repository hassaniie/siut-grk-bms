import type { PublicSummary, SystemId } from "@bms/shared";

/** One stop of the sign-in tour: where the camera looks and what the caption says about it. */
export interface Beat {
  id: string;
  title: string;
  /** plan box [x0, y0, x1, y1] in feet (y = 0 is the front façade) and its height range in feet */
  box: [number, number, number, number];
  h: [number, number];
  /** camera azimuth (0 = from the front, +π/2 = from the east) and polar angle, radians */
  az: number;
  polar: number;
  /** breathing room around the box (1 = corners touch the frame edge) */
  margin: number;
  /** systems this stop is about (highlighted in the tour card) */
  systems: SystemId[];
  caption: (s: PublicSummary | null) => string;
}

/** time on each stop; the progress bar's CSS animation advances the tour */
export const BEAT_MS = 9000;

const n = (v: number, d = 0) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const SUPPLY: Record<PublicSummary["supply"], string> = {
  grid: "On WAPDA grid supply",
  generator: "Running on generators",
  transfer: "Transferring to generators",
  none: "No supply on the LV bus",
};
const FIRE: Record<string, string> = {
  normal: "normal",
  fire: "IN ALARM",
  fault: "reporting a fault",
  supervisory: "reporting a supervisory signal",
  disabled: "with disablements",
};

export const BEATS: Beat[] = [
  {
    id: "campus",
    title: "Gujjar Khan campus",
    box: [-40, -60, 275, 155],
    h: [0, 20],
    az: 0.5,
    polar: 0.92,
    margin: 1.03,
    systems: ["fire", "hvac", "lighting", "energy", "pa", "water"],
    caption: (s) => `${n(s?.devices ?? 1308)} field devices across two clinical floors, the roof plant and the service yard, on one live model.`,
  },
  {
    id: "entrance",
    title: "Main entrance",
    box: [0, -12, 200, 24],
    h: [0, 45],
    az: 0.22,
    polar: 1.1,
    margin: 1.04,
    systems: ["lighting", "fire", "pa"],
    caption: (s) =>
      s
        ? `Two clinical floors around double-height waiting halls. ${s.lighting.on} of ${s.lighting.total} lighting groups on, at ${s.lighting.level} % on average.`
        : "Two clinical floors around double-height waiting halls, with DALI lighting, fire detection and public address throughout.",
  },
  {
    id: "roof",
    title: "Roof plant",
    box: [0, 0, 200, 92],
    h: [29, 41],
    az: -0.62,
    polar: 0.8,
    margin: 1.06,
    systems: ["energy", "hvac", "water"],
    caption: (s) =>
      s
        ? `Solar is making ${n(s.solarKw)} kW of ${s.solarKwp} kWp. ${SUPPLY[s.supply]}, ${n(s.demandKw)} kW demand. Overhead tank at ${s.water.ohwt} %.`
        : "120 kWp of solar, two AHUs, six condensing units and the overhead water tank.",
  },
  {
    id: "dialysis",
    title: "Dialysis wing",
    box: [0, 25, 140, 100],
    h: [0, 41],
    az: 3.8,
    polar: 0.86,
    margin: 1.04,
    systems: ["hvac", "lighting", "water"],
    caption: (s) =>
      s
        ? `48 dialysis beds on the first floor. ${s.hvac.running} of ${s.hvac.total} HVAC units running, ${n(s.hvac.avgT, 1)} °C on average indoors.`
        : "48 dialysis beds on the first floor, served by the RO water plant.",
  },
  {
    id: "emergency",
    title: "Emergency department",
    box: [120, -10, 235, 110],
    h: [0, 30],
    az: 1.05,
    polar: 0.84,
    margin: 1.04,
    systems: ["fire", "pa", "lighting"],
    caption: (s) =>
      s
        ? `Fire panel ${FIRE[s.fire] ?? s.fire}. Public address ${s.pa.onAir ? "on air" : "idle"}, ready for Code Red and Code Blue paging.`
        : "Fire detection, public address and emergency lighting, around the clock.",
  },
];
