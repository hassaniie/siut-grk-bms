import type { ClientMsg, CommandRequest, Scalar } from "@bms/shared";

const str = (v: unknown, max = 300): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const scalar = (v: unknown): v is Scalar =>
  v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 2000);

/**
 * Parses one WebSocket message from a client. Anything malformed returns null and is ignored, so a buggy or
 * hostile client can never throw inside a handler (an uncaught rejection there would stop the gateway).
 * Only known fields are copied through.
 */
export function parseClientMsg(raw: string): ClientMsg | null {
  if (raw.length > 64_000) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case "ping":
      return { t: "ping" };
    case "ack":
      if (!Array.isArray(o.ids) || o.ids.length > 2000 || !o.ids.every((x) => str(x))) return null;
      return { t: "ack", ids: o.ids as string[] };
    case "shelve":
      if (!str(o.id) || typeof o.minutes !== "number" || !Number.isFinite(o.minutes) || o.minutes < 1 || o.minutes > 24 * 60) return null;
      return { t: "shelve", id: o.id, minutes: Math.round(o.minutes) };
    case "active":
      return { t: "active" };
    case "auth":
      if (!str(o.token, 4000)) return null;
      return { t: "auth", token: o.token };
    case "unshelve":
      if (!str(o.id)) return null;
      return { t: "unshelve", id: o.id };
    case "incNote":
      if (!str(o.id, 100) || typeof o.text !== "string" || !o.text.trim() || o.text.length > 500) return null;
      return { t: "incNote", id: o.id, text: o.text.trim() };
    case "cmd": {
      const c = o.c;
      if (!c || typeof c !== "object" || Array.isArray(c)) return null;
      const r = c as Record<string, unknown>;
      if (!str(r.id, 100) || (r.op !== "write" && r.op !== "action" && r.op !== "select")) return null;
      for (const k of ["point", "device", "action", "sbo"]) if (r[k] !== undefined && !str(r[k])) return null;
      if (r.value !== undefined && !scalar(r.value)) return null;
      let args: Record<string, unknown> | undefined;
      if (r.args !== undefined) {
        if (!r.args || typeof r.args !== "object" || Array.isArray(r.args) || JSON.stringify(r.args).length > 8000) return null;
        args = r.args as Record<string, unknown>;
      }
      const cmd: CommandRequest = {
        id: r.id,
        op: r.op,
        point: r.point as string | undefined,
        value: r.value as Scalar | undefined,
        device: r.device as string | undefined,
        action: r.action as string | undefined,
        args,
        sbo: r.sbo as string | undefined,
      };
      return { t: "cmd", c: cmd };
    }
    default:
      return null;
  }
}

/**
 * Browser origins allowed to call the API and open the WebSocket: the HMI is served from the same host as the
 * gateway (only the port differs), plus any origins listed in BMS_ALLOWED_ORIGINS (e.g. a reverse-proxy domain).
 * Requests without an Origin header (same-origin, non-browser tools) are not cross-origin and pass.
 */
export function originAllowed(origin: string | undefined, host: string | undefined, extra: string[]): boolean {
  if (!origin) return true;
  try {
    const o = new URL(origin);
    if (extra.includes(o.origin)) return true;
    if (!host) return false;
    return o.hostname === new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
}
