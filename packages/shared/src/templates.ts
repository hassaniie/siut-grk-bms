// Point templates per device kind. A device in devices.json only names its kind;
// the full point list (units, ranges, writability, alarms, example field mapping) comes from here.
import { CLINICAL_BANDS, clinicalBand, CRITICALITY_LABEL, raiseFor, roomCriticality } from "./criticality";
import type { AlarmDef, DeviceDef, DeviceKind, Permission, PointDef, PointSource, PointType } from "./types";

export interface PointTemplate {
  key: string;
  name: string;
  type: PointType;
  unit?: string;
  enum?: string[];
  min?: number;
  max?: number;
  decimals?: number;
  writable?: boolean;
  perm?: Permission;
  sbo?: boolean;
  alarms?: AlarmDef[];
  history?: boolean;
  src?: Partial<PointSource>;
}

const st = (e: string[]): Pick<PointTemplate, "type" | "enum"> => ({ type: "enum", enum: e });
const DET_STATES = ["normal", "prealarm", "alarm", "fault", "disabled"];

const critical = (d: DeviceDef) => Boolean(d.meta && (d.meta as { critical?: boolean }).critical);
/** the room's criticality, or "equipment" for a unit flagged critical in the device list (cooling a rack, say) */
const crit = (d: DeviceDef) => roomCriticality(d.room) ?? (critical(d) ? "equipment" : undefined);

export const TEMPLATES: Record<DeviceKind, (d: DeviceDef) => PointTemplate[]> = {
  // ---------------- FIRE ----------------
  facp: () => [
    { key: "status", name: "Panel status", ...st(["normal", "fire", "fault", "supervisory", "disabled"]) },
    { key: "fire", name: "Fire", type: "bool" },
    { key: "fault", name: "Common fault", type: "bool" },
    { key: "supervisory", name: "Supervisory", type: "bool", alarms: [{ cond: "TRUE", priority: 2, message: "Fire panel supervisory signal" }] },
    { key: "disabled", name: "Disablements", type: "bool" },
    { key: "silenced", name: "Sounders silenced", type: "bool" },
    { key: "sounders", name: "Sounders active", type: "bool" },
    { key: "buzzer", name: "Panel buzzer", type: "bool" },
    { key: "acked", name: "Alarms acknowledged", type: "bool" },
    { key: "comms", name: "Communication", ...st(["online", "offline"]), alarms: [{ cond: "EQ", limit: "offline", priority: 2, message: "Fire alarm panel communication lost" }] },
    { key: "alarmCount", name: "Devices in alarm", type: "number", decimals: 0 },
    { key: "faultCount", name: "Devices in fault", type: "number", decimals: 0 },
    { key: "disabledCount", name: "Devices disabled", type: "number", decimals: 0 },
    { key: "firstAlarm", name: "First alarm", type: "string" },
  ],
  "fa-controller": () => [
    { key: "status", name: "Controller status", ...st(["active", "fault", "offline"]), alarms: [
      { cond: "EQ", limit: "fault", priority: 2, message: "Fire loop controller fault" },
      { cond: "EQ", limit: "offline", priority: 2, message: "Fire loop controller offline" },
    ] },
    { key: "ip", name: "IP address", type: "string" },
    { key: "devices", name: "Loop devices", type: "number", decimals: 0 },
  ],
  "fa-zone": () => [
    { key: "state", name: "Zone status", ...st(["normal", "alarm", "fault", "disabled"]), history: true },
    { key: "alarms", name: "Devices in alarm", type: "number", decimals: 0 },
  ],
  smoke: () => [
    { key: "state", name: "Detector status", ...st(DET_STATES), history: true, alarms: [
      { cond: "EQ", limit: "alarm", priority: 1, message: "FIRE — smoke detected", code: "FA-101" },
      { cond: "EQ", limit: "prealarm", priority: 2, message: "Smoke pre-alarm", code: "FA-102" },
      { cond: "EQ", limit: "fault", priority: 3, message: "Smoke detector fault", code: "FA-301" },
      { cond: "EQ", limit: "disabled", priority: 4, message: "Smoke detector disabled", code: "FA-401", category: "disablement" },
    ], src: { driver: "bacnet" } },
    { key: "value", name: "Obscuration", type: "number", unit: "%/m", min: 0, max: 10, decimals: 2, history: true, src: { driver: "bacnet" } },
  ],
  heat: () => [
    { key: "state", name: "Detector status", ...st(DET_STATES), history: true, alarms: [
      { cond: "EQ", limit: "alarm", priority: 1, message: "FIRE — heat detected", code: "FA-111" },
      { cond: "EQ", limit: "prealarm", priority: 2, message: "Heat pre-alarm (rate of rise)", code: "FA-112" },
      { cond: "EQ", limit: "fault", priority: 3, message: "Heat detector fault", code: "FA-311" },
      { cond: "EQ", limit: "disabled", priority: 4, message: "Heat detector disabled", code: "FA-411", category: "disablement" },
    ], src: { driver: "bacnet" } },
    { key: "value", name: "Temperature", type: "number", unit: "°C", min: 0, max: 100, decimals: 1, history: true, src: { driver: "bacnet" } },
  ],
  mcp: () => [
    { key: "state", name: "Call point status", ...st(["normal", "alarm", "fault", "disabled"]), history: true, alarms: [
      { cond: "EQ", limit: "alarm", priority: 1, message: "FIRE — manual call point activated", code: "FA-121" },
      { cond: "EQ", limit: "fault", priority: 3, message: "Manual call point fault", code: "FA-321" },
    ], src: { driver: "bacnet" } },
  ],
  sounder: () => [
    { key: "on", name: "Sounder / flasher", type: "bool", src: { driver: "bacnet" } },
    { key: "fault", name: "Circuit fault", type: "bool", alarms: [{ cond: "TRUE", priority: 3, message: "Sounder circuit fault", code: "FA-331" }], src: { driver: "bacnet" } },
  ],

  // ---------------- HVAC ----------------
  // From the tender drawings: five DX air handling units (HVAC schedule H003, AC panel schedules), each with an
  // air-cooled condensing unit on the roof; wall-mounted split ACs in the technical rooms; exhaust fans; two CAV boxes
  // with reheat for the isolation rooms. AHUs, fans and CAV boxes sit on the AHU controllers (DDC, Modbus or BACnet).
  ahu: (d) => {
    const heater = Boolean((d.meta as { heater?: boolean } | undefined)?.heater);
    return [
      { key: "on", name: "Start / Stop", type: "bool", writable: true, perm: "supervise", sbo: true, history: true, src: { driver: "modbus" } },
      { key: "status", name: "AHU status", ...st(["run", "stopped", "fault", "fire-stop"]), history: true, alarms: [
        { cond: "EQ", limit: "fault", priority: 2, message: "AHU tripped", code: "HV-211" },
        { cond: "EQ", limit: "fire-stop", priority: 3, message: "AHU stopped by fire interlock", code: "HV-311" },
      ], src: { driver: "modbus" } },
      { key: "sp", name: "Return air set point", type: "number", unit: "°C", min: 18, max: 28, decimals: 1, writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
      { key: "sat", name: "Supply air temperature", type: "number", unit: "°C", min: 0, max: 50, decimals: 1, history: true, src: { driver: "modbus" } },
      { key: "sah", name: "Supply air humidity", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "modbus" } },
      { key: "rat", name: "Return air temperature", type: "number", unit: "°C", min: 0, max: 50, decimals: 1, history: true, src: { driver: "modbus" } },
      { key: "rah", name: "Return air humidity", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "modbus" } },
      { key: "fan", name: "Supply fan speed", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "modbus" } },
      { key: "pr", name: "Supply duct pressure", type: "number", unit: "Pa", min: 0, max: 600, decimals: 0, history: true, src: { driver: "modbus" } },
      // the fan's differential pressure switch: the AHU controller reports "no-flow" when the fan runs and the switch stays open
      { key: "flow", name: "Airflow (ΔP switch)", ...st(["proven", "no-flow", "off"]), alarms: [
        { cond: "EQ", limit: "no-flow", priority: 2, message: "AHU airflow failure", code: "HV-212" },
      ], src: { driver: "modbus" } },
      { key: "damper", name: "Fresh-air damper", type: "number", unit: "%", min: 0, max: 100, decimals: 0, src: { driver: "modbus" } },
      { key: "g4", name: "Pre-filter (G4) ΔP", type: "number", unit: "Pa", min: 0, max: 300, decimals: 0, history: true, alarms: [
        { cond: "HI", limit: 150, deadband: 8, priority: 4, message: "AHU pre-filter (G4) dirty", code: "HV-411", category: "maintenance" },
      ], src: { driver: "modbus" } },
      { key: "f9", name: "Bag filter (F9) ΔP", type: "number", unit: "Pa", min: 0, max: 400, decimals: 0, history: true, alarms: [
        { cond: "HI", limit: 250, deadband: 10, priority: 4, message: "AHU bag filter (F9) dirty", code: "HV-412", category: "maintenance" },
      ], src: { driver: "modbus" } },
      { key: "coil", name: "DX cooling output", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "modbus" } },
      // the controller's cooling state: "no-cooling" when the fan runs and the supply air stays well above its target
      { key: "cool", name: "Cooling", ...st(["cooling", "idle", "no-cooling", "off"]), alarms: [
        { cond: "EQ", limit: "no-cooling", onDelay: 120, priority: 3, message: "AHU not cooling (supply air too warm)", code: "HV-213" },
      ], src: { driver: "modbus" } },
      ...(heater ? ([
        { key: "heater", name: "Electric heater", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "modbus" } },
        { key: "duty", name: "Duty condensing unit", type: "string", src: { driver: "modbus" } },
      ] satisfies PointTemplate[]) : []),
      { key: "smoke", name: "Duct smoke detector", ...st(["normal", "alarm", "fault"]), alarms: [
        { cond: "EQ", limit: "alarm", priority: 2, message: "Duct smoke detected (AHU stopped)", code: "HV-214" },
      ], src: { driver: "modbus" } },
      { key: "fire", name: "Fire interlock", type: "bool", src: { driver: "modbus" } },
      { key: "kw", name: "Power", type: "number", unit: "kW", decimals: 1, history: true, src: { driver: "modbus" } },
      { key: "kwh", name: "Energy", type: "number", unit: "kWh", decimals: 0, history: true, src: { driver: "modbus" } },
      { key: "hours", name: "Running hours", type: "number", unit: "h", decimals: 0, history: true, src: { driver: "modbus" } },
    ];
  },
  cu: () => [
    { key: "status", name: "Condensing unit", ...st(["run", "standby", "off", "fault"]), history: true, alarms: [
      { cond: "EQ", limit: "fault", priority: 2, message: "Condensing unit fault", code: "HV-215" },
    ], src: { driver: "modbus" } },
    { key: "cap", name: "Compressor load", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "kw", name: "Power", type: "number", unit: "kW", decimals: 1, history: true, src: { driver: "modbus" } },
    { key: "ambient", name: "Air on coil", type: "number", unit: "°C", decimals: 1, src: { driver: "modbus" } },
    { key: "hours", name: "Compressor hours", type: "number", unit: "h", decimals: 0, history: true, src: { driver: "modbus" } },
  ],
  split: (d) => [
    { key: "on", name: "On / Off", type: "bool", writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
    { key: "mode", name: "Mode", ...st(["cool", "heat", "fan", "dry", "auto"]), writable: true, perm: "operate", src: { driver: "modbus" } },
    { key: "fan", name: "Fan speed", ...st(["auto", "low", "med", "high"]), writable: true, perm: "operate", src: { driver: "modbus" } },
    { key: "sp", name: "Set point", type: "number", unit: "°C", min: 16, max: 30, decimals: 1, writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
    { key: "rt", name: "Room temperature", type: "number", unit: "°C", min: 10, max: 45, decimals: 1, history: true,
      // rooms with their own clinical sensor (F10) are alarmed by it, not by the unit's return air
      alarms: crit(d) && !clinicalBand(d.room) ? [{ cond: "HI", limit: 27, deadband: 0.5, priority: 2, message: "High temperature in critical room", code: "HV-201", why: `${CRITICALITY_LABEL[crit(d)!]} room` }] : undefined, src: { driver: "modbus" } },
    { key: "status", name: "Unit status", ...st(["run", "standby", "off", "fault", "offline"]), history: true, alarms: [
      { cond: "EQ", limit: "fault", holdOn: ["offline"], ...raiseFor(crit(d), 3), message: "Split AC fault", code: "HV-301" },
      { cond: "EQ", limit: "offline", ...raiseFor(crit(d), 4), message: "Split AC communication lost", code: "HV-401" },
    ], src: { driver: "modbus" } },
    { key: "err", name: "Error code", type: "string", src: { driver: "modbus" } },
    { key: "kw", name: "Power", type: "number", unit: "kW", decimals: 2, src: { driver: "modbus" } },
    { key: "kwh", name: "Energy", type: "number", unit: "kWh", decimals: 1, history: true, src: { driver: "modbus" } },
    { key: "hours", name: "Running hours", type: "number", unit: "h", decimals: 1, history: true, src: { driver: "modbus" } },
  ],
  ef: (d) => {
    // the isolation rooms' fan keeps the code the isolation pressure alarms already use
    const iso = Boolean((d.meta as { isolation?: boolean } | undefined)?.isolation);
    return [
      { key: "on", name: "Start / Stop", type: "bool", writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
      { key: "status", name: "Fan status", ...st(["run", "off", "trip"]), history: true, alarms: [
        iso
          ? { cond: "EQ", limit: "trip", priority: 2, message: "Isolation exhaust fan fault", code: "HV-122", why: "Keeps the airborne-isolation rooms negative" }
          : { cond: "EQ", limit: "trip", priority: 3, message: "Exhaust fan tripped", code: "HV-231" },
      ], src: { driver: "modbus" } },
      { key: "flow", name: "Airflow (ΔP switch)", ...st(["proven", "no-flow", "off"]), alarms: [
        { cond: "EQ", limit: "no-flow", onDelay: 30, priority: 3, message: "Exhaust fan running without airflow", code: "HV-232" },
      ], src: { driver: "modbus" } },
      { key: "hours", name: "Running hours", type: "number", unit: "h", decimals: 0, history: true, src: { driver: "modbus" } },
    ];
  },
  cav: () => [
    { key: "flow", name: "Supply airflow", type: "number", unit: "%", min: 0, max: 120, decimals: 0, history: true, src: { driver: "bacnet" } },
    { key: "damper", name: "Damper", type: "number", unit: "%", min: 0, max: 100, decimals: 0, src: { driver: "bacnet" } },
    { key: "reheat", name: "Reheat", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, src: { driver: "bacnet" } },
    { key: "rt", name: "Room temperature", type: "number", unit: "°C", min: 10, max: 40, decimals: 1, history: true, src: { driver: "bacnet" } },
    { key: "sp", name: "Room set point", type: "number", unit: "°C", min: 20, max: 26, decimals: 1, writable: true, perm: "operate", history: true, src: { driver: "bacnet" } },
    { key: "status", name: "CAV status", ...st(["ok", "low-flow", "off"]), alarms: [
      { cond: "EQ", limit: "low-flow", onDelay: 60, priority: 2, message: "Isolation room supply airflow low", code: "HV-241" },
    ], src: { driver: "bacnet" } },
  ],
  // F10: a clinical room's own temperature and humidity sensor, alarmed against the room's band
  env: (d) => {
    const b = CLINICAL_BANDS[clinicalBand(d.room) ?? "patient"];
    const why = `${b.label} band ${b.temp[0]}–${b.temp[1]} °C, ${b.rh[0]}–${b.rh[1]} % RH`;
    return [
      { key: "temp", name: "Room temperature", type: "number", unit: "°C", min: 10, max: 40, decimals: 1, history: true, alarms: [
        { cond: "HI", limit: b.temp[1], deadband: 0.5, onDelay: 300, offDelay: 120, priority: 2, message: "Clinical room too warm", code: "HV-131", why },
        { cond: "LO", limit: b.temp[0], deadband: 0.5, onDelay: 300, offDelay: 120, priority: 3, message: "Clinical room too cold", code: "HV-132", why },
      ], src: { driver: "modbus" } },
      { key: "rh", name: "Relative humidity", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, alarms: [
        { cond: "HI", limit: b.rh[1], deadband: 2, onDelay: 600, offDelay: 300, priority: 3, message: "Clinical room humidity high", code: "HV-133", why },
        { cond: "LO", limit: b.rh[0], deadband: 2, onDelay: 600, offDelay: 300, priority: 3, message: "Clinical room humidity low", code: "HV-134", why },
      ], src: { driver: "modbus" } },
    ];
  },
  // F10: airborne-isolation room pressure monitor: room pressure against the corridor, door contact, exhaust fan
  dp: () => [
    { key: "pa", name: "Room pressure", type: "number", unit: "Pa", min: -30, max: 10, decimals: 1, history: true, alarms: [
      // a door opening lifts the pressure for a few seconds: only a sustained loss is an alarm
      { cond: "HI", limit: CLINICAL_BANDS.isolation.pressurePa!, deadband: 0.5, onDelay: 30, offDelay: 30, priority: 2, message: "Isolation room lost negative pressure", code: "HV-121", why: "Airborne isolation at −2.5 Pa or lower" },
    ], src: { driver: "modbus" } },
    { key: "door", name: "Door", type: "bool", src: { driver: "modbus" } },
    // the isolation rooms' exhaust fan (EF-07) as the monitor sees it; the fan raises its own fault (HV-122), once
    { key: "fan", name: "Exhaust fan", ...st(["run", "off", "fault"]), history: true, src: { driver: "modbus" } },
  ],

  // ---------------- LIGHTING ----------------
  "lt-group": () => [
    { key: "on", name: "On / Off", type: "bool", writable: true, perm: "operate", history: true, src: { driver: "dali" } },
    { key: "level", name: "Dimming level", type: "number", unit: "%", min: 0, max: 100, decimals: 0, writable: true, perm: "operate", history: true, src: { driver: "dali" } },
    { key: "scene", name: "Scene", ...st(["off", "eco", "normal", "full", "night"]), writable: true, perm: "operate", src: { driver: "dali" } },
    { key: "mode", name: "Control mode", ...st(["auto", "manual", "schedule"]), writable: true, perm: "operate", src: { driver: "dali" } },
    { key: "occupied", name: "Occupancy", type: "bool", history: true, src: { driver: "dali" } },
    { key: "lux", name: "Daylight", type: "number", unit: "lx", decimals: 0, history: true, src: { driver: "dali" } },
    { key: "kw", name: "Power", type: "number", unit: "kW", decimals: 2, history: true, src: { driver: "dali" } },
    { key: "fails", name: "Lamp failures", type: "number", decimals: 0, src: { driver: "dali" } },
  ],
  fixture: (d) => [
    { key: "level", name: "Level", type: "number", unit: "%", min: 0, max: 100, decimals: 0, writable: true, perm: "operate", src: { driver: "dali" } },
    { key: "fail", name: "Lamp failure", type: "bool", alarms: [{ cond: "TRUE", ...raiseFor(crit(d), 4, "patient"), message: "DALI lamp failure", code: "LT-401", category: "maintenance" }], src: { driver: "dali" } },
  ],
  occ: () => [
    { key: "occupied", name: "Occupied", type: "bool", src: { driver: "dali" } },
    { key: "motion", name: "Motion", type: "bool", src: { driver: "dali" } },
  ],
  lux: () => [{ key: "lux", name: "Daylight", type: "number", unit: "lx", decimals: 0, history: true, src: { driver: "dali" } }],
  "lt-ext": () => [
    { key: "on", name: "On / Off", type: "bool", writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
    { key: "mode", name: "Mode", ...st(["astro", "manual", "schedule"]), writable: true, perm: "operate", src: { driver: "modbus" } },
    { key: "kw", name: "Power", type: "number", unit: "kW", decimals: 2, history: true, src: { driver: "modbus" } },
  ],
  "dali-line": () => [
    { key: "status", name: "DALI line", ...st(["online", "fault", "offline"]), alarms: [
      { cond: "EQ", limit: "fault", priority: 3, message: "DALI line fault", code: "LT-301" },
      { cond: "EQ", limit: "offline", priority: 3, message: "DALI line offline", code: "LT-302" },
    ], src: { driver: "modbus" } },
    { key: "devices", name: "Addresses", type: "number", decimals: 0 },
  ],

  // ---------------- ENERGY ----------------
  grid: () => [
    { key: "status", name: "WAPDA supply", ...st(["available", "outage"]), history: true, alarms: [{ cond: "EQ", limit: "outage", priority: 1, message: "WAPDA 11 kV supply failure", code: "EN-101" }], src: { driver: "modbus" } },
    { key: "kv", name: "Voltage", type: "number", unit: "kV", decimals: 2, history: true, src: { driver: "modbus" } },
    { key: "hz", name: "Frequency", type: "number", unit: "Hz", decimals: 2, src: { driver: "modbus" } },
  ],
  // S10: the automatic transfer controller: where the sequence is, and its timers (read from the controller)
  ats: () => [
    { key: "phase", name: "Transfer sequence", ...st(["grid", "detect", "starting", "closing", "on-gen", "retransfer"]), history: true, src: { driver: "modbus" } },
    { key: "tDetect", name: "Supply-loss delay", type: "number", unit: "s", decimals: 1, src: { driver: "modbus" } },
    { key: "tStart", name: "Genset start window", type: "number", unit: "s", decimals: 1, src: { driver: "modbus" } },
    { key: "tClose", name: "Incomer close delay", type: "number", unit: "s", decimals: 1, src: { driver: "modbus" } },
    { key: "tRetransfer", name: "Retransfer delay", type: "number", unit: "s", decimals: 0, src: { driver: "modbus" } },
    { key: "tNeutral", name: "Neutral (open) time", type: "number", unit: "s", decimals: 1, src: { driver: "modbus" } },
    { key: "tCooldown", name: "Genset cool-down", type: "number", unit: "s", decimals: 0, src: { driver: "modbus" } },
  ],
  vcb: () => [
    { key: "state", name: "Breaker", ...st(["closed", "open", "tripped"]), history: true, alarms: [{ cond: "EQ", limit: "tripped", priority: 1, message: "MV breaker tripped", code: "EN-111" }], src: { driver: "modbus" } },
  ],
  transformer: () => [
    { key: "load", name: "Loading", type: "number", unit: "%", min: 0, max: 120, decimals: 1, history: true, alarms: [{ cond: "HI", limit: 90, deadband: 2, priority: 2, message: "Transformer overload", code: "EN-211" }], src: { driver: "modbus" } },
    { key: "kva", name: "Apparent power", type: "number", unit: "kVA", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "oilT", name: "Oil temperature", type: "number", unit: "°C", decimals: 1, history: true, alarms: [{ cond: "HI", limit: 85, deadband: 2, priority: 2, message: "Transformer oil temperature high", code: "EN-212" }], src: { driver: "modbus" } },
    { key: "windT", name: "Winding temperature", type: "number", unit: "°C", decimals: 1, src: { driver: "modbus" } },
  ],
  acb: () => [
    { key: "state", name: "Breaker", ...st(["closed", "open", "tripped"]), writable: true, perm: "supervise", sbo: true, history: true, alarms: [{ cond: "EQ", limit: "tripped", priority: 1, message: "Air circuit breaker tripped", code: "EN-121" }], src: { driver: "modbus" } },
    { key: "mode", name: "Control", ...st(["auto", "manual"]), writable: true, perm: "supervise", src: { driver: "modbus" } },
  ],
  busbar: (d) => [
    { key: "v", name: "Bus voltage (L-L)", type: "number", unit: "V", decimals: 0, history: true, alarms: !d.id.includes("BUSLV") ? undefined : [
      { cond: "LO", limit: 370, deadband: 3, priority: 2, message: "Low busbar voltage", code: "EN-221" },
      { cond: "HI", limit: 430, deadband: 3, priority: 2, message: "High busbar voltage", code: "EN-222" },
    ], src: { driver: "modbus" } },
    { key: "hz", name: "Frequency", type: "number", unit: "Hz", decimals: 2, src: { driver: "modbus" } },
    { key: "live", name: "Energised", type: "bool", src: { driver: "modbus" } },
  ],
  mccb: () => [
    { key: "state", name: "Breaker", ...st(["closed", "open", "tripped"]), writable: true, perm: "supervise", sbo: true, history: true, alarms: [{ cond: "EQ", limit: "tripped", priority: 2, message: "Feeder breaker tripped", code: "EN-131" }], src: { driver: "modbus" } },
  ],
  meter: (d) => [
    { key: "va", name: "Voltage L1-N", type: "number", unit: "V", decimals: 1, src: { driver: "modbus" } },
    { key: "vb", name: "Voltage L2-N", type: "number", unit: "V", decimals: 1, src: { driver: "modbus" } },
    { key: "vc", name: "Voltage L3-N", type: "number", unit: "V", decimals: 1, src: { driver: "modbus" } },
    { key: "vll", name: "Voltage L-L", type: "number", unit: "V", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "ia", name: "Current L1", type: "number", unit: "A", decimals: 1, src: { driver: "modbus" } },
    { key: "ib", name: "Current L2", type: "number", unit: "A", decimals: 1, src: { driver: "modbus" } },
    { key: "ic", name: "Current L3", type: "number", unit: "A", decimals: 1, src: { driver: "modbus" } },
    { key: "kw", name: "Active power", type: "number", unit: "kW", decimals: 1, history: true, src: { driver: "modbus" } },
    { key: "kvar", name: "Reactive power", type: "number", unit: "kVAr", decimals: 1, src: { driver: "modbus" } },
    { key: "pf", name: "Power factor", type: "number", decimals: 3, history: true, alarms: (d.meta as { main?: boolean })?.main ? [{ cond: "LO", limit: 0.9, onDelay: 60, offDelay: 30, deadband: 0.01, priority: 3, message: "Low power factor at main incomer", code: "EN-301" }] : undefined, src: { driver: "modbus" } },
    { key: "hz", name: "Frequency", type: "number", unit: "Hz", decimals: 2, src: { driver: "modbus" } },
    { key: "kwh", name: "Energy import", type: "number", unit: "kWh", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "demand", name: "Demand (15 min)", type: "number", unit: "kW", decimals: 1, history: true, src: { driver: "modbus" } },
    { key: "mdi", name: "MDI (month)", type: "number", unit: "kW", decimals: 1, src: { driver: "modbus" } },
    { key: "mdiAt", name: "MDI timestamp", type: "string", src: { driver: "modbus" } },
    { key: "load", name: "Loading", type: "number", unit: "%", min: 0, max: 120, decimals: 0, history: true, alarms: [
      { cond: "HIHI", limit: 100, deadband: 3, onDelay: 5, offDelay: 15, priority: 1, message: "Feeder overloaded", code: "EN-201" },
      { cond: "HI", limit: 90, deadband: 3, onDelay: 10, offDelay: 15, priority: 2, message: "Feeder near overload", code: "EN-202" },
    ], src: { driver: "modbus" } },
    // F11: minutes until the load trend reaches 100 % (empty while the load is not rising)
    { key: "eta", name: "Full load in", type: "number", unit: "min", decimals: 0, history: true, alarms: [
      { cond: "LO", limit: 15, deadband: 3, onDelay: 30, offDelay: 30, priority: 3, message: "Forecast: feeder reaches full load within 15 min", code: "EN-501" },
    ], src: { driver: "calc" } },
    ...((d.meta as { main?: boolean })?.main && d.id.endsWith("EMI1") ? [
      // F8: 15-min demand against the month's MDI target (MDI is billed on the month's peak demand)
      { key: "demandUse", name: "Demand vs MDI target", type: "number" as const, unit: "%", decimals: 0, history: true, alarms: [
        { cond: "HI" as const, limit: 95, deadband: 3, onDelay: 120, offDelay: 60, priority: 3 as const, message: "Demand near the monthly MDI target: shed non-critical load", code: "EN-321" },
      ], src: { driver: "calc" as const } },
    ] : []),
  ],
  genset: () => [
    { key: "status", name: "Genset status", ...st(["standby", "cranking", "running", "on-load", "cooldown", "fault", "stopped"]), history: true, alarms: [{ cond: "EQ", limit: "fault", priority: 1, message: "Genset fault / failed to start", code: "EN-141" }], src: { driver: "modbus" } },
    { key: "run", name: "Start / Stop", type: "bool", writable: true, perm: "supervise", sbo: true, src: { driver: "modbus" } },
    { key: "priority", name: "Priority", ...st(["active", "standby"]), writable: true, perm: "supervise", src: { driver: "modbus" } },
    { key: "sync", name: "Synchronised", type: "bool", src: { driver: "modbus" } },
    { key: "fuel", name: "Fuel level", type: "number", unit: "%", min: 0, max: 100, decimals: 0, history: true, alarms: [
      { cond: "LOLO", limit: 10, deadband: 1, priority: 1, message: "Genset fuel critically low", code: "EN-142" },
      { cond: "LO", limit: 20, deadband: 1, priority: 2, message: "Genset low fuel", code: "EN-143" },
    ], src: { driver: "modbus" } },
    { key: "battV", name: "Battery voltage", type: "number", unit: "V", decimals: 1, alarms: [{ cond: "LO", limit: 23, deadband: 0.3, priority: 3, message: "Genset battery voltage low", code: "EN-341" }], src: { driver: "modbus" } },
    { key: "engT", name: "Engine temperature", type: "number", unit: "°C", decimals: 0, history: true, alarms: [{ cond: "HI", limit: 98, deadband: 2, priority: 2, message: "Genset engine temperature high", code: "EN-241" }], src: { driver: "modbus" } },
    { key: "coolT", name: "Coolant temperature", type: "number", unit: "°C", decimals: 0, src: { driver: "modbus" } },
    { key: "oilP", name: "Oil pressure", type: "number", unit: "bar", decimals: 1, history: true, src: { driver: "modbus" } },
    { key: "bearT", name: "Bearing temperature", type: "number", unit: "°C", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "kw", name: "Load", type: "number", unit: "kW", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "kva", name: "Apparent power", type: "number", unit: "kVA", decimals: 0, src: { driver: "modbus" } },
    { key: "v", name: "Output voltage", type: "number", unit: "V", decimals: 0, src: { driver: "modbus" } },
    { key: "amps", name: "Output current", type: "number", unit: "A", decimals: 0, src: { driver: "modbus" } },
    { key: "hz", name: "Frequency", type: "number", unit: "Hz", decimals: 2, src: { driver: "modbus" } },
    // F8: fuel in litres and hours of running left: at the present load when running, at the building's load if
    // WAPDA failed now when on standby
    { key: "fuelL", name: "Fuel", type: "number", unit: "L", decimals: 0, src: { driver: "calc" } },
    { key: "autonomy", name: "Fuel autonomy", type: "number", unit: "h", decimals: 1, history: true, alarms: [
      { cond: "LO", limit: 4, deadband: 0.3, onDelay: 60, priority: 3, message: "Genset fuel lasts under 4 h at this load", code: "EN-361" },
    ], src: { driver: "calc" } },
    { key: "hours", name: "Running hours", type: "number", unit: "h", decimals: 1, history: true, src: { driver: "modbus" } },
    { key: "service", name: "Hours to service", type: "number", unit: "h", decimals: 0, alarms: [{ cond: "LO", limit: 25, deadband: 1, priority: 4, message: "Genset maintenance due", code: "EN-441", category: "maintenance" }], src: { driver: "modbus" } },
  ],
  inverter: () => [
    { key: "status", name: "Inverter status", ...st(["normal", "standby", "fault", "offline"]), alarms: [
      { cond: "EQ", limit: "fault", priority: 3, message: "Solar inverter fault", code: "EN-351" },
      { cond: "EQ", limit: "offline", priority: 3, message: "Solar inverter offline", code: "EN-352" },
    ], src: { driver: "http" } },
    { key: "kw", name: "AC output", type: "number", unit: "kW", decimals: 1, history: true, src: { driver: "http" } },
    { key: "dcV", name: "DC voltage", type: "number", unit: "V", decimals: 0, src: { driver: "http" } },
    { key: "kwhDay", name: "Energy today", type: "number", unit: "kWh", decimals: 1, history: true, src: { driver: "http" } },
    { key: "kwhMonth", name: "Energy month", type: "number", unit: "kWh", decimals: 0, src: { driver: "http" } },
    { key: "kwhTotal", name: "Energy total", type: "number", unit: "MWh", decimals: 2, src: { driver: "http" } },
    { key: "grid", name: "Grid connection", ...st(["connected", "disconnected"]), src: { driver: "http" } },
    { key: "temp", name: "Inverter temperature", type: "number", unit: "°C", decimals: 0, src: { driver: "http" } },
  ],
  pfi: () => [
    { key: "steps", name: "Capacitor steps", type: "number", min: 0, max: 10, decimals: 0, src: { driver: "modbus" } },
    { key: "kvar", name: "Compensation", type: "number", unit: "kVAr", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "mode", name: "Mode", ...st(["auto", "manual"]), writable: true, perm: "supervise", src: { driver: "modbus" } },
  ],
  ups: () => [
    { key: "status", name: "UPS status", ...st(["online", "battery", "bypass", "fault"]), history: true, alarms: [
      { cond: "EQ", limit: "battery", onDelay: 20, priority: 2, message: "UPS running on battery", code: "EN-251" },
      { cond: "EQ", limit: "fault", priority: 2, message: "UPS fault", code: "EN-252" },
    ], src: { driver: "modbus" } },
    { key: "load", name: "Load", type: "number", unit: "%", decimals: 0, src: { driver: "modbus" } },
    { key: "batt", name: "Battery charge", type: "number", unit: "%", decimals: 0, src: { driver: "modbus" } },
    { key: "runtime", name: "Runtime", type: "number", unit: "min", decimals: 0, src: { driver: "modbus" } },
  ],

  // ---------------- PUBLIC ADDRESS ----------------
  "pa-system": () => [
    { key: "status", name: "System status", ...st(["online", "offline"]), alarms: [{ cond: "EQ", limit: "offline", priority: 2, message: "PA system offline", code: "PA-201" }], src: { driver: "http" } },
    { key: "source", name: "Active source", ...st(["none", "live", "message", "schedule", "auto"]), src: { driver: "http" } },
    { key: "message", name: "Now playing", type: "string", src: { driver: "http" } },
    { key: "volume", name: "Master volume", type: "number", unit: "%", min: 0, max: 100, decimals: 0, writable: true, perm: "operate", src: { driver: "http" } },
  ],
  "pa-zone": () => [
    { key: "state", name: "Zone status", ...st(["idle", "live", "message", "alert", "fault"]), history: true, alarms: [{ cond: "EQ", limit: "fault", priority: 3, message: "PA zone amplifier fault", code: "PA-301" }], src: { driver: "http" } },
    { key: "volume", name: "Volume", type: "number", unit: "%", min: 0, max: 100, decimals: 0, writable: true, perm: "operate", src: { driver: "http" } },
    { key: "mute", name: "Mute", type: "bool", writable: true, perm: "operate", src: { driver: "http" } },
    { key: "now", name: "Now playing", type: "string", src: { driver: "http" } },
  ],
  speaker: () => [{ key: "fault", name: "Line fault", type: "bool", alarms: [{ cond: "TRUE", priority: 4, message: "Speaker line fault", code: "PA-401", category: "maintenance" }], src: { driver: "http" } }],

  // ---------------- WATER ----------------
  tank: () => [
    { key: "level", name: "Level", type: "number", unit: "%", min: 0, max: 120, decimals: 1, history: true, alarms: [
      { cond: "HIHI", limit: 110, deadband: 1, priority: 2, message: "Tank high-high level", code: "WT-201" },
      { cond: "HI", limit: 95, deadband: 1, priority: 4, message: "Tank high level", code: "WT-401" },
      { cond: "LOLO", limit: 10, deadband: 1, priority: 2, message: "Tank low-low level", code: "WT-202" },
      { cond: "LO", limit: 20, deadband: 1, priority: 3, message: "Tank low level", code: "WT-301" },
    ], src: { driver: "modbus" } },
    // F11: minutes until the level trend reaches low-low (10 %); empty while the level is not falling
    { key: "eta", name: "Low-low in", type: "number", unit: "min", decimals: 0, history: true, alarms: [
      { cond: "LO", limit: 60, deadband: 10, onDelay: 60, offDelay: 60, priority: 3, message: "Forecast: tank reaches low-low within 1 h", code: "WT-501" },
    ], src: { driver: "calc" } },
    { key: "vol", name: "Volume", type: "number", unit: "L", decimals: 0, src: { driver: "modbus" } },
    { key: "lshh", name: "Level switch HH", type: "bool", src: { driver: "modbus" } },
    { key: "lsll", name: "Level switch LL", type: "bool", src: { driver: "modbus" } },
    { key: "inflow", name: "Inflow", type: "number", unit: "L/min", decimals: 0, src: { driver: "modbus" } },
    { key: "outflow", name: "Outflow", type: "number", unit: "L/min", decimals: 0, src: { driver: "modbus" } },
  ],
  pump: () => [
    { key: "run", name: "Start / Stop", type: "bool", writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
    { key: "status", name: "Pump status", ...st(["running", "stopped", "fault", "tripped"]), history: true, alarms: [
      { cond: "EQ", limit: "tripped", priority: 2, message: "Pump tripped", code: "WT-211" },
      { cond: "EQ", limit: "fault", priority: 2, message: "Pump fault", code: "WT-212" },
    ], src: { driver: "modbus" } },
    { key: "mode", name: "Mode", ...st(["auto", "manual"]), writable: true, perm: "supervise", src: { driver: "modbus" } },
    { key: "kw", name: "Power", type: "number", unit: "kW", decimals: 1, src: { driver: "modbus" } },
    { key: "flow", name: "Flow", type: "number", unit: "L/min", decimals: 0, src: { driver: "modbus" } },
    { key: "hours", name: "Running hours", type: "number", unit: "h", decimals: 0, src: { driver: "modbus" } },
  ],
  valve: () => [
    { key: "open", name: "Open / Close", type: "bool", writable: true, perm: "operate", history: true, src: { driver: "modbus" } },
    { key: "status", name: "Valve status", ...st(["open", "closed", "travel", "fault"]), alarms: [{ cond: "EQ", limit: "fault", priority: 3, message: "Valve fault", code: "WT-311" }], src: { driver: "modbus" } },
  ],
  flowmeter: () => [
    { key: "flow", name: "Flow", type: "number", unit: "L/min", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "today", name: "Consumption today", type: "number", unit: "L", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "total", name: "Totaliser", type: "number", unit: "m³", decimals: 1, src: { driver: "modbus" } },
  ],
  ptx: () => [
    { key: "bar", name: "Pressure", type: "number", unit: "bar", decimals: 2, history: true, alarms: [{ cond: "LO", limit: 1.5, deadband: 0.05, priority: 3, message: "Low water supply pressure", code: "WT-321" }], src: { driver: "modbus" } },
  ],
  ro: () => [
    { key: "status", name: "RO plant", ...st(["running", "standby", "flush", "fault"]), alarms: [{ cond: "EQ", limit: "fault", priority: 2, message: "RO plant fault", code: "WT-221" }], src: { driver: "modbus" } },
    { key: "permeate", name: "Permeate flow", type: "number", unit: "L/h", decimals: 0, history: true, src: { driver: "modbus" } },
    { key: "cond", name: "Conductivity", type: "number", unit: "µS/cm", decimals: 1, history: true, alarms: [{ cond: "HI", limit: 20, deadband: 0.5, priority: 2, message: "Dialysis water conductivity high", code: "WT-222" }], src: { driver: "modbus" } },
  ],

  // ---------------- SITE ----------------
  // S7/S11: the BMS gateway itself, written by its own monitor, so its health is alarmed and trended like the plant
  gateway: () => [
    { key: "clockSkew", name: "Clock offset from NTP", type: "number", unit: "ms", min: 0, decimals: 0, history: true, alarms: [
      { cond: "HI", limit: 1000, deadband: 200, onDelay: 60, priority: 3, message: "Gateway clock not in step with NTP", code: "SY-101" },
    ], src: { driver: "sim" } },
    { key: "ntp", name: "Time source", ...st(["ok", "unreachable", "not set"]), alarms: [
      { cond: "EQ", limit: "unreachable", onDelay: 600, priority: 4, message: "NTP server not answering", code: "SY-102" },
    ], src: { driver: "sim" } },
    { key: "lag", name: "Event-loop delay (p99)", type: "number", unit: "ms", min: 0, decimals: 0, history: true, alarms: [
      { cond: "HI", limit: 1000, deadband: 200, onDelay: 30, priority: 3, message: "Gateway overloaded (slow to respond)", code: "SY-103" },
    ], src: { driver: "sim" } },
    { key: "field", name: "Field drivers", ...st(["running", "starting", "restarting", "down", "simulator"]), history: true, alarms: [
      { cond: "EQ", limit: "down", priority: 2, message: "Field driver process down: plant values are not updating", code: "SY-201" },
    ], src: { driver: "sim" } },
    { key: "role", name: "Gateway role", ...st(["primary", "standby", "active"]), history: true, src: { driver: "sim" } },
    { key: "uptime", name: "Uptime", type: "number", unit: "h", decimals: 1, src: { driver: "sim" } },
    // S9: is history reaching its store (a PostgreSQL server that is down: held in memory until it answers)
    { key: "historian", name: "Historian", ...st(["ok", "buffering", "off"]), history: true, alarms: [
      { cond: "EQ", limit: "buffering", onDelay: 300, priority: 3, message: "Historian database not reachable: history is held in memory", code: "SY-301" },
    ], src: { driver: "sim" } },
  ],
  weather: () => [
    { key: "temp", name: "Outdoor temperature", type: "number", unit: "°C", decimals: 1, history: true, src: { driver: "http" } },
    { key: "rh", name: "Humidity", type: "number", unit: "%", decimals: 0, history: true, src: { driver: "http" } },
    { key: "wind", name: "Wind speed", type: "number", unit: "m/s", decimals: 1, history: true, src: { driver: "http" } },
    { key: "windDir", name: "Wind direction", type: "number", unit: "°", decimals: 0, src: { driver: "http" } },
    { key: "rain", name: "Rainfall", type: "number", unit: "mm/h", decimals: 1, history: true, src: { driver: "http" } },
    { key: "solar", name: "Solar radiation", type: "number", unit: "W/m²", decimals: 0, history: true, src: { driver: "http" } },
    { key: "aqi", name: "Air quality index", type: "number", decimals: 0, history: true, src: { driver: "http" } },
    { key: "pm25", name: "PM2.5", type: "number", unit: "µg/m³", decimals: 0, src: { driver: "http" } },
    { key: "co2", name: "CO₂", type: "number", unit: "ppm", decimals: 0, src: { driver: "http" } },
    { key: "pressure", name: "Barometric pressure", type: "number", unit: "hPa", decimals: 0, src: { driver: "http" } },
    { key: "cloud", name: "Cloud cover", type: "number", unit: "%", decimals: 0, src: { driver: "http" } },
  ],
};

/** Build a plausible field-bus mapping for documentation / future drivers. */
export function exampleSource(d: DeviceDef, t: PointTemplate, i: number, devIndex: number): PointSource {
  const driver = t.src?.driver ?? "sim";
  switch (driver) {
    case "bacnet":
      return { driver: "sim", object: `${t.type === "number" ? "analog-input" : "multi-state-input"}:${1000 + devIndex * 4 + i}` };
    case "modbus":
      return { driver: "sim", unit: (devIndex % 247) + 1, register: 40001 + i * 2 };
    case "http":
      return { driver: "sim", path: `/api/v1/${d.system}/${d.tag}/${t.key}` };
    case "dali":
      return { driver: "sim", unit: 10 + (devIndex % 20), register: 30001 + i };
    default:
      return { driver: "sim" };
  }
}

export function expandPoints(d: DeviceDef, devIndex: number, startIdx: number): PointDef[] {
  const tpl = TEMPLATES[d.kind];
  if (!tpl) throw new Error(`no template for ${d.kind}`);
  return tpl(d).map((t, i) => ({
    id: `${d.id}.${t.key}`,
    idx: startIdx + i,
    device: d.id,
    key: t.key,
    name: t.name,
    type: t.type,
    unit: t.unit,
    enum: t.enum,
    min: t.min,
    max: t.max,
    decimals: t.decimals,
    writable: t.writable,
    perm: t.perm,
    sbo: t.sbo,
    alarms: t.alarms,
    history: t.history,
    source: exampleSource(d, t, i, devIndex),
  }));
}
