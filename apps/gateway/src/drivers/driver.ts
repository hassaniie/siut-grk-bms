import type { DeviceDef, PointDef, Scalar } from "@bms/shared";

export interface DriverResult {
  ok: boolean;
  reason?: string;
}

/**
 * Field driver contract. The gateway talks to the plant only through drivers.
 * Today: SimulatorDriver. Later: BACnet (fire panel via PLC), Modbus RTU (energy analysers,
 * gensets, DALI/water PLCs), vendor HTTP APIs (VRF, PA, SolaX) — each writes values into the
 * TagDB using the `source` mapping in devices.json, so the HMI never changes.
 */
export interface Driver {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  write(point: PointDef, value: Scalar, user: string): Promise<DriverResult>;
  action(device: DeviceDef | undefined, system: string | undefined, action: string, args: Record<string, unknown>, user: string): Promise<DriverResult>;
}
