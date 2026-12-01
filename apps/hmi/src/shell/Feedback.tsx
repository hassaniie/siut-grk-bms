"use client";
import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { dismissIssue, useCmdIssues, useConfirm, useToasts, type Toast as ToastItem } from "@/data/commands";
import { cx, Dialog, Notice, Toast, type ToastStatus } from "@/ui";

const TOAST_STATUS: Record<ToastItem["status"], ToastStatus> = { pending: "pending", ok: "confirmed", error: "failed", info: "info" };

/** Command progress and results, stacked above the dock. */
export function Toasts() {
  const items = useToasts((s) => s.items);
  return (
    <div className="pointer-events-none fixed bottom-dock-h left-1/2 z-toast mb-3 flex -translate-x-1/2 flex-col items-center gap-1.5">
      {items.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <Toast status={TOAST_STATUS[t.status]} title={t.text} />
        </div>
      ))}
    </div>
  );
}

/** Select-before-operate confirmation with the selection's expiry. */
export function ConfirmDialog() {
  const s = useConfirm();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!s.open) return;
    const i = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(i);
  }, [s.open]);
  // The selection lapses on the gateway at expiry, and the dialog closes then (cancelled), as it always has.
  const expired = !!s.expiresAt && Math.ceil((s.expiresAt - now) / 1000) <= 0;
  useEffect(() => {
    if (s.open && expired) close(false);
  });
  function close(ok: boolean) {
    s.resolve?.(ok);
    useConfirm.setState({ open: false, resolve: undefined });
  }
  return (
    <Dialog
      open={s.open}
      eyebrow="Select before operate"
      title={s.title}
      icon={TriangleAlert}
      tone={s.danger ? "danger" : "default"}
      expiresAt={s.expiresAt ?? undefined}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
      extra={s.warning ? <Notice tone="p2">{s.warning}</Notice> : undefined}
    >
      <span className="whitespace-pre-line">{s.body}</span>
    </Dialog>
  );
}

/** A command the gateway refused or could not confirm, kept in view on the faceplate until dismissed. */
export function CommandNotice({ target, floating }: { target: string; floating?: boolean }) {
  const issue = useCmdIssues((s) => s[target]);
  if (!issue) return null;
  return (
    <div className={cx("shadow-elev-1", floating ? "absolute inset-x-3 bottom-3 z-overlay" : "mt-2")}>
      <Notice tone="p1" title={`${issue.label} — ${issue.status === "timeout" ? "not confirmed" : "not carried out"}`} onDismiss={() => dismissIssue(target)}>
        {issue.reason}
      </Notice>
    </div>
  );
}
