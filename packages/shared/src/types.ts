// Core domain types shared by gateway (server) and HMI (client).

export type SystemId = "fire" | "hvac" | "lighting" | "energy" | "pa" | "water" | "site";
export type FloorId = "GF" | "FF" | "RF" | "SITE";
export type Priority = 1 | 2 | 3 | 4;
export type Quality = "good" | "stale" | "bad" | "manual" | "init";
export type Scalar = number | boolean | string | null;

export const QUALITY_CODES: Quality[] = ["good", "stale", "bad", "manual", "init"];

export interface TagValue {
  v: Scalar;
  q: Quality;
  t: number; // epoch ms
}

// ---------- building geometry (feet, origin SW outer corner) ----------
export type Pt = [number, number];
export interface RoomDef {
  id: string;
  name: string;
  type: RoomType;
  zone: string;
  rect?: [number, number, number, number];
  poly?: Pt[];
  doubleHeight?: [number, number, number, number];
  beds?: number;
}
export type RoomType =
  | "plant" | "toilet" | "stair" | "clinical" | "lift" | "electrical" | "waiting" | "circulation"
  | "it" | "imaging" | "lab" | "office" | "store" | "ward" | "utility" | "terrace" | "roof" | "control";
export interface FloorDef {
  id: Exclude<FloorId, "SITE">;
  name: string;
  short: string;
  elevation: number;
  height: number;
  area: number;
  outline: Pt[];
  voids: [number, number, number, number][];
  rooms: RoomDef[];
  penthouse?: Pt[];
  stairHead?: Pt[];
  solar?: { id: string; rows: [number, number, number, number, string][] }[];
  tank?: { id: string; rect: [number, number, number, number]; height: number };
}
export interface SiteBuildingDef {
  id: string;
  name: string;
  rect: [number, number, number, number];
  height: number;
  rooms?: RoomDef[];
}
export interface BuildingDef {
  id: string;
  name: string;
  site: string;
  units: "ft";
  location: { lat: number; lon: number; tz: string };
  floors: FloorDef[];
  canopies: { id: string; rect: [number, number, number, number]; z: number; t: number }[];
  siteFeatures: {
    boundary: Pt[];
    roads: { id: string; poly: Pt[] }[];
    parking: { id: string; x0: number; x1: number; y: number; depth: number; bays: number }[];
    buildings: SiteBuildingDef[];
    ugTanks: { id: string; name: string; rect: [number, number, number, number]; depth: number }[];
    equipment: { id: string; kind: string; name: string; rect: [number, number, number, number] }[];
    trench: Pt[];
    trees: Pt[];
  };
}

// ---------- devices & points ----------
export type PointType = "bool" | "number" | "enum" | "string";
export type AlarmCond = "HI" | "HIHI" | "LO" | "LOLO" | "EQ" | "NEQ" | "TRUE" | "FALSE";

export type AlarmCategory = "maintenance" | "disablement";

export interface AlarmDef {
  cond: AlarmCond;
  limit?: number | string | boolean;
  priority: Priority;
  message: string; // may contain {device} {room} {value}
  deadband?: number;
  /** seconds the condition must hold before the alarm is raised (ISA-18.2 on-delay) */
  onDelay?: number;
  /** seconds the condition must stay clear before the alarm returns to normal (off-delay, stops chattering) */
  offDelay?: number;
  /** values that tell nothing about this condition (e.g. "offline"): the alarm keeps its state instead of returning to normal */
  holdOn?: Scalar[];
  code?: string;
  /**
   * Not an operator alarm (ISA-18.2 "alert"): `maintenance` items go to the maintenance queue (a lamp, a filter, a
   * service interval) and `disablement` items to the overrides register (a detector disabled during works). They
   * never sound, never count as alarms, never open incidents, and clear by themselves when the condition does.
   */
  category?: AlarmCategory;
  /** priority before the room's criticality raised it (set only when it was raised) */
  base?: Priority;
  /** why this instance has its priority (e.g. "Patient-critical room") */
  why?: string;
}

export interface PointDef {
  id: string; // `${deviceId}.${key}`
  idx: number; // registry index (wire id)
  device: string;
  key: string;
  name: string;
  type: PointType;
  unit?: string;
  enum?: string[];
  min?: number;
  max?: number;
  decimals?: number;
  writable?: boolean;
  perm?: Permission; // permission needed to write
  sbo?: boolean; // select-before-operate required
  alarms?: AlarmDef[];
  history?: boolean;
  source: PointSource;
}

export interface PointSource {
  /** `calc`: computed by the gateway from other points (forecasts, autonomy), whatever the field driver */
  driver: "sim" | "bacnet" | "modbus" | "http" | "dali" | "calc";
  // Examples of real mappings kept for integration docs:
  object?: string; // bacnet object e.g. "binary-input:1201"
  unit?: number; // modbus unit id
  register?: number; // modbus register
  path?: string; // http api path
}

export interface DeviceDef {
  id: string; // e.g. "GF.EMR.FA.SD01"
  tag: string; // e.g. "SD-GF-031"
  name: string;
  system: SystemId;
  kind: DeviceKind;
  floor: FloorId;
  room?: string;
  zone?: string;
  pos?: [number, number, number]; // ft x, ft y, ft above floor
  parent?: string;
  meta?: Record<string, unknown>;
}

export type DeviceKind =
  // fire
  | "facp" | "fa-controller" | "fa-zone" | "smoke" | "heat" | "mcp" | "sounder"
  // hvac: air handling units and their condensing units, split ACs, exhaust fans, CAV boxes, clinical room sensors
  | "ahu" | "cu" | "split" | "ef" | "cav" | "env" | "dp"
  // lighting
  | "lt-group" | "fixture" | "occ" | "lux" | "lt-ext" | "dali-line"
  // energy
  | "grid" | "vcb" | "transformer" | "acb" | "busbar" | "mccb" | "meter" | "genset" | "inverter" | "pfi" | "ups" | "ats"
  // pa
  | "pa-system" | "pa-zone" | "speaker"
  // water
  | "tank" | "pump" | "valve" | "flowmeter" | "ptx" | "ro"
  // the BMS itself (S7, S11): the gateway's health as points
  | "gateway"
  // site
  | "weather";

export interface DevicesFile {
  version: number;
  generated: string;
  devices: DeviceDef[];
}

// ---------- alarms ----------
export type AlarmState = "UNACK_ACTIVE" | "ACK_ACTIVE" | "UNACK_RTN" | "SHELVED";
export interface Alarm {
  id: string; // `${pointId}:${cond}`
  point: string;
  device: string;
  system: SystemId;
  floor: FloorId;
  room?: string;
  zone?: string;
  priority: Priority;
  message: string;
  code?: string;
  value: Scalar;
  state: AlarmState;
  activeAt: number;
  ackAt?: number;
  ackBy?: string;
  rtnAt?: number;
  shelvedUntil?: number;
  count: number;
  /** maintenance or disablement item rather than an operator alarm (see AlarmDef.category) */
  category?: AlarmCategory;
  /** work order raised for it (maintenance items) */
  wo?: string;
}

export interface BmsEvent {
  id: number;
  t: number;
  kind: "alarm" | "rtn" | "ack" | "command" | "login" | "system" | "automation" | "scenario" | "shelve" | "note" | "shift" | "escalation";
  system?: SystemId;
  user?: string;
  text: string;
  device?: string;
  priority?: Priority;
}

// ---------- maintenance work orders (F7) ----------
/** open → in progress ⇄ on hold → done; cancelled from any open state; a supervisor can reopen a closed order */
export type WoStatus = "open" | "in-progress" | "on-hold" | "done" | "cancelled";
/** what raised it: an operator alarm, a maintenance item, an HVAC insight, or a person */
export type WoSource = "alarm" | "maintenance" | "insight" | "manual";
export interface WoEntry {
  t: number;
  user: string;
  kind: "created" | "status" | "assign" | "note" | "system";
  text: string;
}
export interface WorkOrder {
  id: string;
  title: string;
  status: WoStatus;
  priority: Priority;
  system: SystemId;
  team: string;
  device?: string;
  room?: string;
  floor?: FloorId;
  source: WoSource;
  /** the alarm id or insight key it was raised from */
  ref?: string;
  code?: string;
  createdAt: number;
  createdBy: string;
  /** when it should be done by, from its priority */
  due: number;
  assignee?: string;
  startedAt?: number;
  doneAt?: number;
  closedBy?: string;
  /** when the BMS saw the fault clear (the lamp reports OK again): evidence for whoever closes the order */
  clearedAt?: number;
  log: WoEntry[];
  /** the site CMMS's copy, when a CMMS webhook is configured */
  cmms?: { sentAt?: number; ref?: string; error?: string };
  /** made up for the demo's history, never in a real installation */
  synthetic?: boolean;
}

// ---------- shift log and handover (F6) ----------
export type ShiftId = "N" | "M" | "E";
export interface ShiftInfo {
  /** e.g. 2026-11-25-M */
  key: string;
  id: ShiftId;
  label: string;
  from: number;
  to: number;
}
export type ShiftTag = "general" | "plant" | "safety" | "maintenance" | "visitor";
export interface ShiftEntry {
  id: number;
  t: number;
  shift: string;
  user: string;
  tag: ShiftTag;
  text: string;
}
/** what the incoming shift needs: the plant as it stands, and what happened during the shift (built by the gateway) */
export interface HandoverReport {
  shift: ShiftInfo;
  generatedAt: number;
  now: {
    incidents: { id: string; title: string; where: string; priority: Priority; state: "active" | "cleared"; acked: boolean; openedAt: number }[];
    active: Record<Priority, number>;
    unacked: Record<Priority, number>;
    standing: number;
    overrides: { kind: "manual" | "shelved" | "disabled" | "schedule"; what: string; where?: string; since?: number; by?: string }[];
    workorders: { open: number; inProgress: number; onHold: number; overdue: { id: string; title: string; team: string; due: number }[] };
    clinical: { room: string; issue: string }[];
    supply: { source: "WAPDA" | "Generators" | "None"; detail: string };
    water: { tank: string; level: number; eta: number | null }[];
    maintenance: { items: number; withoutOrder: number };
  };
  during: {
    alarms: { total: number; byPriority: Record<Priority, number>; perTenMin: number; peak: number; floods: number; p1AckMedianS: number | null; top: { message: string; device: string; n: number }[] };
    incidents: { opened: { id: string; title: string; priority: Priority; openedAt: number }[]; closed: { id: string; title: string; closedAt: number }[] };
    outages: { id: string; start: number; transferS?: number; minutes: number }[];
    workorders: { opened: { id: string; title: string; team: string; priority: Priority }[]; closed: { id: string; title: string; status: WoStatus }[] };
    commands: number;
    log: ShiftEntry[];
  };
}
export interface Handover {
  id: string;
  shift: ShiftInfo;
  report: HandoverReport;
  by: string;
  at: number;
  note?: string;
  acceptedBy?: string;
  acceptedAt?: number;
  acceptNote?: string;
}

// ---------- escalation to on-call staff (F5) ----------
export type Channel = "sms" | "whatsapp" | "email";
export interface OnCallPerson {
  id: string;
  name: string;
  role: string;
  team: string;
  phone?: string;
  email?: string;
  channels: Channel[];
}
/** level 1 the duty engineer of the shift, level 2 the lead of the team that fixes it, level 3 the facilities manager */
export interface OnCallRoster {
  /** an example roster: the site replaces it (data/oncall.json) with its own staff and numbers */
  example: boolean;
  people: OnCallPerson[];
  duty: Record<ShiftId, string>;
  leads: Record<string, string>;
  manager: string;
}
export interface OutboxMessage {
  id: string;
  t: number;
  incident: string;
  level: 1 | 2 | 3 | 0;
  /** person id and name, and where it goes */
  to: string;
  name: string;
  channel: Channel;
  address: string;
  text: string;
  /** held: kept in the outbox, not sent (no messaging gateway, or not switched to live) */
  status: "held" | "sent" | "failed";
  error?: string;
  /** someone confirmed the person responded (called back, on the way) */
  respondedAt?: number;
  respondedBy?: string;
}

// ---------- 3D performance (G4) ----------
/** one run of the HMI's 3D benchmark on one device, kept by the gateway so the site can compare its machines */
export interface Bench3D {
  id: string;
  at: number;
  user?: string;
  /** a name given on the device (e.g. "Control room PC 1"), else empty */
  device: string;
  preset: "low" | "medium" | "high" | "control";
  seconds: number;
  frames: number;
  fps: number;
  /** frame times, ms */
  p50: number;
  p95: number;
  p99: number;
  /** frames over 50 ms */
  slow: number;
  renderer: string;
  canvas: [number, number];
  dpr: number;
  screen: [number, number];
  ua: string;
  verdict: "smooth" | "ok" | "slow";
}

// ---------- audit journal ----------
/** where the journal's hash chain breaks: a line edited, deleted, inserted or cut short */
export interface AuditBreak {
  file: string;
  line: number;
  reason: string;
}
/** result of reading the whole journal and checking every record's signature and link */
export interface AuditCheck {
  ok: boolean;
  records: number;
  files: number;
  /** last sequence number and signature: where the next record chains on */
  n: number;
  head: string;
  firstAt?: number;
  lastAt?: number;
  breaks: AuditBreak[];
  checkedAt: number;
  ms: number;
}
/** a signed-in console, as administrators see it */
export interface SessionInfo {
  sid: string;
  username: string;
  name: string;
  role: Role;
  ip?: string;
  createdAt: number;
  lastInput: number;
  demo?: boolean;
  /** this request's own session */
  current?: boolean;
}

export interface AuditStatus {
  records: number;
  head: string;
  /** set while records cannot be written (disk full, permissions) */
  error: string | null;
  check: AuditCheck | null;
}

// ---------- commands ----------
export type Permission = "view" | "ack" | "operate" | "supervise" | "admin";
export type Role = "admin" | "supervisor" | "operator" | "management" | "viewer";

export interface CommandRequest {
  id: string;
  op: "write" | "action" | "select";
  point?: string; // for write
  value?: Scalar;
  device?: string; // for action
  action?: string;
  args?: Record<string, unknown>;
  sbo?: string; // token from select
}
export type CommandStatus = "pending" | "selected" | "confirmed" | "rejected" | "failed" | "timeout";
export interface CommandResult {
  id: string;
  status: CommandStatus;
  reason?: string;
  /** refused because the console was idle too long: confirm the user, then repeat */
  reauth?: boolean;
  sbo?: string;
  expiresAt?: number;
}

// ---------- automation (cause & effect) ----------
export interface CEStep {
  id: string;
  label: string;
  system: SystemId | "lift" | "access";
  status: "pending" | "done" | "skipped" | "failed";
  t?: number;
}
export interface CERun {
  id: string;
  rule: string;
  title: string;
  trigger: string;
  zone?: string;
  floor?: FloorId;
  startedAt: number;
  steps: CEStep[];
  active: boolean;
}

export interface UserInfo {
  username: string;
  name: string;
  role: Role;
}

/** Building vitals for the sign-in screen: aggregates only, no device or location detail. */
export interface PublicSummary {
  /** simulated site clock (ms since epoch) and its speed factor */
  time: number;
  speed: number;
  weather: { t: number; rh: number };
  supply: "grid" | "generator" | "transfer" | "none";
  /** building demand (grid + generator + solar), kW */
  demandKw: number;
  solarKw: number;
  solarKwp: number;
  hvac: { running: number; total: number; avgT: number };
  lighting: { on: number; total: number; level: number };
  water: { ohwt: number; ugt: number };
  pa: { onAir: boolean };
  fire: string;
  /** active (unshelved) alarm counts for P1..P4 */
  alarms: [number, number, number, number];
  /** highest active alarm priority per system; a system that is absent is normal */
  systems: Partial<Record<SystemId, Priority>>;
  devices: number;
  points: number;
}

/** What kind of event an incident is: decides how alarms are grouped and what the operator is told. */
export type IncidentKind = "fire" | "power" | "overload" | "water" | "hvac" | "pa" | "general";
export interface IncidentEntry {
  t: number;
  kind: "alarm" | "rtn" | "ack" | "automation" | "command" | "note" | "system";
  text: string;
  user?: string;
  alarm?: string;
}
/**
 * An incident groups the alarms of one event (a fire, a supply failure, a pump trip) with its timeline,
 * so the operator handles the event, not each alarm. Built by the gateway; every console sees the same one.
 */
export interface Incident {
  id: string;
  kind: IncidentKind;
  system: SystemId;
  title: string;
  /** room and zone, or floor */
  where: string;
  floor?: FloorId;
  zone?: string;
  room?: string;
  /** device of the first alarm (for Locate) */
  device?: string;
  priority: Priority;
  state: "active" | "cleared";
  /** nothing left to acknowledge */
  acked: boolean;
  openedAt: number;
  updatedAt: number;
  clearedAt?: number;
  closedAt?: number;
  /** the first alarm: the cause */
  root: string;
  alarms: string[];
  /** members that are designed consequences of the cause (expected, not new problems) */
  expected: string[];
  /** linked cause-and-effect run */
  ce?: string;
  timeline: IncidentEntry[];
}
