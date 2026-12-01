import type { Priority, Quality, Scalar } from "@bms/shared";

export function fmt(v: Scalar, decimals = 1, q?: Quality): string {
  if (q === "bad" || v === null || v === undefined) return "----";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "----";
    return v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  }
  if (typeof v === "boolean") return v ? "ON" : "OFF";
  return String(v);
}
export const fmtInt = (v: number) => Math.round(v).toLocaleString("en-US");
export const pkt = (t: number) => new Date(t + 5 * 3600_000);
export function clock(t: number, sec = true) {
  const d = pkt(t);
  const hh = String(d.getUTCHours()).padStart(2, "0"), mm = String(d.getUTCMinutes()).padStart(2, "0"), ss = String(d.getUTCSeconds()).padStart(2, "0");
  return sec ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function dateStr(t: number) {
  const d = pkt(t);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function dateTime(t: number) {
  const d = pkt(t);
  return `${String(d.getUTCDate()).padStart(2, "0")} ${MONTHS[d.getUTCMonth()]} ${clock(t, false)}`;
}
export function ago(t: number, now: number) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
}
export const PRIORITY_VAR: Record<Priority, string> = { 1: "var(--p1)", 2: "var(--p2)", 3: "var(--p3)", 4: "var(--p4)" };
export const PRIORITY_SOFT: Record<Priority, string> = { 1: "var(--p1-soft)", 2: "var(--p2-soft)", 3: "var(--p3-soft)", 4: "var(--p4-soft)" };
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const pct = (v: number) => `${Math.round(v)}%`;
