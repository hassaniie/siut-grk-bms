import type { BuildingDef, DeviceDef, DeviceKind, FloorId, PointDef, Registry, RoomDef, Scalar, SystemId } from "@bms/shared";
import { findRoom, polyArea, polyBBox, polyCentroid, roomPoly } from "@bms/shared";
import type { AlarmEngine } from "../core/alarms";
import type { SimClock } from "../core/clock";
import type { EventLog } from "../core/events";
import type { TagDB } from "../core/tagdb";

export interface RoomInfo {
  id: string;
  room: RoomDef;
  floor: FloorId;
  area: number;
  bb: [number, number, number, number];
  c: [number, number];
  height: number;
  perimeter: boolean;
}

export interface WriteResult {
  ok: boolean;
  reason?: string;
}

export interface SimModule {
  name: SystemId | "weather" | "occupancy";
  init(): void;
  step(dt: number, now: number): void;
  /** handle a write to a writable point; resolve true when applied */
  write?(p: PointDef, v: Scalar, user: string): Promise<WriteResult> | WriteResult;
  action?(device: DeviceDef | undefined, action: string, args: Record<string, unknown>, user: string): Promise<WriteResult> | WriteResult;
}

/** Shared simulation context: registry, tag DB, clock and fast lookups. */
export class SimCtx {
  readonly rooms = new Map<string, RoomInfo>();
  /** cross-module hooks (set by modules) */
  power = { feederLive: (_feeder: string) => true };
  constructor(
    readonly reg: Registry,
    readonly db: TagDB,
    readonly clock: SimClock,
    readonly building: BuildingDef,
    readonly events: EventLog,
    readonly alarms: AlarmEngine,
  ) {
    const out = polyBBox(building.floors[0].outline);
    for (const f of building.floors)
      for (const r of f.rooms) {
        const poly = roomPoly(r);
        const bb = polyBBox(poly);
        this.rooms.set(r.id, {
          id: r.id, room: r, floor: f.id, area: polyArea(poly), bb, c: polyCentroid(poly), height: f.height,
          perimeter: bb[0] < out[0] + 3 || bb[2] > out[2] - 3 || bb[1] < out[1] + 3 || bb[3] > out[3] - 3 || !!r.doubleHeight,
        });
      }
    for (const sb of building.siteFeatures.buildings)
      for (const r of sb.rooms ?? []) {
        const poly = roomPoly(r);
        this.rooms.set(r.id, { id: r.id, room: r, floor: "SITE", area: polyArea(poly), bb: polyBBox(poly), c: polyCentroid(poly), height: sb.height, perimeter: true });
      }
  }
  devices(kind: DeviceKind): DeviceDef[] {
    return this.reg.devices.filter((d) => d.kind === kind);
  }
  device(id: string): DeviceDef {
    const d = this.reg.deviceById.get(id);
    if (!d) throw new Error("unknown device " + id);
    return d;
  }
  /** idx of a device point */
  p(deviceId: string, key: string): number {
    const p = this.reg.pointById.get(`${deviceId}.${key}`);
    if (!p) throw new Error(`unknown point ${deviceId}.${key}`);
    return p.idx;
  }
  roomName(id?: string): string {
    if (!id) return "";
    return this.rooms.get(id)?.room.name ?? findRoom(this.building, id)?.room.name ?? id;
  }
  log(system: SystemId, text: string, user = "system", kind: "command" | "automation" | "system" = "system") {
    this.events.add({ kind, system, user, text });
  }
  /** local (PKT) time string hh:mm */
  hhmm(t = this.clock.now()): string {
    const d = new Date(t + 5 * 3600_000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }
  stamp(t = this.clock.now()): string {
    const d = new Date(t + 5 * 3600_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} ${this.hhmm(t)}`;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** realistic field-bus latency */
export const latency = () => sleep(250 + Math.random() * 650);
