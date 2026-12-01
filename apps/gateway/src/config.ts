import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AtsTimers } from "@bms/shared";
import { ATS_TIMERS } from "@bms/shared";

const here = path.dirname(fileURLToPath(import.meta.url));
/** Gateway data: secrets, the audit journal and the restart state. Override with BMS_DATA_DIR (keep it off shared drives). */
const dataDir = path.resolve(process.env.BMS_DATA_DIR ?? path.resolve(here, "../data"));

/** A per-installation secret: the env var if set, else a random value persisted in the data folder (mode 600). */
function secret(env: string, file: string): string {
  if (process.env[env]) return process.env[env]!;
  const at = path.join(dataDir, file);
  try {
    return fs.readFileSync(at, "utf8").trim();
  } catch {
    const s = crypto.randomBytes(32).toString("hex");
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(at, s, { mode: 0o600 });
    } catch {}
    return s;
  }
}

function atsTimers(): AtsTimers {
  const base = (process.env.BMS_DEMO ?? "true") !== "false" ? ATS_TIMERS.demo : ATS_TIMERS.site;
  const n = (k: string, d: number) => {
    const v = Number(process.env[k]);
    return Number.isFinite(v) && v >= 0 && process.env[k] !== undefined && process.env[k] !== "" ? v : d;
  };
  return {
    detectS: n("BMS_ATS_DETECT_S", base.detectS),
    startMaxS: n("BMS_ATS_START_S", base.startMaxS),
    closeS: n("BMS_ATS_CLOSE_S", base.closeS),
    retransferS: n("BMS_ATS_RETRANSFER_S", base.retransferS),
    neutralS: n("BMS_ATS_NEUTRAL_S", base.neutralS),
    cooldownS: n("BMS_ATS_COOLDOWN_S", base.cooldownS),
  };
}

function historyStore(): "sqlite" | "postgres" | "memory" {
  const h = process.env.BMS_HISTORY;
  if (h === "memory" || h === "sqlite" || h === "postgres") return h;
  return process.env.BMS_PG_URL ? "postgres" : "sqlite";
}

export const CONFIG = {
  port: Number(process.env.BMS_PORT ?? 4100),
  host: process.env.BMS_HOST ?? "0.0.0.0",
  /** Demo mode: allows one-click role logins and the Scenario Director. */
  demo: (process.env.BMS_DEMO ?? "true") !== "false",
  /** Building vitals on the sign-in screen (aggregates only). Defaults to on in demo mode, off otherwise. */
  loginSummary: (process.env.BMS_LOGIN_SUMMARY ?? ((process.env.BMS_DEMO ?? "true") !== "false" ? "true" : "false")) === "true",
  /** Extra browser origins allowed besides the gateway's own host (comma-separated, e.g. https://bms.siut.org). */
  allowedOrigins: (process.env.BMS_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean),
  dataDir,
  jwtSecret: secret("BMS_JWT_SECRET", "jwt.secret"),
  /** Signs the audit journal's hash chain. Back it up with the journal: without it the chain cannot be verified. */
  journalKey: secret("BMS_JOURNAL_KEY", "journal.key"),
  jwtTtl: "12h",
  sessionTtlMs: 12 * 3600_000,
  /** minutes without input before a console must confirm the user again for control (0 = never) */
  idleReauthMin: Number(process.env.BMS_IDLE_REAUTH_MIN ?? 30),
  /** TLS for the gateway itself (PEM files); in production TLS usually ends at a reverse proxy instead */
  tlsCert: process.env.BMS_TLS_CERT ?? "",
  tlsKey: process.env.BMS_TLS_KEY ?? "",
  /** behind a reverse proxy: trust its X-Forwarded-* headers (client address, https) */
  trustProxy: (process.env.BMS_TRUST_PROXY ?? "false") === "true",
  /** F7: the site CMMS's endpoint for work orders (JSON POST of every change); empty = no CMMS, nothing is sent */
  cmmsWebhook: process.env.BMS_CMMS_WEBHOOK ?? "",
  cmmsToken: process.env.BMS_CMMS_TOKEN ?? "",
  /**
   * F5: the SMS/WhatsApp/e-mail gateway that delivers escalations (JSON POST per message). Messages go out for real
   * only when the gateway is set AND BMS_NOTIFY_LIVE=true; otherwise they stay in the outbox for review.
   */
  notifyWebhook: process.env.BMS_NOTIFY_WEBHOOK ?? "",
  notifyToken: process.env.BMS_NOTIFY_TOKEN ?? "",
  notifyLive: (process.env.BMS_NOTIFY_LIVE ?? "false") === "true",
  /**
   * S10: the transfer controller's timers. Demo mode shortens retransfer and cool-down so a scenario finishes quickly;
   * a site uses its practice (BMS_ATS_RETRANSFER_S, BMS_ATS_COOLDOWN_S, …) until the real controller reports its own.
   */
  atsTimers: atsTimers(),
  /**
   * S9: where history is kept: "sqlite" (data/history.db, the default), "postgres" (BMS_PG_URL, with TimescaleDB when
   * the server has it; the default whenever BMS_PG_URL is set) or "memory" (the 12-hour live buffer only)
   */
  historyStore: historyStore(),
  /** e.g. postgres://bms:…@db.siut.local:5432/bms (keep it in the service's environment, never in the repository) */
  pgUrl: process.env.BMS_PG_URL ?? "",
  /** false where a DBA created the TimescaleDB objects (sql/timescale.sql) and the gateway's user may not */
  pgManageTimescale: (process.env.BMS_PG_MANAGE ?? "true") !== "false",
  /**
   * S7 hot standby: this instance's preferred role, the other instance's URL and the shared replication key. Without a
   * peer and a key the gateway runs alone. Both instances need the same BMS_JWT_SECRET and device registry.
   */
  haRole: process.env.BMS_ROLE === "standby" ? ("standby" as const) : ("primary" as const),
  peerUrl: (process.env.BMS_PEER_URL ?? "").replace(/\/$/, ""),
  replicaKey: process.env.BMS_REPLICA_KEY ?? "",
  /** S11: the site time server to check the gateway's clock against (host or address); empty = not checked */
  ntpServer: process.env.BMS_NTP_SERVER ?? "",
  /** Simulation acceleration factor (1 = real time). */
  simSpeed: Number(process.env.BMS_SIM_SPEED ?? 1),
  tickMs: 500,
  deltaMs: 250,
  historySampleSec: 30,
  historyKeepHours: 12,
};
