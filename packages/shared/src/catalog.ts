// Static catalogs shared by simulator and HMI: SLD topology, HVAC plant, PA messages, C&E rules, schedules.
import type { FloorId, OnCallRoster, ShiftInfo, SystemId } from "./types";

// ---------------- Energy single-line diagram (from riser diagram SIUT/RYK/BD/01/E06) ----------------
export type SldKind = "grid" | "vcb" | "transformer" | "acb" | "busbar" | "genset" | "inverter" | "mccb" | "db" | "pfi";
export interface SldNode {
  id: string; // device id (energy devices) or virtual id
  kind: SldKind;
  label: string;
  sub?: string;
  rating?: number; // A (breakers) / kVA / kW
  x: number; // diagram coordinates (0..1000 x 0..620)
  y: number;
  meter?: string; // meter device id measuring this branch
  parent?: string; // upstream node
  bus?: "LV" | "GEN";
}

export const SLD_NODES: SldNode[] = [
  { id: "SITE.WAPDA.EN.GRID", kind: "grid", label: "WAPDA", sub: "11 kV incoming", x: 70, y: 36 },
  { id: "SITE.WAPDA.EN.VCB01", kind: "vcb", label: "RVB VCB", sub: "630 A", rating: 630, x: 70, y: 96, parent: "SITE.WAPDA.EN.GRID" },
  { id: "SITE.TX.EN.TX01", kind: "transformer", label: "TX-01", sub: "1000 kVA · 11/0.4 kV", rating: 1000, x: 70, y: 166, parent: "SITE.WAPDA.EN.VCB01" },
  { id: "RF.LV.EN.ACBI1", kind: "acb", label: "ACB-I1", sub: "1650 A TP", rating: 1650, x: 70, y: 236, parent: "SITE.TX.EN.TX01", meter: "RF.LV.EN.EMI1" },
  { id: "SITE.GEN.EN.GEN1", kind: "genset", label: "GEN-1", sub: "500 kVA prime", rating: 500, x: 300, y: 36 },
  { id: "SITE.GEN.EN.GEN2", kind: "genset", label: "GEN-2", sub: "500 kVA prime", rating: 500, x: 430, y: 36 },
  { id: "SITE.GEN.EN.ACBG1", kind: "acb", label: "ACB-G1", sub: "800 A", rating: 800, x: 300, y: 104, parent: "SITE.GEN.EN.GEN1", meter: "SITE.GEN.EN.EMG1" },
  { id: "SITE.GEN.EN.ACBG2", kind: "acb", label: "ACB-G2", sub: "800 A", rating: 800, x: 430, y: 104, parent: "SITE.GEN.EN.GEN2", meter: "SITE.GEN.EN.EMG2" },
  { id: "SITE.GEN.EN.BUSG", kind: "busbar", label: "SYNCH BUS", sub: "400 V", x: 365, y: 160, bus: "GEN" },
  { id: "RF.LV.EN.ACBI2", kind: "acb", label: "ACB-I2", sub: "1650 A TP", rating: 1650, x: 365, y: 236, parent: "SITE.GEN.EN.BUSG", meter: "RF.LV.EN.EMI2" },
  { id: "RF.LV.EN.INV1", kind: "inverter", label: "INV-1", sub: "SolaX 60 kW", rating: 60, x: 840, y: 36 },
  { id: "RF.LV.EN.INV2", kind: "inverter", label: "INV-2", sub: "SolaX 60 kW", rating: 60, x: 930, y: 36 },
  { id: "RF.LV.EN.MCCBPV", kind: "mccb", label: "PV IN", sub: "150 A", rating: 150, x: 885, y: 150, meter: "RF.LV.EN.EMPV" },
  { id: "RF.LV.EN.BUSLV", kind: "busbar", label: "LV MAIN BUS", sub: "400 V · 50 Hz", x: 520, y: 300, bus: "LV" },
  // outgoing feeders
  { id: "RF.LV.EN.F01", kind: "mccb", label: "SMDB-GF-LS", sub: "200 A", rating: 200, x: 70, y: 372, meter: "RF.LV.EN.EMF01", bus: "LV" },
  { id: "RF.LV.EN.F02", kind: "mccb", label: "SMDB-GF-RS", sub: "200 A", rating: 200, x: 145, y: 372, meter: "RF.LV.EN.EMF02", bus: "LV" },
  { id: "RF.LV.EN.F03", kind: "mccb", label: "SMDB-FF-LS", sub: "200 A", rating: 200, x: 220, y: 372, meter: "RF.LV.EN.EMF03", bus: "LV" },
  { id: "RF.LV.EN.F04", kind: "mccb", label: "SMDB-FF-RS", sub: "150 A", rating: 150, x: 295, y: 372, meter: "RF.LV.EN.EMF04", bus: "LV" },
  { id: "RF.LV.EN.F05", kind: "mccb", label: "SMDUB-GF", sub: "63 A · UPS", rating: 63, x: 370, y: 372, meter: "RF.LV.EN.EMF05", bus: "LV" },
  { id: "RF.LV.EN.F06", kind: "mccb", label: "SMDUB-FF", sub: "63 A · UPS", rating: 63, x: 445, y: 372, meter: "RF.LV.EN.EMF06", bus: "LV" },
  // AC panels as on the riser and their single-line diagram (E07(B)): ACP-01 on the ground floor, ACP-02 on the first
  // floor, ACP-03 on the roof beside the LV panel
  { id: "RF.LV.EN.F07", kind: "mccb", label: "ACP-01", sub: "150 A · AHU-01, GF fans", rating: 150, x: 520, y: 372, meter: "RF.LV.EN.EMF07", bus: "LV" },
  { id: "RF.LV.EN.F08", kind: "mccb", label: "ACP-02", sub: "250 A · AHU-02/03, FF fans", rating: 250, x: 595, y: 372, meter: "RF.LV.EN.EMF08", bus: "LV" },
  { id: "RF.LV.EN.F09", kind: "mccb", label: "ACP-03", sub: "350 A · AHU-04/05, roof fans", rating: 350, x: 670, y: 372, meter: "RF.LV.EN.EMF09", bus: "LV" },
  { id: "RF.LV.EN.F10", kind: "mccb", label: "LFT-01", sub: "63 A · Lift 1", rating: 63, x: 745, y: 372, meter: "RF.LV.EN.EMF10", bus: "LV" },
  { id: "RF.LV.EN.F11", kind: "mccb", label: "LFT-02", sub: "63 A · Lift 2", rating: 63, x: 805, y: 372, meter: "RF.LV.EN.EMF11", bus: "LV" },
  { id: "RF.LV.EN.F12", kind: "mccb", label: "DB-PUMP", sub: "50 A · Water", rating: 50, x: 865, y: 372, meter: "RF.LV.EN.EMF12", bus: "LV" },
  { id: "RF.LV.EN.PFI", kind: "pfi", label: "PFI BANK", sub: "500 kVAr · 10×50", rating: 500, x: 940, y: 372, bus: "LV" },
];

/** Sub distribution boards (level 3 drill-down) */
export interface SubDb { id: string; label: string; feeder: string; rating: number; room?: string; desc: string }
export const SUB_DBS: SubDb[] = [
  { id: "GF.ELW.EN.LPDBGFLS", label: "LPDB-GF-LS", feeder: "RF.LV.EN.F01", rating: 100, room: "GF-ELW", desc: "GF west lighting & power" },
  { id: "GF.LAB.EN.LPDBLAB", label: "LPDB-LAB", feeder: "RF.LV.EN.F01", rating: 63, room: "GF-LAB", desc: "Laboratory analysers" },
  { id: "GF.PHA.EN.LPDBPHA", label: "LPDB-PHARMA", feeder: "RF.LV.EN.F01", rating: 40, room: "GF-PHA", desc: "Pharmacy & cold chain" },
  { id: "GF.ELW.EN.DBEXT", label: "DB-EXT", feeder: "RF.LV.EN.F01", rating: 40, room: "GF-ELW", desc: "External lighting" },
  { id: "GF.ELE.EN.LPDBGFRS", label: "LPDB-GF-RS", feeder: "RF.LV.EN.F02", rating: 100, room: "GF-ELE", desc: "GF east lighting & power" },
  { id: "GF.CTCR.EN.LPDBCT", label: "LPDB-CT", feeder: "RF.LV.EN.F02", rating: 160, room: "GF-CTCR", desc: "CT scanner" },
  { id: "GF.LTCR.EN.LPDBLITHO", label: "LPDB-LITHO", feeder: "RF.LV.EN.F02", rating: 63, room: "GF-LTCR", desc: "Lithotripter" },
  { id: "GF.XRCR.EN.LPDBXRAY", label: "LPDB-XRAY", feeder: "RF.LV.EN.F02", rating: 100, room: "GF-XRCR", desc: "X-ray generator" },
  { id: "FF.ELW.EN.LPDBFFLS", label: "LPDB-FF-LS", feeder: "RF.LV.EN.F03", rating: 100, room: "FF-ELW", desc: "FF west lighting & power" },
  { id: "FF.BAY1.EN.LPDBBED1", label: "LPDB-FF-BED1", feeder: "RF.LV.EN.F03", rating: 63, room: "FF-BAY1", desc: "Dialysis bays 1–2" },
  { id: "FF.RO.EN.LPDBRO", label: "LPDB-RO", feeder: "RF.LV.EN.F03", rating: 40, room: "FF-RO", desc: "RO water plant" },
  { id: "FF.ELE.EN.LPDBFFRS", label: "LPDB-FF-RS", feeder: "RF.LV.EN.F04", rating: 63, room: "FF-ELE", desc: "FF east lighting & power" },
  { id: "FF.BAY3.EN.LPDBBED2", label: "LPDB-FF-BED2", feeder: "RF.LV.EN.F04", rating: 63, room: "FF-BAY3", desc: "Dialysis bays 3–4" },
  { id: "FF.BAY5.EN.LPDBBED3", label: "LPDB-FF-BED3", feeder: "RF.LV.EN.F04", rating: 63, room: "FF-BAY5", desc: "Dialysis bays 5–6 & isolation" },
  { id: "FF.PROC.EN.DBPR", label: "DB-PR", feeder: "RF.LV.EN.F04", rating: 40, room: "FF-PROC", desc: "Procedure room" },
];

// ---------------- HVAC plant (tender drawings) ----------------
// The HVAC equipment schedule (H003) gives the tags, served areas and design airflows. The AC panel schedules (SLD
// E07(B)) and the riser give the condensing units, AHU-03's heater and the feeds, and the ceiling and roof plans place
// the units. The rooms each AHU supplies follow the zone outlines drawn from the ducting plans (H006/H007), which we do
// not hold: correct the room lists here once they are available.
export interface AhuDef {
  id: string;
  tag: string;
  /** the plant room it stands in */
  room: string;
  floor: FloorId;
  /** the area it serves, as the HVAC schedule words it */
  area: string;
  /** design supply airflow, CFM */
  cfm: number;
  /** supply fan motor at full speed, kW */
  fanKw: number;
  /** nominal DX cooling, kW */
  coolKw: number;
  /** electric heater, kW (AHU-03, radiology) */
  heaterKw?: number;
  /** the AC panel feeder that supplies it */
  feeder: string;
  /** its condensing units, duty first */
  cus: string[];
  /** the rooms it supplies with air */
  rooms: string[];
  /** the fire zones those rooms are in */
  zones: string[];
}
export const AHUS: AhuDef[] = [
  {
    id: "GF.AHU1.HV.AHU01", tag: "AHU-01", room: "GF-AHU1", floor: "GF", area: "Left side waiting area and associated areas", cfm: 8750, fanKw: 4.4, coolKw: 77, feeder: "RF.LV.EN.F07", cus: ["RF.DKW.HV.CU01"],
    rooms: ["GF-LOB", "GF-WTW", "GF-BLD", "GF-ASM", "GF-PHL", "GF-US", "GF-OPD1", "GF-OPD2", "GF-OPD3", "GF-OPD4", "GF-LAB", "GF-PHA", "GF-REP", "GF-OFF1", "GF-OFF2", "GF-COR1", "GF-COR2", "GF-COR3", "GF-COR4"],
    zones: ["GF-W", "GF-C"],
  },
  {
    id: "GF.AHU2.HV.AHU02", tag: "AHU-02", room: "GF-AHU2", floor: "GF", area: "Right side waiting area and associated areas", cfm: 8991, fanKw: 4.5, coolKw: 79, feeder: "RF.LV.EN.F08", cus: ["RF.DKW.HV.CU02"],
    rooms: ["GF-WTE", "GF-EHL", "GF-EMR", "GF-RES", "GF-TRI", "GF-PROC", "GF-DOC", "GF-CLU", "GF-DTU", "GF-SEC", "GF-COR5", "GF-COR6"],
    zones: ["GF-C", "GF-E"],
  },
  {
    id: "GF.AHU2.HV.AHU03", tag: "AHU-03", room: "GF-AHU2", floor: "GF", area: "Radiology department", cfm: 6518, fanKw: 3.3, coolKw: 57, heaterKw: 12, feeder: "RF.LV.EN.F08", cus: ["RF.DKW.HV.CU03A", "RF.DKW.HV.CU03B"],
    rooms: ["GF-CT", "GF-CTCR", "GF-LITHO", "GF-LTCR", "GF-XRAY", "GF-XRCR"],
    zones: ["GF-C", "GF-E"],
  },
  {
    id: "RF.AHU3.HV.AHU04", tag: "AHU-04", room: "RF-AHU3", floor: "RF", area: "Left side waiting areas, dialysis rooms (2)", cfm: 10058, fanKw: 5, coolKw: 88, feeder: "RF.LV.EN.F09", cus: ["RF.DKW.HV.CU04"],
    rooms: ["FF-WTW", "FF-REC", "FF-DOC", "FF-PHL", "FF-ASM", "FF-PROC", "FF-DDW", "FF-CDS", "FF-SOL", "FF-LIN", "FF-BAY1", "FF-BAY2", "FF-STB", "FF-COR1", "FF-COR2", "FF-COR3"],
    zones: ["FF-W", "FF-C"],
  },
  {
    id: "RF.AHU3.HV.AHU05", tag: "AHU-05", room: "RF-AHU3", floor: "RF", area: "Isolation rooms, dialysis rooms (3), corridor", cfm: 12822, fanKw: 6.4, coolKw: 113, feeder: "RF.LV.EN.F09", cus: ["RF.DKW.HV.CU05"],
    rooms: ["FF-BAY3", "FF-BAY4", "FF-BAY5", "FF-BAY6", "FF-ISO1", "FF-ISO2", "FF-SBE", "FF-LNG", "FF-DTU", "FF-CLU", "FF-STO", "FF-COR4", "FF-COR5"],
    zones: ["FF-C", "FF-E"],
  },
];
export const AHU_BY_ID: Record<string, AhuDef> = Object.fromEntries(AHUS.map((a) => [a.id, a]));
/** the AHU that supplies a room with air, if any */
export const ahuServing = (room?: string): AhuDef | undefined => (room ? AHUS.find((a) => a.rooms.includes(room)) : undefined);
export const AHU_ZONES: Record<string, string[]> = Object.fromEntries(AHUS.map((a) => [a.id, a.zones]));

/** air-cooled condensing units on the roof deck, one per AHU and a standby for AHU-03 */
export interface CuDef { id: string; tag: string; ahu: string; standby?: boolean }
export const CONDENSING_UNITS: CuDef[] = [
  { id: "RF.DKW.HV.CU01", tag: "CU-01", ahu: "GF.AHU1.HV.AHU01" },
  { id: "RF.DKW.HV.CU02", tag: "CU-02", ahu: "GF.AHU2.HV.AHU02" },
  { id: "RF.DKW.HV.CU03A", tag: "CU-03A", ahu: "GF.AHU2.HV.AHU03" },
  { id: "RF.DKW.HV.CU03B", tag: "CU-03B", ahu: "GF.AHU2.HV.AHU03", standby: true },
  { id: "RF.DKW.HV.CU04", tag: "CU-04", ahu: "RF.AHU3.HV.AHU04" },
  { id: "RF.DKW.HV.CU05", tag: "CU-05", ahu: "RF.AHU3.HV.AHU05" },
];

/** exhaust fans (H003): inline centrifugal fans for toilets and dirty areas, wall axial fans for plant rooms */
export interface EfDef { id: string; tag: string; room: string; area: string; cfm: number; type: "inline" | "axial"; serves: string[]; isolation?: boolean; interlock?: string }
export const EXHAUST_FANS: EfDef[] = [
  { id: "GF.MST.HV.EF01", tag: "EF-01", room: "GF-MST", area: "Staff toilets, ground floor", cfm: 626, type: "inline", serves: ["GF-FST", "GF-MST"] },
  { id: "GF.PTL.HV.EF02", tag: "EF-02", room: "GF-PTL", area: "Public toilets, ground floor", cfm: 684, type: "inline", serves: ["GF-FPT", "GF-MPT", "GF-PTL"] },
  { id: "GF.DTU.HV.EF03", tag: "EF-03", room: "GF-DTU", area: "Emergency patient toilet, dirty utility, triage", cfm: 555, type: "inline", serves: ["GF-DTU", "GF-TRI"] },
  { id: "FF.DDW.HV.EF04", tag: "EF-04", room: "FF-DDW", area: "Laboratory, waiting areas, dialyzer wash", cfm: 933, type: "inline", serves: ["FF-DDW", "FF-WTW"] },
  { id: "FF.MPT.HV.EF05", tag: "EF-05", room: "FF-MPT", area: "Patient toilets, first floor", cfm: 732, type: "inline", serves: ["FF-FPT", "FF-MPT"] },
  { id: "FF.STW.HV.EF06", tag: "EF-06", room: "FF-STW", area: "Staff toilets, dirty utility, first floor", cfm: 795, type: "inline", serves: ["FF-STW", "FF-STE", "FF-DTU"] },
  // the schedule interlocks the isolation exhaust with AHU-05, which supplies the isolation rooms
  { id: "FF.ISO1.HV.EF07", tag: "EF-07", room: "FF-ISO1", area: "Isolation rooms and isolation toilet", cfm: 647, type: "inline", serves: ["FF-ISO1", "FF-ISO2"], isolation: true, interlock: "RF.AHU3.HV.AHU05" },
  { id: "GF.WTE.HV.EF08", tag: "EF-08", room: "GF-WTE", area: "Right side waiting area, ground floor", cfm: 426, type: "inline", serves: ["GF-WTE"] },
  { id: "GF.AHU1.HV.EF09", tag: "EF-09", room: "GF-AHU1", area: "Ground floor AHU room (AHU-01)", cfm: 310, type: "axial", serves: ["GF-AHU1"] },
  { id: "GF.AHU2.HV.EF10", tag: "EF-10", room: "GF-AHU2", area: "Ground floor AHU room (AHU-02, AHU-03)", cfm: 480, type: "axial", serves: ["GF-AHU2"] },
  { id: "FF.RO.HV.EF11", tag: "EF-11", room: "FF-RO", area: "RO plant room", cfm: 1290, type: "axial", serves: ["FF-RO"] },
  { id: "RF.AHU3.HV.EF12", tag: "EF-12", room: "RF-AHU3", area: "Roof AHU room (AHU-04, AHU-05)", cfm: 725, type: "axial", serves: ["RF-AHU3"] },
  // the schedule's "roof MV room" is not on the roof plan we hold: placed in the roof electrical room until confirmed
  { id: "RF.ELE.HV.EF13", tag: "EF-13", room: "RF-ELE", area: "Roof MV room (as scheduled)", cfm: 1845, type: "axial", serves: ["RF-ELE"] },
  { id: "RF.LV.HV.EF14", tag: "EF-14", room: "RF-LV", area: "Roof LV room", cfm: 750, type: "axial", serves: ["RF-LV"] },
];

/** wall-mounted split ACs (H003) cooling the technical rooms around the clock */
export interface SplitDef { id: string; tag: string; room: string; area: string; capKw: number }
export const SPLIT_ACS: SplitDef[] = [
  { id: "GF.ELW.HV.AC01", tag: "AC-01", room: "GF-ELW", area: "Left electrical room", capKw: 3.5 },
  { id: "GF.CCTV.HV.AC02", tag: "AC-02", room: "GF-CCTV", area: "CCTV room", capKw: 2.6 },
  { id: "GF.IT.HV.AC03", tag: "AC-03", room: "GF-IT", area: "IT room", capKw: 3.5 },
  { id: "GF.TECH.HV.AC04", tag: "AC-04", room: "GF-TECH", area: "Technical room", capKw: 2.6 },
  { id: "GF.UPS.HV.AC05", tag: "AC-05", room: "GF-UPS", area: "UPS room", capKw: 3.5 },
  { id: "GF.ELSE.HV.AC06", tag: "AC-06", room: "GF-ELSE", area: "Right electrical room", capKw: 3.5 },
  { id: "FF.ELW.HV.AC07", tag: "AC-07", room: "FF-ELW", area: "Left electrical room", capKw: 3.5 },
  { id: "FF.CCTV.HV.AC08", tag: "AC-08", room: "FF-CCTV", area: "CCTV room", capKw: 2.6 },
  { id: "FF.IT.HV.AC09", tag: "AC-09", room: "FF-IT", area: "IT room", capKw: 3.5 },
  { id: "FF.ELE.HV.AC10", tag: "AC-10", room: "FF-ELE", area: "Right electrical room", capKw: 2.6 },
  { id: "RF.BMS.HV.AC11", tag: "AC-11", room: "RF-BMS", area: "BMS room", capKw: 3.5 },
];

/** constant-volume boxes with reheat for the airborne-isolation rooms, fed from AHU-05 */
export interface CavDef { id: string; tag: string; room: string; area: string; cfm: number; ahu: string }
export const CAV_BOXES: CavDef[] = [
  { id: "FF.ISO1.HV.CAV01", tag: "CAV-01", room: "FF-ISO1", area: "Isolation room 1", cfm: 450, ahu: "RF.AHU3.HV.AHU05" },
  { id: "FF.ISO2.HV.CAV02", tag: "CAV-02", room: "FF-ISO2", area: "Isolation room 2", cfm: 450, ahu: "RF.AHU3.HV.AHU05" },
];

export const CONTRACT_DEMAND_KW = 750; // sanctioned load for MDI percentage
/** the maximum demand the hospital aims to keep under each month (MDI is billed on the month's peak 15-min demand) */
export const MDI_TARGET_KW = 520;
/** genset fuel model for autonomy figures: day-tank size and diesel use (idle + per kW of load), set at commissioning */
export const GENSET_FUEL = { tankL: 1200, idleLph: 14, perKwLph: 0.24 };
export const TARIFF_PKR_PER_KWH = { peak: 58.9, offPeak: 52.6 }; // indicative commercial tariff
export const PEAK_HOURS = [17, 22]; // 5 pm – 10 pm

// ---------------- Public address ----------------
export interface PaMessage { id: string; title: string; text: string; seconds: number; kind: "emergency" | "alert" | "routine"; tone: "evac" | "alert" | "chime" }
export const PA_MESSAGES: PaMessage[] = [
  { id: "code-red", title: "Code Red — Evacuate", text: "Code Red. A fire has been detected in {zone}. Please evacuate using the nearest exit. Do not use the lifts.", seconds: 22, kind: "emergency", tone: "evac" },
  { id: "code-red-alert", title: "Code Red — Standby", text: "Attention please. A fire alarm is being investigated in {zone}. Staff, prepare to evacuate patients if instructed.", seconds: 18, kind: "alert", tone: "alert" },
  { id: "all-clear", title: "All Clear", text: "All clear. The emergency is over. Please resume normal duties.", seconds: 10, kind: "alert", tone: "chime" },
  { id: "code-blue", title: "Code Blue — Medical", text: "Code Blue, {zone}. Resuscitation team, please respond immediately.", seconds: 12, kind: "emergency", tone: "alert" },
  { id: "code-pink", title: "Code Pink — Child", text: "Code Pink. Child security alert. All staff, monitor exits and stairwells.", seconds: 14, kind: "emergency", tone: "alert" },
  { id: "code-black", title: "Code Black — Security", text: "Code Black. A security threat has been reported. Follow lockdown procedures.", seconds: 14, kind: "emergency", tone: "alert" },
  { id: "dialysis-shift", title: "Dialysis shift call", text: "The next dialysis shift is about to begin. Patients, please proceed to the first floor reception.", seconds: 12, kind: "routine", tone: "chime" },
  { id: "visiting-open", title: "Visiting hours open", text: "Visiting hours are now open. Please keep noise to a minimum in patient areas.", seconds: 9, kind: "routine", tone: "chime" },
  { id: "visiting-end", title: "Visiting hours end", text: "Visiting hours have ended. Visitors, kindly proceed to the exits. Thank you.", seconds: 10, kind: "routine", tone: "chime" },
  { id: "smoke-free", title: "Smoke-free premises", text: "SIUT is a smoke-free hospital. Smoking is not permitted anywhere on the premises.", seconds: 8, kind: "routine", tone: "chime" },
  { id: "ambulance-bay", title: "Clear ambulance bay", text: "Attention drivers. Please keep the ambulance bay at the emergency entrance clear at all times.", seconds: 9, kind: "routine", tone: "chime" },
  { id: "pa-test", title: "System test", text: "This is a test of the public address system. No action is required.", seconds: 7, kind: "routine", tone: "chime" },
];

export const PA_ZONES: { id: string; label: string; zone: string }[] = [
  { id: "PA-Z01", label: "GF West — Lobby & OPD", zone: "GF-W" },
  { id: "PA-Z02", label: "GF Centre — Imaging & Pharmacy", zone: "GF-C" },
  { id: "PA-Z03", label: "GF East — Emergency", zone: "GF-E" },
  { id: "PA-Z04", label: "FF West — Dialysis Support", zone: "FF-W" },
  { id: "PA-Z05", label: "FF Centre — Bays 1–4", zone: "FF-C" },
  { id: "PA-Z06", label: "FF East — Bays 5–6 & Isolation", zone: "FF-E" },
  { id: "PA-Z07", label: "Roof Plant", zone: "RF" },
  { id: "PA-Z08", label: "Support Block", zone: "SITE" },
  { id: "PA-Z09", label: "Forecourt & Parking", zone: "OUT" },
];

// ---------------- Cause & effect (inter-system automation) ----------------
export interface CERule { id: string; title: string; trigger: string; actions: { system: SystemId | "lift" | "access"; label: string }[] }
export const CE_RULES: CERule[] = [
  {
    id: "CE-01",
    title: "Fire alarm — building response",
    trigger: "Any fire detector or manual call point in alarm",
    actions: [
      // the tender drawings wire the fire panel to an emergency-shutdown input on every AC panel incomer
      { system: "hvac", label: "Stop all AHUs and exhaust fans (fire interlock)" },
      { system: "hvac", label: "Switch off split ACs in the fire zone" },
      { system: "pa", label: "Broadcast Code Red evacuation to the fire zone" },
      { system: "pa", label: "Broadcast Code Red standby to adjacent zones" },
      { system: "lighting", label: "Escape lighting to 100 % on the fire floor" },
      { system: "lift", label: "Recall lifts to ground floor (fire service mode)" },
      { system: "access", label: "Release access-controlled doors on escape routes" },
    ],
  },
  {
    id: "CE-02",
    title: "WAPDA failure — standby power",
    trigger: "Loss of 11 kV supply or ACB-I1 trip",
    actions: [
      { system: "energy", label: "Open ACB-I1 (transformer incomer)" },
      { system: "energy", label: "Start GEN-1 and GEN-2, synchronise on synch bus" },
      { system: "energy", label: "Close ACB-I2 (generator incomer) — electrically interlocked" },
    ],
  },
  {
    id: "CE-03",
    title: "Tank low-low — dry-run protection",
    trigger: "Underground tank below 10 %",
    actions: [
      { system: "water", label: "Inhibit transfer pumps P-01 / P-02" },
      { system: "water", label: "Open municipal inlet valve V-01" },
    ],
  },
];

export const ADJACENT_ZONES: Record<string, string[]> = {
  "GF-W": ["GF-C", "FF-W"],
  "GF-C": ["GF-W", "GF-E", "FF-C"],
  "GF-E": ["GF-C", "FF-E"],
  "FF-W": ["FF-C", "GF-W"],
  "FF-C": ["FF-W", "FF-E", "GF-C"],
  "FF-E": ["FF-C", "GF-E"],
  RF: ["FF-C"],
  SITE: [],
};

/** CE-03: the underground tanks, the transfer pumps they feed, and the municipal inlet that refills them */
export const CE_WATER = {
  tanks: ["SITE.WH1.WT.UGT1", "SITE.WH2.WT.UGT2"],
  pumps: ["SITE.PMP.WT.P01", "SITE.PMP.WT.P02"],
  inlet: "SITE.PMP.WT.V01",
  /** both tanks below this start the response; either back above recoverPct ends it */
  lowPct: 10,
  recoverPct: 15,
};

// ---------------- Default schedules (shared calendar) ----------------
export interface ScheduleItem { id: string; system: SystemId; title: string; days: number[]; time: string; end?: string; action: string; target: string; enabled: boolean }
export const DEFAULT_SCHEDULES: ScheduleItem[] = [
  // the AHUs run around the clock (they carry the fresh air); AHU-01 (west waiting areas, OPD) sets back at night.
  // AHU-02 also serves the Emergency department, which stays in its clinical band day and night
  { id: "S-HV-01", system: "hvac", title: "West waiting & OPD night setback 26 °C", days: [0, 1, 2, 3, 4, 5, 6], time: "21:00", action: "sp:26", target: "dev:GF.AHU1.HV.AHU01", enabled: true },
  { id: "S-HV-02", system: "hvac", title: "West waiting & OPD day set point 24 °C", days: [0, 1, 2, 3, 4, 5, 6], time: "07:00", action: "sp:24", target: "dev:GF.AHU1.HV.AHU01", enabled: true },
  { id: "S-LT-01", system: "lighting", title: "Corridor night scene", days: [0, 1, 2, 3, 4, 5, 6], time: "22:00", end: "06:00", action: "scene:night", target: "type:circulation", enabled: true },
  { id: "S-LT-02", system: "lighting", title: "Exterior lighting (astronomical)", days: [0, 1, 2, 3, 4, 5, 6], time: "sunset", end: "sunrise", action: "on", target: "ext:all", enabled: true },
  { id: "S-PA-01", system: "pa", title: "Dialysis morning shift call", days: [1, 2, 3, 4, 5, 6], time: "07:45", action: "msg:dialysis-shift", target: "pa:PA-Z04,PA-Z05,PA-Z06", enabled: true },
  { id: "S-PA-02", system: "pa", title: "Dialysis afternoon shift call", days: [1, 2, 3, 4, 5, 6], time: "13:15", action: "msg:dialysis-shift", target: "pa:PA-Z04,PA-Z05,PA-Z06", enabled: true },
  { id: "S-PA-03", system: "pa", title: "Visiting hours end", days: [0, 1, 2, 3, 4, 5, 6], time: "20:00", action: "msg:visiting-end", target: "pa:all", enabled: true },
  { id: "S-PA-04", system: "pa", title: "Weekly PA test", days: [5], time: "10:00", action: "msg:pa-test", target: "pa:all", enabled: true },
];

/** F7: maintenance teams a work order goes to, and how soon each priority should be done */
export const WO_TEAMS = ["HVAC", "Electrical", "Plumbing", "Fire & life safety", "ELV & comms", "Biomedical", "Facilities"] as const;
export const WO_DUE_HOURS: Record<1 | 2 | 3 | 4, number> = { 1: 4, 2: 24, 3: 72, 4: 168 };
/** the team that fixes a device: by system, with the dialysis RO plant going to biomedical engineering */
export function woTeamFor(system: string, kind?: string): string {
  if (kind === "ro") return "Biomedical";
  if (kind === "env" || kind === "dp") return "HVAC";
  return ({ fire: "Fire & life safety", hvac: "HVAC", lighting: "Electrical", energy: "Electrical", pa: "ELV & comms", water: "Plumbing", site: "Facilities" } as Record<string, string>)[system] ?? "Facilities";
}

/** F6: the three nursing-style shifts the control room works, in Pakistan time (UTC+5, no daylight saving) */
export const SHIFTS = [
  { id: "N", label: "Night", startH: 0, endH: 8 },
  { id: "M", label: "Morning", startH: 8, endH: 16 },
  { id: "E", label: "Evening", startH: 16, endH: 24 },
] as const;
const PKT_MS = 5 * 3600_000;
/** the shift a moment falls in */
export function shiftAt(t: number): ShiftInfo {
  const local = t + PKT_MS;
  const day0 = Math.floor(local / 86400_000) * 86400_000;
  const h = (local - day0) / 3600_000;
  const s = SHIFTS.find((x) => h >= x.startH && h < x.endH) ?? SHIFTS[0];
  return { key: `${new Date(day0).toISOString().slice(0, 10)}-${s.id}`, id: s.id, label: s.label, from: day0 + s.startH * 3600_000 - PKT_MS, to: day0 + s.endH * 3600_000 - PKT_MS };
}
/** the shift before this one */
export const previousShift = (s: ShiftInfo) => shiftAt(s.from - 1);

/**
 * F5: minutes an incident may stay unacknowledged before each escalation level is called, by priority. P3 and P4
 * stay with the control room. The site confirms these with its emergency plan.
 */
export const ESCALATION_MIN: Record<1 | 2 | 3 | 4, number[]> = { 1: [2, 5, 10], 2: [10, 30], 3: [], 4: [] };
/** an example on-call roster: fictional people, example.org addresses and placeholder numbers that cannot be dialled */
export const EXAMPLE_ROSTER = {
  example: true,
  people: [
    { id: "duty-m", name: "M. Aslam", role: "Duty engineer (morning)", team: "BMS", phone: "+92 3XX XXX X101", email: "duty.morning@example.org", channels: ["sms", "whatsapp"] },
    { id: "duty-e", name: "S. Raza", role: "Duty engineer (evening)", team: "BMS", phone: "+92 3XX XXX X102", email: "duty.evening@example.org", channels: ["sms", "whatsapp"] },
    { id: "duty-n", name: "K. Bibi", role: "Duty engineer (night)", team: "BMS", phone: "+92 3XX XXX X103", email: "duty.night@example.org", channels: ["sms", "whatsapp"] },
    { id: "lead-fire", name: "R. Iqbal", role: "Fire & life safety lead", team: "Fire & life safety", phone: "+92 3XX XXX X201", email: "fire.lead@example.org", channels: ["sms", "whatsapp"] },
    { id: "lead-hvac", name: "A. Hussain", role: "HVAC lead", team: "HVAC", phone: "+92 3XX XXX X202", email: "hvac.lead@example.org", channels: ["sms", "whatsapp"] },
    { id: "lead-elec", name: "T. Mehmood", role: "Electrical lead", team: "Electrical", phone: "+92 3XX XXX X203", email: "electrical.lead@example.org", channels: ["sms", "whatsapp"] },
    { id: "lead-plumb", name: "N. Akhtar", role: "Plumbing lead", team: "Plumbing", phone: "+92 3XX XXX X204", email: "plumbing.lead@example.org", channels: ["sms"] },
    { id: "lead-elv", name: "F. Siddiqui", role: "ELV & comms lead", team: "ELV & comms", phone: "+92 3XX XXX X205", email: "elv.lead@example.org", channels: ["sms", "email"] },
    { id: "lead-bio", name: "H. Qureshi", role: "Biomedical engineer", team: "Biomedical", phone: "+92 3XX XXX X206", email: "biomedical@example.org", channels: ["sms", "whatsapp"] },
    { id: "lead-fac", name: "Z. Malik", role: "Facilities supervisor", team: "Facilities", phone: "+92 3XX XXX X207", email: "facilities.supervisor@example.org", channels: ["sms"] },
    { id: "mgr-fac", name: "U. Farooq", role: "Facilities manager", team: "Management", phone: "+92 3XX XXX X301", email: "facilities.manager@example.org", channels: ["sms", "email"] },
  ],
  duty: { M: "duty-m", E: "duty-e", N: "duty-n" },
  leads: { "Fire & life safety": "lead-fire", HVAC: "lead-hvac", Electrical: "lead-elec", Plumbing: "lead-plumb", "ELV & comms": "lead-elv", Biomedical: "lead-bio", Facilities: "lead-fac" },
  manager: "mgr-fac",
} satisfies OnCallRoster;

/**
 * S10: the automatic transfer controller's timers (CE-02). They are the ATS controller's own settings: once it is
 * connected, its timer registers are read into the ATS points and these values only seed the simulator.
 * Site practice keeps the load on generator a few minutes after WAPDA returns (5–30 min) so a flickering supply does
 * not bounce the hospital between sources, and lets an unloaded genset cool down before it stops. The demo shortens
 * both so an outage scenario finishes in a few minutes.
 */
export interface AtsTimers {
  /** supply lost this long before the incomer opens and the gensets are started */
  detectS: number;
  /** wait this long at most for every genset to synchronise before closing on the ones ready */
  startMaxS: number;
  /** generator incomer closes this long after the genset breakers */
  closeS: number;
  /** WAPDA must stay healthy this long before the load goes back to it */
  retransferS: number;
  /** open-transition (dead) time between the generator incomer opening and the transformer incomer closing */
  neutralS: number;
  /** a genset runs unloaded this long before it stops */
  cooldownS: number;
}
export const ATS_TIMERS: { site: AtsTimers; demo: AtsTimers } = {
  site: { detectS: 2, startMaxS: 15, closeS: 1.2, retransferS: 300, neutralS: 1.5, cooldownS: 300 },
  demo: { detectS: 2, startMaxS: 15, closeS: 1.2, retransferS: 15, neutralS: 1.5, cooldownS: 45 },
};

export const SCENARIOS: { id: string; title: string; description: string; system: SystemId | "site" }[] = [
  { id: "fire-emergency", title: "Fire in Emergency (GF)", description: "Smoke rises in the Emergency department, a second detector confirms, a call point is pressed. Watch the cause-and-effect run.", system: "fire" },
  { id: "fire-dialysis", title: "Fire in Dialysis Bay 3 (FF)", description: "Smoke detected in dialysis bay 3 on the first floor.", system: "fire" },
  { id: "grid-outage", title: "WAPDA outage", description: "The 11 kV supply fails; both gensets start, synchronise and take the load. Supply returns after ~2 minutes.", system: "energy" },
  { id: "imaging-overload", title: "Imaging overload", description: "CT, X-ray and lithotripsy run together, pushing SMDB-GF-RS past its rating.", system: "energy" },
  { id: "cu-trip", title: "AHU-04 condensing unit trips", description: "CU-04 trips on high pressure: AHU-04's supply air warms, dialysis bays 1–2 drift up and their room sensors follow.", system: "hvac" },
  { id: "isolation-loss", title: "Isolation rooms lose pressure", description: "Exhaust fan EF-07 trips; both isolation rooms drift from negative to positive pressure.", system: "hvac" },
  { id: "water-low", title: "Overhead tank low", description: "Duty transfer pump trips; the overhead tank drains towards low-low.", system: "water" },
  { id: "code-blue", title: "Code Blue page", description: "Broadcast a Code Blue to the Emergency zone.", system: "pa" },
  { id: "night", title: "Jump to night (22:30)", description: "Move simulated time to 22:30 — exterior lights on, corridors to night scene.", system: "site" },
  { id: "day", title: "Jump to morning (09:30)", description: "Move simulated time to 09:30 — OPD busy, solar ramping up.", system: "site" },
];
