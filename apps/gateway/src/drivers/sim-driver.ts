import type { DeviceDef, PointDef, Scalar } from "@bms/shared";
import type { Simulator } from "../sim";
import type { Driver, DriverResult } from "./driver";

export class SimulatorDriver implements Driver {
  readonly name = "simulator";
  constructor(private sim: Simulator, private tickMs: number) {}
  async start() {
    this.sim.init();
    this.sim.start(this.tickMs);
  }
  async stop() {
    this.sim.stop();
  }
  write(point: PointDef, value: Scalar, user: string): Promise<DriverResult> {
    return this.sim.write(point, value, user);
  }
  action(device: DeviceDef | undefined, system: string | undefined, action: string, args: Record<string, unknown>, user: string): Promise<DriverResult> {
    return this.sim.action(device, system, action, args, user);
  }
}
