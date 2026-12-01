// Generates packages/shared/src/config/devices.json from building.json using placement rules
// (detector density, the HVAC plant from the tender drawings, DALI fixture spacing, PA speakers, energy topology, water plant).
// Deterministic: re-running produces the same file. Run: npm run gen:devices
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AHUS, CAV_BOXES, CONDENSING_UNITS, EXHAUST_FANS, PA_ZONES, SLD_NODES, SPLIT_ACS, SUB_DBS } from "../packages/shared/src/catalog";
import { CLINICAL_ROOMS } from "../packages/shared/src/criticality";
import { pointInPoly, polyArea, polyBBox, polyCentroid, roomPoly } from "../packages/shared/src/geometry";
import type { BuildingDef, DeviceDef, DeviceKind, FloorId, RoomDef, SystemId } from "../packages/shared/src/types";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfgDir = path.join(here, "../packages/shared/src/config");
const B = JSON.parse(fs.readFileSync(path.join(cfgDir, "building.json"), "utf8")) as BuildingDef;

const devices: DeviceDef[] = [];
const ids = new Set<string>();
function add(d: DeviceDef) {
  if (ids.has(d.id)) throw new Error("duplicate device id " + d.id);
  ids.add(d.id);
  devices.push(d);
}
const short = (roomId: string) => roomId.split("-").slice(1).join("");
const pad = (n: number, w = 3) => String(n).padStart(w, "0");
const counters = new Map<string, number>();
const next = (k: string) => { const n = (counters.get(k) ?? 0) + 1; counters.set(k, n); return n; };

interface RoomCtx { floor: FloorId; room: RoomDef; poly: [number, number][]; area: number; bb: [number, number, number, number]; c: [number, number]; h: number }
const rooms: RoomCtx[] = [];
for (const f of B.floors) for (const r of f.rooms) {
  const poly = roomPoly(r);
  rooms.push({ floor: f.id, room: r, poly, area: polyArea(poly), bb: polyBBox(poly), c: polyCentroid(poly), h: f.height });
}
for (const sb of B.siteFeatures.buildings) for (const r of sb.rooms ?? []) {
  const poly = roomPoly(r);
  rooms.push({ floor: "SITE", room: r, poly, area: polyArea(poly), bb: polyBBox(poly), c: polyCentroid(poly), h: sb.height });
}
const roomOf = (id: string) => rooms.find((r) => r.room.id === id)!;
const signedArea = (p: [number, number][]) => p.reduce((a, [x0, y0], i) => { const [x1, y1] = p[(i + 1) % p.length]; return a + x0 * y1 - x1 * y0; }, 0) / 2;
/**
 * Wall-mounted devices (split ACs, call points, room sensors, panels, wall fans): the point on the room's nearest wall,
 * set `inset` ft into the room and kept `margin` ft clear of the corners, and `face`, the plan direction the device
 * faces (degrees anticlockwise from +x, the wall's inward normal). The 3D view turns the device's model by it.
 */
function wallMount(rc: RoomCtx, p: [number, number], inset = 0.4, margin = 1.2): { p: [number, number]; face: number } {
  const poly = rc.poly, ccw = signedArea(poly) > 0;
  const cands: { d: number; q: [number, number]; face: number }[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (L < 2 * margin + 0.8) continue; // too short to hold a device
    const t = Math.min(1 - margin / L, Math.max(margin / L, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L)));
    const nx = (ccw ? -dy : dy) / L, ny = (ccw ? dx : -dx) / L;
    const on: [number, number] = [a[0] + t * dx, a[1] + t * dy];
    cands.push({ d: Math.hypot(p[0] - on[0], p[1] - on[1]), q: [on[0] + nx * inset, on[1] + ny * inset], face: Math.round((Math.atan2(ny, nx) * 180) / Math.PI) });
  }
  cands.sort((u, v) => u.d - v.d);
  const best = cands.find((c) => pointInPoly(c.q, poly)) ?? cands[0];
  if (!best) return { p, face: 90 };
  return { p: [+best.q[0].toFixed(2), +best.q[1].toFixed(2)], face: best.face === -180 ? 180 : best.face };
}

/** n points spread on a grid inside the room polygon */
function spread(rc: RoomCtx, n: number, inset = 2.5): [number, number][] {
  if (n <= 0) return [];
  const [x0, y0, x1, y1] = rc.bb;
  const w = Math.max(1, x1 - x0 - 2 * inset), h = Math.max(1, y1 - y0 - 2 * inset);
  const cols = Math.max(1, Math.round(Math.sqrt((n * w) / h)));
  const rows = Math.max(1, Math.ceil(n / cols));
  const out: [number, number][] = [];
  for (let r = 0; r < rows && out.length < n; r++)
    for (let c = 0; c < cols && out.length < n; c++) {
      const p: [number, number] = [x0 + inset + (w * (c + 0.5)) / cols, y0 + inset + (h * (r + 0.5)) / rows];
      if (pointInPoly(p, rc.poly)) out.push([+p[0].toFixed(2), +p[1].toFixed(2)]);
    }
  if (!out.length) out.push([+rc.c[0].toFixed(2), +rc.c[1].toFixed(2)]);
  return out;
}
/** positions along a corridor centre-line */
function along(rc: RoomCtx, spacing: number): [number, number][] {
  const [x0, y0, x1, y1] = rc.bb;
  const horiz = x1 - x0 >= y1 - y0;
  const len = horiz ? x1 - x0 : y1 - y0;
  const n = Math.max(1, Math.round(len / spacing));
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const p: [number, number] = horiz ? [x0 + t * (x1 - x0), (y0 + y1) / 2] : [(x0 + x1) / 2, y0 + t * (y1 - y0)];
    if (pointInPoly(p, rc.poly)) out.push([+p[0].toFixed(2), +p[1].toFixed(2)]);
  }
  if (!out.length) out.push([+rc.c[0].toFixed(2), +rc.c[1].toFixed(2)]);
  return out;
}
const longSide = (rc: RoomCtx) => Math.max(rc.bb[2] - rc.bb[0], rc.bb[3] - rc.bb[1]);
const dev = (rc: RoomCtx, sys: SystemId, code: string, kind: DeviceKind, tagPrefix: string, name: string, pos: [number, number], z: number, meta?: Record<string, unknown>, parent?: string): DeviceDef => {
  const sysCode = { fire: "FA", hvac: "HV", lighting: "LT", energy: "EN", pa: "PA", water: "WT", site: "ST" }[sys];
  const n = next(`${rc.floor}.${short(rc.room.id)}.${sysCode}.${code}`);
  const t = next(`${tagPrefix}-${rc.floor}`);
  return {
    id: `${rc.floor}.${short(rc.room.id)}.${sysCode}.${code}${pad(n, 2)}`,
    tag: `${tagPrefix}-${rc.floor}-${pad(t)}`,
    name: `${name} — ${rc.room.name}`,
    system: sys,
    kind,
    floor: rc.floor,
    room: rc.room.id,
    zone: rc.room.zone,
    pos: [pos[0], pos[1], +z.toFixed(1)],
    parent,
    meta,
  };
};

// =============== FIRE ===============
const FA_ZONE_IDS: Record<string, string> = {};
const zoneFloor = (z: string): FloorId => (z.startsWith("GF") ? "GF" : z.startsWith("FF") ? "FF" : z === "RF" ? "RF" : "SITE");
const facpAt = wallMount(roomOf("GF-SEC"), [179.5, 8.5]);
add({ id: "GF.SEC.FA.FACP", tag: "FACP-01", name: "Main Fire Alarm Control Panel", system: "fire", kind: "facp", floor: "GF", room: "GF-SEC", zone: "GF-E", pos: [facpAt.p[0], facpAt.p[1], 5], meta: { ip: "10.20.1.10", model: "Addressable 4-loop panel", loops: 4, face: facpAt.face } });
const CTRL = [
  { id: "GF.ELW.FA.FC1", tag: "FAC-01", floor: "GF" as FloorId, room: "GF-ELW", pos: [5, 8, 5], ip: "10.20.1.11", zones: ["GF-W", "GF-C", "GF-E"] },
  { id: "FF.ELW.FA.FC2", tag: "FAC-02", floor: "FF" as FloorId, room: "FF-ELW", pos: [5, 8, 5], ip: "10.20.1.12", zones: ["FF-W", "FF-C", "FF-E"] },
  { id: "RF.BMS.FA.FC3", tag: "FAC-03", floor: "RF" as FloorId, room: "RF-BMS", pos: [157, 66, 5], ip: "10.20.1.13", zones: ["RF", "SITE"] },
];
for (const c of CTRL) {
  const at = wallMount(roomOf(c.room), [c.pos[0], c.pos[1]]);
  add({ id: c.id, tag: c.tag, name: `Fire Loop Controller ${c.tag}`, system: "fire", kind: "fa-controller", floor: c.floor, room: c.room, pos: [at.p[0], at.p[1], c.pos[2]], parent: "GF.SEC.FA.FACP", meta: { ip: c.ip, zones: c.zones, face: at.face } });
}
const zoneCtrl = (z: string) => CTRL.find((c) => c.zones.includes(z))!.id;
const FA_ZONES = ["GF-W", "GF-C", "GF-E", "FF-W", "FF-C", "FF-E", "RF", "SITE"];
FA_ZONES.forEach((z, i) => {
  const zr = rooms.filter((r) => r.room.zone === z);
  const cx = zr.length ? zr.reduce((a, r) => a + r.c[0], 0) / zr.length : 80;
  const cy = zr.length ? zr.reduce((a, r) => a + r.c[1], 0) / zr.length : 128;
  const id = `${zoneFloor(z)}.ZONE.FA.Z${pad(i + 1, 2)}`;
  FA_ZONE_IDS[z] = id;
  add({ id, tag: `FZ-${pad(i + 1, 2)}`, name: `Fire Zone ${pad(i + 1, 2)} — ${z}`, system: "fire", kind: "fa-zone", floor: zoneFloor(z), zone: z, pos: [+cx.toFixed(1), +cy.toFixed(1), 0], parent: zoneCtrl(z) });
});
let loopAddr = 0;
for (const rc of rooms) {
  const t = rc.room.type;
  const ceil = rc.h - 0.6;
  const parent = FA_ZONE_IDS[rc.room.zone];
  const addr = () => ({ loop: (loopAddr % 2) + 1, address: (loopAddr++ % 126) + 1, controller: zoneCtrl(rc.room.zone) });
  let smoke = 0, heat = 0;
  if (t === "toilet" || t === "lift" || t === "terrace" || t === "roof") { /* none */ }
  else if (t === "stair") smoke = 1;
  else if (t === "plant") heat = Math.max(1, Math.round(rc.area / 350));
  else if (t === "waiting") smoke = Math.max(1, Math.round(rc.area / 600));
  else if (t === "circulation") smoke = Math.max(1, Math.round(longSide(rc) / 30));
  else smoke = Math.min(8, Math.max(1, Math.round(rc.area / 400)));
  if (rc.room.id === "SUP-ENC") { heat = 2; smoke = 1; }
  const sp = t === "circulation" ? along(rc, 30) : spread(rc, smoke);
  sp.slice(0, smoke).forEach((p) => add(dev(rc, "fire", "SD", "smoke", "SD", "Smoke detector", p, ceil, addr(), parent)));
  spread(rc, heat).forEach((p) => add(dev(rc, "fire", "HD", "heat", "HD", "Heat detector", p, ceil, addr(), parent)));
  // manual call points at stairs, corridors, lobbies
  let mcp = 0;
  if (t === "stair") mcp = 1;
  else if (t === "circulation") mcp = Math.max(1, Math.round(longSide(rc) / 60));
  else if (["GF-LOB", "GF-EHL", "FF-WTW"].includes(rc.room.id)) mcp = 1;
  const mp = t === "circulation" ? along(rc, longSide(rc) / Math.max(1, mcp)) : [[rc.bb[0] + 1.2, rc.c[1]] as [number, number]];
  // on a wall (in corridors, the wall nearest the centre-line point)
  mp.slice(0, mcp).forEach((p) => { const at = wallMount(rc, p); add(dev(rc, "fire", "MCP", "mcp", "MCP", "Manual call point", at.p, 4.5, { ...addr(), face: at.face }, parent)); });
  // sounders / flashers
  let snd = 0;
  if (t === "circulation") snd = Math.max(1, Math.round(longSide(rc) / 50));
  else if (["ward", "waiting", "lab", "plant"].includes(t) && rc.area > 300) snd = 1;
  else if (t === "imaging" && rc.area > 300) snd = 1;
  const sd = t === "circulation" ? along(rc, longSide(rc) / Math.max(1, snd)) : spread(rc, snd, 4);
  sd.slice(0, snd).forEach((p) => add(dev(rc, "fire", "SND", "sounder", "SND", "Sounder / beacon", p, Math.min(9, rc.h - 2), addr(), parent)));
}

// =============== HVAC ===============
// The plant on the tender drawings (catalog.ts: AHUS, CONDENSING_UNITS, EXHAUST_FANS, SPLIT_ACS, CAV_BOXES), placed as
// drawn: AHU-01 along the north wall of the west plant room, AHU-02 along the west wall and AHU-03 along the north
// wall of the centre plant room, AHU-04 and AHU-05 side by side in the roof plant room, and the six condensing units
// in a row on the west roof deck. size = [length along the airflow, width, height] in feet; the air enters at the low
// end of the axis.
const AHU_GEOM: Record<string, { pos: [number, number]; size: [number, number, number]; axis: "x" | "y" }> = {
  "GF.AHU1.HV.AHU01": { pos: [12, 85.5], size: [17, 5, 6], axis: "x" },
  "GF.AHU2.HV.AHU02": { pos: [126.5, 71], size: [18, 5.5, 6.5], axis: "y" },
  "GF.AHU2.HV.AHU03": { pos: [133, 86], size: [10.5, 4.5, 5.5], axis: "x" },
  "RF.AHU3.HV.AHU04": { pos: [106.5, 75], size: [20, 5.5, 6.5], axis: "y" },
  "RF.AHU3.HV.AHU05": { pos: [115.5, 75], size: [22, 6, 7], axis: "y" },
};
for (const a of AHUS) {
  const g = AHU_GEOM[a.id];
  add({
    id: a.id, tag: a.tag, name: `Air Handling Unit ${a.tag}`, system: "hvac", kind: "ahu", floor: a.floor, room: a.room, zone: roomOf(a.room).room.zone, pos: [g.pos[0], g.pos[1], 0],
    meta: { area: a.area, cfm: a.cfm, fanKw: a.fanKw, coolKw: a.coolKw, heater: Boolean(a.heaterKw), heaterKw: a.heaterKw, feeder: a.feeder, cus: a.cus, rooms: a.rooms, zones: a.zones, size: g.size, axis: g.axis },
  });
}
// The roof RCP sheet draws the six units in a row at x 50–88 ft, y 66–79 ft, where the solar marking layout puts the
// west PV array: the two sheets disagree. They stand here in the free strip between that array and the roof AHU room
// (x 86–102 ft), one beside the other, long side east–west, until the site confirms where they go.
CONDENSING_UNITS.forEach((c, i) => {
  const a = AHUS.find((x) => x.id === c.ahu)!;
  add({
    id: c.id, tag: c.tag, name: `Condensing Unit ${c.tag} (${a.tag}${c.standby ? " standby" : ""})`, system: "hvac", kind: "cu", floor: "RF", room: "RF-DKW", zone: "RF", pos: [93.5, +(62.5 + i * 5.2).toFixed(1), 0], parent: c.ahu,
    // AHU-03's standby unit is a full-size twin of its duty unit; size = [east–west, north–south, height] ft
    meta: { ahu: c.ahu, standby: Boolean(c.standby), coolKw: a.coolKw, size: [12, 3.8, 4.5] },
  });
});
for (const f of EXHAUST_FANS) {
  const rc = roomOf(f.room);
  const z = f.type === "inline" ? rc.h - 1.2 : 7;
  // inline fans hang in the ceiling void at the room's centre; axial fans are wall propeller fans, on the wall away from
  // the AHU in an AHU room (else the nearest wall)
  let p: [number, number] = [+rc.c[0].toFixed(2), +rc.c[1].toFixed(2)];
  let face: number | undefined;
  if (f.type === "axial") {
    const ahu = AHUS.find((a) => a.room === f.room);
    const g = ahu ? AHU_GEOM[ahu.id].pos : undefined;
    const at = wallMount(rc, g ? [rc.c[0] + (rc.c[0] - g[0]) * 4, rc.c[1] + (rc.c[1] - g[1]) * 4] : rc.c);
    p = at.p;
    face = at.face;
  }
  add({
    id: f.id, tag: f.tag, name: `Exhaust Fan ${f.tag} — ${f.area}`, system: "hvac", kind: "ef", floor: rc.floor, room: f.room, zone: rc.room.zone, pos: [p[0], p[1], +z.toFixed(1)],
    meta: { area: f.area, cfm: f.cfm, type: f.type, serves: f.serves, isolation: Boolean(f.isolation), interlock: f.interlock, face },
  });
}
for (const a of SPLIT_ACS) {
  const rc = roomOf(a.room);
  // high on the room's north wall, as the ceiling plans draw them
  const at = wallMount(rc, [rc.c[0], rc.bb[3] - 0.6]);
  add({
    id: a.id, tag: a.tag, name: `Split AC ${a.tag} — ${a.area}`, system: "hvac", kind: "split", floor: rc.floor, room: a.room, zone: rc.room.zone, pos: [at.p[0], at.p[1], 8],
    meta: { area: a.area, capacity: a.capKw, critical: true, face: at.face },
  });
}
for (const c of CAV_BOXES) {
  const rc = roomOf(c.room);
  add({
    id: c.id, tag: c.tag, name: `CAV Box ${c.tag} — ${c.area}`, system: "hvac", kind: "cav", floor: rc.floor, room: c.room, zone: rc.room.zone, pos: [+rc.c[0].toFixed(2), +(rc.c[1] + 2).toFixed(2), +(rc.h - 1.2).toFixed(1)], parent: c.ahu,
    meta: { area: c.area, cfm: c.cfm, ahu: c.ahu },
  });
}

// Clinical room conditions (F10): a temperature/humidity sensor on the wall of each monitored room (1.5 m), and a
// pressure monitor by the door of each airborne-isolation room (room pressure against the corridor, door contact,
// exhaust fan status), on the BMS Modbus network
for (const rc of rooms) {
  const band = CLINICAL_ROOMS[rc.room.id];
  if (!band) continue;
  const [x0, y0, x1, y1] = rc.bb;
  const wall = ([[x0 + 1.5, (y0 + y1) / 2], [x1 - 1.5, (y0 + y1) / 2], [(x0 + x1) / 2, y0 + 1.5]] as [number, number][]).find((q) => pointInPoly(q, rc.poly)) ?? rc.c;
  const at = wallMount(rc, wall);
  add(dev(rc, "hvac", "RTS", "env", "RTS", "Room conditions sensor", at.p, 5, { band, protocol: "Modbus RTU", face: at.face }));
  if (band === "isolation") {
    // the door is on the corridor side (north, low y)
    const dp = wallMount(rc, [(x0 + x1) / 2 + 3, y0 + 1.2]);
    add(dev(rc, "hvac", "RPM", "dp", "RPM", "Room pressure monitor", dp.p, 6, { setpoint: -8, alarmAt: -2.5, protocol: "Modbus RTU", face: dp.face }));
  }
}

// =============== LIGHTING ===============
const lineFor = (rc: RoomCtx) => {
  if (rc.floor === "SITE") return "SITE";
  if (rc.floor === "RF") return "RF";
  return `${rc.floor}-${rc.c[0] < 100 ? "LS" : "RS"}`;
};
const DALI_LINES = ["GF-LS", "GF-RS", "FF-LS", "FF-RS", "RF", "SITE"];
const daliId = (l: string) => `${l === "SITE" ? "SITE" : l.slice(0, 2)}.DALI.LT.DL${l.replace("-", "")}`;
DALI_LINES.forEach((l, i) => add({ id: daliId(l), tag: `DL-${l}`, name: `DALI Line ${l}`, system: "lighting", kind: "dali-line", floor: (l === "SITE" ? "SITE" : l.slice(0, 2)) as FloorId, pos: [0, 0, 0], meta: { ip: `10.20.3.${11 + i}`, lpdb: `LPDB-${l}` } }));
const B_OUT = polyBBox(B.floors[0].outline);
for (const rc of rooms) {
  const t = rc.room.type;
  if (t === "lift" || t === "roof") continue;
  const line = lineFor(rc);
  let n: number;
  if (t === "circulation") n = Math.max(2, Math.round(longSide(rc) / 9));
  else if (t === "toilet") n = Math.max(1, Math.round(rc.area / 80));
  else if (t === "plant" || t === "store") n = Math.max(2, Math.round(rc.area / 100));
  else if (t === "waiting") n = Math.max(4, Math.round(rc.area / 90));
  else if (t === "stair") n = 3;
  else if (t === "terrace") n = 6;
  else n = Math.max(1, Math.round(rc.area / 64));
  n = Math.min(36, n);
  const watts = t === "plant" || t === "store" ? 36 : t === "circulation" ? 18 : 32;
  // the luminaire that goes with that load: surface battens (along the room's long side) in plant rooms and stores,
  // round downlights in corridors, 600×600 recessed panels elsewhere
  const type = watts === 36 ? "batten" : watts === 18 ? "downlight" : "panel";
  const axis = rc.bb[2] - rc.bb[0] >= rc.bb[3] - rc.bb[1] ? "x" : "y";
  const grp = dev(rc, "lighting", "LG", "lt-group", "LG", "Lighting group", rc.c.map((v) => +v.toFixed(2)) as [number, number], rc.h - 0.3, { fixtures: n, watts, line: `DL-${line}` }, daliId(line));
  add(grp);
  const pts = t === "circulation" ? along(rc, longSide(rc) / n) : spread(rc, n, 2);
  pts.slice(0, n).forEach((p) => add(dev(rc, "lighting", "FX", "fixture", "LT", "Luminaire", p, rc.h - 0.15, { watts, group: grp.id, type, ...(type === "batten" ? { axis } : {}) }, grp.id)));
  if (t !== "stair" && t !== "terrace" && t !== "plant") add(dev(rc, "lighting", "OC", "occ", "OCC", "Occupancy sensor", [rc.c[0] + 1, rc.c[1] + 1], rc.h - 0.2, undefined, grp.id));
  const perimeter = rc.bb[0] < B_OUT[0] + 3 || rc.bb[2] > B_OUT[2] - 3 || rc.bb[1] < B_OUT[1] + 3 || rc.bb[3] > B_OUT[3] - 3 || !!rc.room.doubleHeight;
  if (perimeter && rc.floor !== "SITE" && t !== "stair" && t !== "toilet") add(dev(rc, "lighting", "LX", "lux", "LUX", "Daylight sensor", [rc.c[0] - 1, rc.c[1] - 1], rc.h - 0.2, undefined, grp.id));
}
const EXT = [
  { n: 1, name: "Façade uplights", kw: 1.6, pos: [100, -2] },
  { n: 2, name: "Canopy downlights", kw: 1.2, pos: [40, -4] },
  { n: 3, name: "Bollards & landscape", kw: 0.9, pos: [100, -20] },
  { n: 4, name: "Car park & street poles", kw: 3.2, pos: [60, -30] },
  { n: 5, name: "SIUT signage", kw: 0.6, pos: [140, 90] },
];
for (const e of EXT) add({ id: `SITE.EXT.LT.EXT${e.n}`, tag: `EXT-0${e.n}`, name: `Exterior: ${e.name}`, system: "lighting", kind: "lt-ext", floor: "SITE", zone: "OUT", pos: [e.pos[0], e.pos[1], 0], parent: daliId("SITE"), meta: { kw: e.kw, db: "DB-EXT" } });

// =============== ENERGY ===============
const kindOf: Record<string, DeviceKind> = { grid: "grid", vcb: "vcb", transformer: "transformer", acb: "acb", busbar: "busbar", genset: "genset", inverter: "inverter", mccb: "mccb", pfi: "pfi" };
const locOf = (id: string): { floor: FloorId; room?: string; pos: [number, number, number] } => {
  if (id.startsWith("SITE.WAPDA")) return { floor: "SITE", pos: [265, -21, 0] };
  if (id.startsWith("SITE.TX")) return { floor: "SITE", room: "SUP-ENC", pos: [117, 118, 0] };
  if (id.startsWith("SITE.GEN.EN.GEN1")) return { floor: "SITE", pos: [180.7, 119.2, 0] };
  if (id.startsWith("SITE.GEN.EN.GEN2")) return { floor: "SITE", pos: [180.7, 107.2, 0] };
  if (id.startsWith("SITE.GEN")) return { floor: "SITE", pos: [190, 113, 0] };
  return { floor: "RF", room: "RF-LV", pos: [145.8, 70, 4] };
};
for (const n of SLD_NODES) {
  const l = locOf(n.id);
  add({ id: n.id, tag: n.label, name: `${n.label}${n.sub ? " — " + n.sub : ""}`, system: "energy", kind: kindOf[n.kind], floor: l.floor, room: l.room, zone: l.floor === "RF" ? "RF" : "SITE", pos: l.pos, meta: { rating: n.rating, sld: true } });
}
// S10: the automatic transfer controller that runs CE-02 (in the LV room beside the incomers)
add({ id: "RF.LV.EN.ATS01", tag: "ATS-01", name: "Automatic transfer controller (CE-02)", system: "energy", kind: "ats", floor: "RF", room: "RF-LV", zone: "RF", pos: [147.5, 70, 4], meta: { incomers: ["ACB-I1", "ACB-I2"], gensets: ["GEN-1", "GEN-2"] } });
const METERS = [
  { id: "RF.LV.EN.EMI1", tag: "EM-I1", name: "Energy analyser — Transformer incomer", rating: 1650 },
  { id: "RF.LV.EN.EMI2", tag: "EM-I2", name: "Energy analyser — Generator incomer", rating: 1650 },
  { id: "SITE.GEN.EN.EMG1", tag: "EM-G1", name: "Energy analyser — GEN-1", rating: 800 },
  { id: "SITE.GEN.EN.EMG2", tag: "EM-G2", name: "Energy analyser — GEN-2", rating: 800 },
  { id: "RF.LV.EN.EMPV", tag: "EM-PV", name: "Energy analyser — Solar PV incomer", rating: 150 },
  ...SLD_NODES.filter((n) => /\.F\d\d$/.test(n.id)).map((n) => ({ id: n.meter!, tag: `EM-${n.label}`, name: `Energy analyser — ${n.label}`, rating: n.rating! })),
];
for (const m of METERS) {
  const l = locOf(m.id);
  add({ id: m.id, tag: m.tag, name: m.name, system: "energy", kind: "meter", floor: l.floor, room: l.room, zone: l.floor === "RF" ? "RF" : "SITE", pos: l.pos, meta: { rating: m.rating, main: m.id === "RF.LV.EN.EMI1" || m.id === "RF.LV.EN.EMI2" } });
}
for (const s of SUB_DBS) {
  const rc = rooms.find((r) => r.room.id === s.room)!;
  add({ id: s.id, tag: s.label, name: `${s.label} — ${s.desc}`, system: "energy", kind: "meter", floor: rc.floor, room: rc.room.id, zone: rc.room.zone, pos: [rc.bb[0] + 1, rc.bb[1] + 1, 5], parent: s.feeder, meta: { rating: s.rating, feeder: s.feeder, db: true } });
  add({ id: `${s.id}CB`, tag: `${s.label} INC`, name: `${s.label} incomer breaker`, system: "energy", kind: "mccb", floor: rc.floor, room: rc.room.id, zone: rc.room.zone, pos: [rc.bb[0] + 1, rc.bb[1] + 1.5, 5], parent: s.feeder, meta: { rating: s.rating, db: s.id } });
}
add({ id: "GF.UPS.EN.UPS1", tag: "UPS-GF", name: "UPS 15 kVA — Ground floor critical", system: "energy", kind: "ups", floor: "GF", room: "GF-UPS", zone: "GF-C", pos: [118, 62, 3], parent: "RF.LV.EN.F05", meta: { kva: 15 } });
add({ id: "FF.IT.EN.UPS2", tag: "UPS-FF", name: "UPS 15 kVA — First floor critical", system: "energy", kind: "ups", floor: "FF", room: "FF-IT", zone: "FF-W", pos: [34.5, 61.8, 3], parent: "RF.LV.EN.F06", meta: { kva: 15 } });

// =============== PUBLIC ADDRESS ===============
const paAt = wallMount(roomOf("GF-SEC"), [180, 5]);
add({ id: "GF.SEC.PA.SYS", tag: "PA-SYS", name: "PA/VA System Controller", system: "pa", kind: "pa-system", floor: "GF", room: "GF-SEC", zone: "GF-E", pos: [paAt.p[0], paAt.p[1], 4], meta: { ip: "10.20.4.10", channels: 9, face: paAt.face } });
PA_ZONES.forEach((z) => {
  const zr = rooms.filter((r) => r.room.zone === z.zone);
  const cx = zr.length ? zr.reduce((a, r) => a + r.c[0], 0) / zr.length : 90;
  const cy = zr.length ? zr.reduce((a, r) => a + r.c[1], 0) / zr.length : -25;
  add({ id: `${zoneFloor(z.zone === "OUT" ? "SITE" : z.zone)}.ZONE.PA.${z.id.replace("PA-", "")}`, tag: z.id, name: `PA ${z.id} — ${z.label}`, system: "pa", kind: "pa-zone", floor: zoneFloor(z.zone === "OUT" ? "SITE" : z.zone), zone: z.zone, pos: [+cx.toFixed(1), +cy.toFixed(1), 0], parent: "GF.SEC.PA.SYS", meta: { label: z.label, amp: `AMP-${z.id.slice(-2)}`, watts: 240 } });
});
for (const rc of rooms) {
  const t = rc.room.type;
  let n = 0;
  if (["waiting", "circulation", "ward", "lab"].includes(t)) n = Math.max(1, Math.round(rc.area / 400));
  else if (["clinical", "office", "imaging", "utility", "store", "it", "control", "plant", "electrical", "stair", "terrace"].includes(t)) n = 1;
  n = Math.min(6, n);
  const pts = t === "circulation" ? along(rc, longSide(rc) / Math.max(1, n)) : spread(rc, n, 3);
  pts.slice(0, n).forEach((p) => add(dev(rc, "pa", "SPK", "speaker", "SPK", "Ceiling speaker", p, rc.h - 0.4, { watts: 6, type: "ceiling" })));
}
const OUT_SPK: [number, number][] = [[-20, -20], [30, -22], [80, -22], [140, -22], [190, -22], [235, 20]];
OUT_SPK.forEach((p, i) => add({ id: `SITE.OUT.PA.HORN${pad(i + 1, 2)}`, tag: `HORN-${pad(i + 1, 2)}`, name: `Outdoor horn speaker ${i + 1}`, system: "pa", kind: "speaker", floor: "SITE", zone: "OUT", pos: [p[0], p[1], 14], meta: { watts: 30, type: "horn" } }));

// =============== WATER ===============
add({ id: "SITE.WH1.WT.UGT1", tag: "UGT-01", name: "Underground water tank UGT-01", system: "water", kind: "tank", floor: "SITE", room: "SUP-WH1", zone: "SITE", pos: [40, 128, -6], meta: { capacity: 60000, depth: 11.5 } });
add({ id: "SITE.WH2.WT.UGT2", tag: "UGT-02", name: "Underground water tank UGT-02", system: "water", kind: "tank", floor: "SITE", room: "SUP-WH2", zone: "SITE", pos: [65.5, 128, -6], meta: { capacity: 60000, depth: 11.5 } });
add({ id: "RF.BMW.WT.OHWT", tag: "OHWT-01", name: "Overhead water tank OHWT-01", system: "water", kind: "tank", floor: "RF", room: "RF-BMW", zone: "RF", pos: [130.5, 75.5, 13], meta: { capacity: 22000, height: 7 } });
add({ id: "SITE.PMP.WT.P01", tag: "P-01", name: "Transfer pump P-01 (duty)", system: "water", kind: "pump", floor: "SITE", room: "SUP-PMP", zone: "SITE", pos: [7, 116, 0], meta: { kw: 5.5, role: "duty" } });
add({ id: "SITE.PMP.WT.P02", tag: "P-02", name: "Transfer pump P-02 (standby)", system: "water", kind: "pump", floor: "SITE", room: "SUP-PMP", zone: "SITE", pos: [13, 116, 0], meta: { kw: 5.5, role: "standby" } });
add({ id: "SITE.PMP.WT.V01", tag: "V-01", name: "Municipal inlet valve V-01", system: "water", kind: "valve", floor: "SITE", room: "SUP-PMP", zone: "SITE", pos: [3, 126, 0] });
add({ id: "RF.BMW.WT.V02", tag: "V-02", name: "Building supply valve V-02", system: "water", kind: "valve", floor: "RF", room: "RF-BMW", zone: "RF", pos: [124, 63, 1] });
add({ id: "SITE.PMP.WT.V03", tag: "V-03", name: "Landscape irrigation valve V-03", system: "water", kind: "valve", floor: "SITE", room: "SUP-PMP", zone: "SITE", pos: [17, 126, 0] });
add({ id: "RF.BMW.WT.FM01", tag: "FM-01", name: "Building supply flow meter FM-01", system: "water", kind: "flowmeter", floor: "RF", room: "RF-BMW", zone: "RF", pos: [126, 63, 1] });
add({ id: "SITE.PMP.WT.FM02", tag: "FM-02", name: "Municipal inflow meter FM-02", system: "water", kind: "flowmeter", floor: "SITE", room: "SUP-PMP", zone: "SITE", pos: [5, 128, 0] });
add({ id: "RF.BMW.WT.PT01", tag: "PT-01", name: "Supply pressure transmitter PT-01", system: "water", kind: "ptx", floor: "RF", room: "RF-BMW", zone: "RF", pos: [128, 63, 1] });
add({ id: "FF.RO.WT.RO01", tag: "RO-01", name: "Dialysis RO water plant", system: "water", kind: "ro", floor: "FF", room: "FF-RO", zone: "FF-W", pos: [11.9, 82, 0], meta: { capacity: "2 m³/h", stages: 2 } });

// =============== SITE ===============
// S7/S11: the BMS gateway itself (server in the BMS room)
add({ id: "RF.BMS.ST.GW01", tag: "BMS-GW", name: "BMS gateway (server)", system: "site", kind: "gateway", floor: "RF", room: "RF-BMS", zone: "RF", pos: [151, 66, 4], meta: { role: "primary" } });
add({ id: "RF.ROOF.ST.WX01", tag: "WX-01", name: "Weather station WX-01", system: "site", kind: "weather", floor: "RF", room: "RF-DKE", zone: "RF", pos: [196, 90, 0], meta: { provider: "OpenWeatherMap (simulated)" } });

const out = { version: 1, generated: "tools/gen-devices.ts", devices };
fs.writeFileSync(path.join(cfgDir, "devices.json"), JSON.stringify(out));
const by = devices.reduce<Record<string, number>>((m, d) => ((m[d.system] = (m[d.system] ?? 0) + 1), m), {});
const kinds = devices.reduce<Record<string, number>>((m, d) => ((m[d.kind] = (m[d.kind] ?? 0) + 1), m), {});
console.log("devices", devices.length, by);
console.log(kinds);
