"use client";
// Overlays (design system cards): Dialog, Drawer, Toast, Notice, HoverCard. Tooltip lives in Tooltip.tsx.
import { Check, ChevronLeft, ChevronRight, CircleAlert, Clock, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button, IconButton } from "./Button";
import { Kv } from "./display";
import { useScope } from "./hooks";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// ---------------------------------------------------------------- Dialog
export interface DialogProps {
  open: boolean;
  /** a question naming the action and its target ("Stop AHU-04?") */
  title: ReactNode;
  /** a micro line above the title ("Select before operate") */
  eyebrow?: ReactNode;
  /** the consequence */
  children?: ReactNode;
  icon?: LucideIcon;
  /** danger when the plant loses something (open, stop, reset) */
  tone?: "default" | "danger";
  /** what the command acts on and does */
  target?: { label: ReactNode; value: ReactNode }[];
  /** select-before-operate: the selection lapses at this time (ms) */
  expiresAt?: number;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void;
  onCancel: () => void;
  /** the action is running: spinner, and the dialog can't be dismissed */
  busy?: boolean;
  confirmDisabled?: boolean;
  confirmReason?: string;
  /** the idle-console check: above everything, and Esc or a click outside don't dismiss it */
  critical?: boolean;
  /** extra content under the body (a warning, a field) */
  extra?: ReactNode;
  /** what dismisses it: Esc and a click outside (the default), Esc only, or nothing (the default when critical) */
  dismiss?: "all" | "escape" | "none";
  /** where focus starts: Cancel (the default), the confirm action, or a field in `extra` */
  initialFocus?: "cancel" | "confirm" | RefObject<HTMLElement | null>;
  /** the dialog is a form: Enter in a field confirms */
  form?: boolean;
  /** more actions, before Cancel ("Not me: sign out") */
  extraActions?: ReactNode;
}

/** A modal for a decision that can't be undone. Focus starts on Cancel, Tab stays inside, Esc cancels. */
export function Dialog({ open, title, eyebrow, children, icon, tone = "default", target, expiresAt, confirmLabel = "Operate", cancelLabel = "Cancel", onConfirm, onCancel, busy, confirmDisabled, confirmReason, critical, extra, dismiss, initialFocus = "cancel", form, extraActions }: DialogProps) {
  const id = useId();
  const box = useRef<HTMLElement | null>(null);
  const anchor = useRef<HTMLSpanElement>(null); // where the dialog is declared: its theme sub-tree, if any
  const scope = useScope(anchor, open);
  const [now, setNow] = useState(() => Date.now());
  const [start, setStart] = useState(() => Date.now());
  useEffect(() => {
    if (open) setStart(Date.now());
  }, [open, expiresAt]);
  useEffect(() => {
    if (!open || !expiresAt) return;
    const i = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(i);
  }, [open, expiresAt]);
  // focus moves in (Cancel unless told otherwise) and returns to whatever opened the dialog
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const to = typeof initialFocus === "object" ? initialFocus.current : box.current?.querySelector<HTMLElement>(initialFocus === "confirm" ? "[data-dialog-confirm]" : "[data-dialog-cancel]");
    to?.focus();
    return () => before?.focus?.();
  }, [open]); // on opening only
  if (!open || typeof document === "undefined") return <span ref={anchor} hidden />;

  const left = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;
  const expired = left === 0;
  const span = expiresAt ? Math.max(1, expiresAt - start) : 1;
  const Icon = icon ?? (tone === "danger" ? TriangleAlert : undefined);
  const Box = form ? "form" : "div";
  const mode = dismiss ?? (critical ? "none" : "all");
  const escCancels = !busy && mode !== "none";
  const outsideCancels = !busy && mode === "all";
  const canConfirm = !busy && !expired && !confirmDisabled;
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && escCancels) {
      e.preventDefault();
      onCancel();
    } else if (e.key === "Tab" && box.current) {
      const f = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const portal = createPortal(
    <div {...scope} className={cx("dialog-backdrop", critical && "is-critical")} onPointerDown={(e) => e.target === e.currentTarget && outsideCancels && onCancel()}>
      <Box ref={(el: HTMLElement | null) => void (box.current = el)} className={cx("dialog", tone === "danger" && "is-danger")} role="alertdialog" aria-modal="true" aria-labelledby={`${id}-t`} aria-describedby={children ? `${id}-b` : undefined} onKeyDown={onKey} onSubmit={form ? (e: FormEvent) => (e.preventDefault(), canConfirm && onConfirm?.()) : undefined}>
        <div className="dialog-h">
          {Icon && <Icon className="ic" aria-hidden />}
          <div className="min-w-0 flex-1">
            {eyebrow && <div className="micro mb-1">{eyebrow}</div>}
            <h2 id={`${id}-t`} className="dialog-title">
              {title}
            </h2>
          </div>
        </div>
        {children && (
          <div id={`${id}-b`} className="dialog-body">
            {children}
          </div>
        )}
        {target && target.length > 0 && (
          <div className="dialog-target">
            {target.map((t, i) => (
              <Kv key={i} label={t.label}>
                {t.value}
              </Kv>
            ))}
          </div>
        )}
        {extra}
        {left !== null && (
          <div>
            <div className="dialog-expiry" style={{ "--val": `${Math.max(0, Math.min(1, (expiresAt! - now) / span)) * 100}%` } as CSSProperties}>
              <span />
            </div>
            <div className="field-help num mt-1" aria-live="polite">
              {expired ? "Selection expired: select again" : `Selection expires in ${left} s`}
            </div>
          </div>
        )}
        <div className="dialog-actions">
          {extraActions}
          <Button size="lg" data-dialog-cancel onClick={onCancel} disabled={busy}>
            {busy ? "Waiting…" : cancelLabel}
          </Button>
          {onConfirm && (
            <Button size="lg" data-dialog-confirm type={form ? "submit" : "button"} variant={tone === "danger" ? "danger" : "primary"} trailing={false} loading={busy} disabled={expired || confirmDisabled} reason={expired ? "Selection expired: select again" : confirmReason} onClick={form ? undefined : onConfirm}>
              {confirmLabel}
            </Button>
          )}
        </div>
      </Box>
    </div>,
    document.body,
  );
  return (
    <>
      <span ref={anchor} hidden />
      {portal}
    </>
  );
}

// ---------------------------------------------------------------- Drawer
export interface DrawerProps {
  side?: "left" | "right";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** the handle's label while closed ("Show system cards") */
  handleLabel?: string;
  children: ReactNode;
}

/** A docked panel that slides over the viewport when the screen is too narrow for it (place inside a positioned box). */
export function Drawer({ side = "right", open, onOpenChange, title, handleLabel, children }: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    // a menu, popover, tooltip or dialog above the drawer handles its own Escape first
    const k = (e: globalThis.KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onOpenChange(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onOpenChange]);
  const left = side === "left";
  if (!open) {
    return (
      <button type="button" className={cx("drawer-handle", left && "is-left")} aria-label={handleLabel ?? (typeof title === "string" ? `Show ${title.toLowerCase()}` : "Show panel")} aria-expanded={false} onClick={() => onOpenChange(true)}>
        {left ? <ChevronRight className="ic" aria-hidden /> : <ChevronLeft className="ic" aria-hidden />}
      </button>
    );
  }
  return (
    <>
      <div className="scrim" onClick={() => onOpenChange(false)} aria-hidden />
      <aside className={cx("drawer", left && "drawer-left")} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="drawer-h">
          <h2 className="micro">{title}</h2>
          <IconButton icon={X} label="Close" size="sm" onClick={() => onOpenChange(false)} />
        </div>
        <div className="drawer-b">{children}</div>
      </aside>
    </>
  );
}

// ---------------------------------------------------------------- Toast, Notice
export type ToastStatus = "pending" | "confirmed" | "failed" | "timeout" | "info";
const TOAST: Record<ToastStatus, { icon?: LucideIcon; cls?: string }> = {
  pending: {},
  confirmed: { icon: Check, cls: "t-ok" },
  failed: { icon: CircleAlert, cls: "t-p1" },
  timeout: { icon: Clock, cls: "t-p2" },
  info: { icon: Info },
};

/** A command's progress and result: pending, then confirmed (with the read-back), failed or not confirmed in time. */
export function Toast({ status, title, detail }: { status: ToastStatus; title: ReactNode; detail?: ReactNode }) {
  const t = TOAST[status];
  return (
    <div className={cx("toast", t.cls)} role={status === "failed" ? "alert" : "status"}>
      <span className="toast-icon">{t.icon ? <t.icon className="ic" aria-hidden /> : <span className="spinner" aria-hidden />}</span>
      <div className="toast-body">
        <div className="toast-title">{title}</div>
        {detail && <div className="toast-sub">{detail}</div>}
      </div>
    </div>
  );
}

export type NoticeTone = "default" | "p1" | "p2" | "p3" | "accent";
const NOTICE_ICON: Record<NoticeTone, LucideIcon> = { default: Info, p1: TriangleAlert, p2: TriangleAlert, p3: TriangleAlert, accent: Info };

/** A message kept in view until dismissed: a refused command on its faceplate, a standby notice. */
export function Notice({ tone = "default", title, children, onDismiss, icon }: { tone?: NoticeTone; title?: ReactNode; children?: ReactNode; onDismiss?: () => void; icon?: LucideIcon }) {
  const Icon = icon ?? NOTICE_ICON[tone];
  return (
    <div className={cx("notice", tone !== "default" && `n-${tone}`)} role={tone === "p1" ? "alert" : "status"}>
      <Icon className="ic" aria-hidden />
      <div className="notice-body">
        {title && <div className="notice-title">{title}</div>}
        {children && <div className={title ? "notice-detail" : undefined}>{children}</div>}
      </div>
      {onDismiss && <IconButton icon={X} label="Dismiss this message" size="xs" className="-my-0.5 -mr-1" onClick={onDismiss} />}
    </div>
  );
}

// ---------------------------------------------------------------- HoverCard
/** A live summary that follows a hovered 3D device (positioned by the caller). */
export function HoverCard({ title, style, children }: { title: ReactNode; style?: CSSProperties; children?: ReactNode }) {
  return (
    <div className="hovercard flex flex-col gap-1.5" style={style}>
      <div className="hovercard-title">{title}</div>
      {children}
    </div>
  );
}
