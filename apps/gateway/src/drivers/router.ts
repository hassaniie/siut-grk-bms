import type { DeviceDef, PointDef, Scalar } from "@bms/shared";
import type { TagDB } from "../core/tagdb";
import type { Driver, DriverResult } from "./driver";
import type { FieldSupervisor } from "./field-supervisor";
import type { SimulatorDriver } from "./sim-driver";

/**
 * The gateway's one driver, routing each point to what serves it: the field drivers for points in field.json, the
 * simulator for the rest (demo, or systems not connected yet). Commissioning connects one device at a time.
 */
export class FieldRouter implements Driver {
  readonly name: string;
  constructor(private sim: SimulatorDriver | null, private field: FieldSupervisor | null, private db: TagDB) {
    this.name = sim && field ? "simulator + field" : field ? "field" : "simulator";
  }
  async start() {
    await this.sim?.start();
    this.field?.start();
  }
  async stop() {
    this.field?.stop();
    await this.sim?.stop();
  }
  write(point: PointDef, value: Scalar, user: string): Promise<DriverResult> {
    if (this.field && this.db.isFieldPoint(point.idx)) return this.field.write(point.id, value);
    if (this.sim) return this.sim.write(point, value, user);
    return Promise.resolve({ ok: false, reason: "No field connection serves this point" });
  }
  async action(device: DeviceDef | undefined, system: string | undefined, action: string, args: Record<string, unknown>, user: string): Promise<DriverResult> {
    // panel commands mapped in field.json go to the real device (the BACnet fire panel); the rest to the simulator
    const route = this.field?.routeAction(device?.id, action, typeof args.device === "string" ? args.device : device?.id);
    if (route && "refuse" in route) return { ok: false, reason: route.refuse };
    if (route && this.field) {
      const r = await this.field.action(route, user);
      // the plant has done it; the BMS's own side follows: its fire alarms acknowledged on "ack", cause & effect
      // restored on "reset", the devices still simulated silenced or reset with the panel
      if (r.ok && this.sim) await this.sim.action(device, system, action, { ...args, fromField: true }, user).catch(() => undefined);
      return r;
    }
    if (this.sim) return this.sim.action(device, system, action, args, user);
    return { ok: false, reason: "No field driver handles this action yet" };
  }
}
