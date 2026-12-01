import type { Permission, Priority, Role, SystemId } from "./types";

export interface SystemMeta {
  id: SystemId;
  code: string;
  label: string;
  short: string;
  protocol: string;
  description: string;
}

export const SYSTEMS: SystemMeta[] = [
  { id: "fire", code: "FA", label: "Fire Alarm", short: "Fire", protocol: "BACnet/IP via PLC", description: "Addressable fire detection, call points, sounders and panel control." },
  { id: "hvac", code: "HV", label: "HVAC", short: "HVAC", protocol: "DDC controllers (Modbus / BACnet)", description: "Air handling units and their condensing units, exhaust fans, split ACs and isolation CAV boxes." },
  { id: "lighting", code: "LT", label: "Lighting", short: "Lighting", protocol: "DALI via PLC", description: "DALI groups, scenes, occupancy and daylight harvesting." },
  { id: "energy", code: "EN", label: "Energy", short: "Energy", protocol: "Modbus RTU", description: "WAPDA supply, transformer, gensets, solar and feeder metering." },
  { id: "pa", code: "PA", label: "Public Address", short: "PA", protocol: "Vendor API", description: "Zoned announcements, live paging and emergency messages." },
  { id: "water", code: "WT", label: "Water", short: "Water", protocol: "Modbus RTU via PLC", description: "Underground and overhead tanks, transfer pumps, valves and RO plant." },
];

export const SYSTEM_BY_ID = Object.fromEntries(SYSTEMS.map((s) => [s.id, s])) as Record<SystemId, SystemMeta>;

export const PRIORITY_LABEL: Record<Priority, string> = { 1: "Critical", 2: "High", 3: "Medium", 4: "Low" };

// Permission ladder. Higher roles inherit lower permissions.
const ROLE_PERMS: Record<Role, Permission[]> = {
  admin: ["view", "ack", "operate", "supervise", "admin"],
  supervisor: ["view", "ack", "operate", "supervise"],
  operator: ["view", "ack", "operate"],
  management: ["view"],
  viewer: ["view"],
};
export const ROLE_LABEL: Record<Role, string> = {
  admin: "Administrator",
  supervisor: "Supervisor",
  operator: "Operator",
  management: "Management",
  viewer: "Viewer",
};
export function can(role: Role | undefined, perm: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMS[role].includes(perm);
}
export const canReport = (role?: Role) => role === "admin" || role === "supervisor" || role === "management" || role === "operator";
