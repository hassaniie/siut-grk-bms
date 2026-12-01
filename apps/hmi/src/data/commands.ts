import { create } from "zustand";
import type { CommandRequest, CommandResult, Scalar } from "@bms/shared";
import { can } from "@bms/shared";
import { request, useLive } from "./live";
import { askReauth } from "./reauth";
import { useSession } from "./session";

// ---------- toasts ----------
export interface Toast { id: string; text: string; status: "pending" | "ok" | "error" | "info" }
export const useToasts = create<{ items: Toast[] }>(() => ({ items: [] }));
export function toast(text: string, status: Toast["status"] = "info", ms = 3800) {
  const id = Math.random().toString(36).slice(2);
  useToasts.setState((s) => ({ items: [...s.items.slice(-3), { id, text, status }] }));
  if (status !== "pending") setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), ms);
  return id;
}
function resolveToast(id: string, text: string, status: Toast["status"]) {
  useToasts.setState((s) => ({ items: s.items.map((t) => (t.id === id ? { ...t, text, status } : t)) }));
  setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), 3800);
}

// ---------- select-before-operate confirmation ----------
export interface ConfirmState {
  open: boolean;
  title: string;
  body: string;
  danger: boolean;
  expiresAt?: number;
  /** pre-check result shown above Operate (e.g. detectors still sensing before a fire panel reset) */
  warning?: string;
  resolve?: (ok: boolean) => void;
}
export const useConfirm = create<ConfirmState>(() => ({ open: false, title: "", body: "", danger: false }));
function confirm(title: string, body: string, danger = false, expiresAt?: number, warning?: string): Promise<boolean> {
  return new Promise((resolve) => useConfirm.setState({ open: true, title, body, danger, expiresAt, warning, resolve }));
}

// ---------- command issues: a refusal or failure stays on the faceplate until dismissed or superseded ----------
export interface CmdIssue { label: string; reason: string; status: CommandResult["status"]; at: number }
export const useCmdIssues = create<Record<string, CmdIssue>>(() => ({}));
export function dismissIssue(target: string) {
  useCmdIssues.setState((s) => { const n = { ...s }; delete n[target]; return n; }, true);
}
function noteIssue(target: string | undefined, label: string, r: CommandResult | null) {
  if (!target || !r || r.status === "pending" || r.status === "selected") return;
  if (r.status === "confirmed") {
    if (useCmdIssues.getState()[target]) dismissIssue(target);
    return;
  }
  useCmdIssues.setState({ [target]: { label, reason: r.reason ?? r.status, status: r.status, at: Date.now() } });
}
type ExecOpts = { sbo?: boolean; confirmText?: string; danger?: boolean; precheck?: () => string | null };

async function exec(req: Omit<CommandRequest, "id">, label: string, opts: ExecOpts = {}, retried = false): Promise<CommandResult | null> {
  const target = req.device ?? (req.point ? useLive.getState().registry?.pointById.get(req.point)?.device : undefined);
  const original = req;
  // refused because this console was idle: confirm the user, then run the whole command again (once)
  const again = async (r: CommandResult) => (!retried && r.reauth && (await askReauth()) ? exec(original, label, opts, true) : null);
  if (opts.sbo) {
    const sel = await request({ ...req, op: "select" });
    if (sel.reauth) return (await again(sel)) ?? sel;
    if (sel.status !== "selected") {
      toast(`${label}: ${sel.reason ?? sel.status}`, "error");
      noteIssue(target, label, sel);
      return sel;
    }
    const ok = await confirm(label, opts.confirmText ?? "This is a critical command. Confirm to operate.", opts.danger ?? true, sel.expiresAt, opts.precheck?.() ?? undefined);
    if (!ok) {
      toast(`${label}: cancelled`, "info");
      return null;
    }
    req = { ...req, sbo: sel.sbo };
  }
  const tid = toast(`${label}…`, "pending");
  const r = await request(req);
  if (r.reauth) {
    resolveToast(tid, `${label}: confirm it is you first`, "info");
    return (await again(r)) ?? r;
  }
  if (r.status === "confirmed") resolveToast(tid, `${label} — confirmed`, "ok");
  else resolveToast(tid, `${label} — ${r.reason ?? r.status}`, "error");
  noteIssue(target, label, r);
  return r;
}

export function writePoint(point: string, value: Scalar, label?: string) {
  const reg = useLive.getState().registry;
  const p = reg?.pointById.get(point);
  const d = p ? reg?.deviceById.get(p.device) : undefined;
  const text = label ?? `${d?.tag ?? point} · ${p?.name ?? ""} → ${formatValue(value)}`;
  return exec({ op: "write", point, value }, text, { sbo: p?.sbo, confirmText: `${d?.name ?? point}\n${p?.name}: ${formatValue(value)}` });
}
/** Many plain writes as one operation with a single toast (not for select-before-operate points). */
export async function bulkWrite(points: string[], value: Scalar, label: string, retried = false): Promise<void> {
  if (!points.length) return;
  const tid = toast(`${label}…`, "pending");
  const res = await Promise.all(points.map((point) => request({ op: "write", point, value })));
  if (res.some((r) => r.reauth)) {
    resolveToast(tid, `${label}: confirm it is you first`, "info");
    if (!retried && (await askReauth())) return bulkWrite(points, value, label, true);
    return;
  }
  const ok = res.filter((r) => r.status === "confirmed").length;
  const bad = res.find((r) => r.status !== "confirmed");
  resolveToast(tid, ok === res.length ? `${label} — confirmed (${ok})` : `${label} — ${ok}/${res.length} confirmed${bad?.reason ? ` · ${bad.reason}` : ""}`, ok === res.length ? "ok" : "error");
}
export function deviceAction(device: string | undefined, action: string, args: Record<string, unknown> = {}, label?: string, opts: ExecOpts = {}) {
  return exec({ op: "action", device, action, args }, label ?? action, opts);
}
const formatValue = (v: Scalar) => (typeof v === "boolean" ? (v ? "ON" : "OFF") : String(v));

/** Does the signed-in user have this permission? */
export function useCan(perm: "ack" | "operate" | "supervise" | "admin") {
  const role = useSession((s) => s.user?.role);
  return can(role, perm);
}
