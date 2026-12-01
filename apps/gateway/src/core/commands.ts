import crypto from "node:crypto";
import type { CommandRequest, CommandResult, Permission, Registry, UserInfo } from "@bms/shared";
import { can } from "@bms/shared";
import type { Driver } from "../drivers/driver";
import type { EventLog } from "./events";

const ACTION_PERM: Record<string, Permission> = {
  ack: "ack", silence: "ack", resound: "ack",
  reset: "supervise", disable: "supervise", enable: "supervise", test: "supervise", fansAll: "supervise",
  group: "operate", scene: "operate", auto: "operate", broadcast: "operate", stop: "operate", resetTrip: "operate",
  clearFault: "admin",
};
/** Commands that need select-before-operate (two-step) confirmation. */
/** (switching every exhaust fan on needs no second step; stopping them all does) */
const ACTION_SBO = new Set(["reset", "fansAll"]);
const TIMEOUT_MS = 5000;

/** Command pipeline: RBAC → select-before-operate → driver → confirmation / timeout. */
export class CommandService {
  private selections = new Map<string, { user: string; target: string; exp: number }>();
  constructor(private reg: Registry, private driver: Driver, private events: EventLog) {}

  private target(req: CommandRequest) {
    return req.op === "write" || req.point ? `P:${req.point}` : `A:${req.device ?? String(req.args?.system ?? "")}:${req.action}`;
  }
  private permFor(req: CommandRequest): { perm: Permission; sbo: boolean; error?: string } {
    if (req.point) {
      const p = this.reg.pointById.get(req.point);
      if (!p) return { perm: "admin", sbo: false, error: "Unknown point" };
      if (!p.writable) return { perm: "admin", sbo: false, error: "Point is read-only" };
      return { perm: p.perm ?? "operate", sbo: Boolean(p.sbo) };
    }
    const a = req.action ?? "";
    return { perm: ACTION_PERM[a] ?? "admin", sbo: ACTION_SBO.has(a) && !(a === "fansAll" && req.args?.on === true) };
  }

  async handle(req: CommandRequest, user: UserInfo): Promise<CommandResult> {
    const { perm, sbo, error } = this.permFor(req);
    if (error) return { id: req.id, status: "rejected", reason: error };
    if (!can(user.role, perm)) {
      this.events.add({ kind: "command", user: user.username, text: `Rejected (${user.role} lacks "${perm}"): ${this.describe(req)}` });
      return { id: req.id, status: "rejected", reason: `Your role (${user.role}) cannot perform this action` };
    }
    const target = this.target(req);
    if (req.op === "select") {
      const token = crypto.randomBytes(8).toString("hex");
      const exp = Date.now() + 30_000;
      this.selections.set(token, { user: user.username, target, exp });
      return { id: req.id, status: "selected", sbo: token, expiresAt: exp };
    }
    if (sbo) {
      const s = req.sbo ? this.selections.get(req.sbo) : undefined;
      if (!s || s.user !== user.username || s.target !== target || s.exp < Date.now()) return { id: req.id, status: "rejected", reason: "Select-before-operate required (selection missing or expired)" };
      this.selections.delete(req.sbo!);
    }
    const exec = req.op === "write"
      ? this.driver.write(this.reg.pointById.get(req.point!)!, req.value ?? null, user.username)
      : this.driver.action(req.device ? this.reg.deviceById.get(req.device) : undefined, req.args?.system as string | undefined, req.action!, req.args ?? {}, user.username);
    const res = await Promise.race([exec, new Promise<null>((r) => setTimeout(() => r(null), TIMEOUT_MS))]);
    if (res === null) return { id: req.id, status: "timeout", reason: "No confirmation from field device within 5 s" };
    if (!res.ok) {
      this.events.add({ kind: "command", user: user.username, text: `Failed: ${this.describe(req)} — ${res.reason}` });
      return { id: req.id, status: "failed", reason: res.reason };
    }
    return { id: req.id, status: "confirmed" };
  }

  private describe(req: CommandRequest) {
    if (req.point) return `${req.point} → ${String(req.value)}`;
    return `${req.action}${req.device ? " on " + req.device : ""}`;
  }
}
