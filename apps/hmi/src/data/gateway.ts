// Gateway endpoints. On the LAN the HMI talks to the gateway on the same host, port 4100,
// so tablets and other control-room PCs work without configuration. Behind a TLS reverse proxy set
// NEXT_PUBLIC_GATEWAY_URL to the proxy's origin (https://…); WebSockets then use wss:// automatically.
// Hosted demo (HMI and gateway on different hosts): build with BMS_GATEWAY_ORIGIN (next.config.ts). The HMI's own host
// then proxies /api, so the session cookie stays first-party, and the socket goes to the gateway with a ticket.
const PROXIED_WS = process.env.NEXT_PUBLIC_GATEWAY_WS ?? "";
/** true when the live socket must sign in with a ticket from /api/auth/ws-ticket (no shared cookie with the gateway) */
export const wsNeedsTicket = PROXIED_WS !== "";

export function gatewayUrl(): string {
  if (PROXIED_WS) return ""; // same origin: the HMI's host forwards /api to the gateway
  const env = process.env.NEXT_PUBLIC_GATEWAY_URL;
  if (env) return env.replace(/\/$/, "");
  if (typeof window === "undefined") return "http://localhost:4100";
  return `${window.location.protocol}//${window.location.hostname}:4100`;
}
/** where the gateway is, for people (Settings → System) */
export const gatewayName = () => (PROXIED_WS ? PROXIED_WS.replace(/^ws/, "http") : gatewayUrl());
/** the live socket: the browser's session cookie authenticates it, so no token ever appears in a URL */
export const wsUrl = () => (PROXIED_WS ? `${PROXIED_WS}/ws` : `${gatewayUrl().replace(/^http/, "ws")}/ws`);

export class ApiError extends Error {
  constructor(public status: number, message: string, public reauth = false) {
    super(message);
  }
}

let onUnauthorized: (() => void) | null = null;
let onReauth: (() => Promise<boolean>) | null = null;
/** the session ended on the gateway (signed out elsewhere, ended by an administrator, expired) */
export const setUnauthorizedHandler = (f: () => void) => void (onUnauthorized = f);
/** the console was idle too long for control: confirm the user, true once confirmed */
export const setReauthHandler = (f: () => Promise<boolean>) => void (onReauth = f);

export async function api<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const res = await fetch(`${gatewayUrl()}${path}`, {
    ...init,
    // the session is an HttpOnly cookie (S4): sent with every request, never readable by page scripts
    credentials: "include",
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      // a header another site cannot send without a CORS preflight, which the gateway refuses (CSRF defence)
      ...(method !== "GET" && method !== "HEAD" ? { "x-bms-csrf": "1" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = res.statusText;
    let reauth = false;
    try {
      const b = (await res.json()) as { error?: string; reauth?: boolean };
      msg = b.error ?? msg;
      reauth = Boolean(b.reauth);
    } catch {}
    if (res.status === 401 && !path.startsWith("/api/auth/")) onUnauthorized?.();
    // idle console: confirm the user, then repeat the request once
    if (res.status === 403 && reauth && !retried && onReauth && (await onReauth())) return api<T>(path, init, true);
    throw new ApiError(res.status, msg, reauth);
  }
  return res.json() as Promise<T>;
}
