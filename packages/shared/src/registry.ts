// Registry: expands devices.json into the full point table. Gateway and HMI expand the
// same file the same way, so point `idx` values (used on the wire) always agree.
import { expandPoints } from "./templates";
import type { DeviceDef, PointDef, SystemId } from "./types";

export interface Registry {
  hash: string;
  devices: DeviceDef[];
  points: PointDef[];
  deviceById: Map<string, DeviceDef>;
  pointById: Map<string, PointDef>;
  pointsByDevice: Map<string, PointDef[]>;
  devicesBySystem: Map<SystemId, DeviceDef[]>;
  devicesByRoom: Map<string, DeviceDef[]>;
}

export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function buildRegistry(devices: DeviceDef[]): Registry {
  const points: PointDef[] = [];
  const deviceById = new Map<string, DeviceDef>();
  const pointById = new Map<string, PointDef>();
  const pointsByDevice = new Map<string, PointDef[]>();
  const devicesBySystem = new Map<SystemId, DeviceDef[]>();
  const devicesByRoom = new Map<string, DeviceDef[]>();
  devices.forEach((d, di) => {
    deviceById.set(d.id, d);
    const ps = expandPoints(d, di, points.length);
    pointsByDevice.set(d.id, ps);
    for (const p of ps) {
      points.push(p);
      pointById.set(p.id, p);
    }
    if (!devicesBySystem.has(d.system)) devicesBySystem.set(d.system, []);
    devicesBySystem.get(d.system)!.push(d);
    if (d.room) {
      if (!devicesByRoom.has(d.room)) devicesByRoom.set(d.room, []);
      devicesByRoom.get(d.room)!.push(d);
    }
  });
  const hash = fnv1a(points.map((p) => p.id).join("|"));
  return { hash, devices, points, deviceById, pointById, pointsByDevice, devicesBySystem, devicesByRoom };
}

export const pid = (deviceId: string, key: string) => `${deviceId}.${key}`;
