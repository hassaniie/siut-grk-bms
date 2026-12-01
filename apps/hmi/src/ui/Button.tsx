"use client";
// Button and IconButton (design system cards).
import type { LucideIcon } from "lucide-react";
import type { ComponentPropsWithRef, MouseEvent, ReactNode } from "react";
import { Tooltip } from "./Tooltip";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export type ButtonVariant = "secondary" | "primary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends Omit<ComponentPropsWithRef<"button">, "children"> {
  /** secondary (default) · primary (one per area, the main action) · ghost (toolbars, inside cards) · danger (open, stop, reset) */
  variant?: ButtonVariant;
  /** sm (dense cards, the alarm banner) · md · lg (dialogs, sign-in); every size is 44 px on a coarse pointer */
  size?: ButtonSize;
  icon?: LucideIcon;
  /** the aircenter pill glyph after a primary label ("+" by default); false for none, as in dialogs */
  trailing?: ReactNode | false;
  /** makes it a toggle (aria-pressed): accent fill while on */
  pressed?: boolean;
  /** spinner in place of the icon; the label stays and it can't be pressed again */
  loading?: boolean;
  /** why it is disabled: shown in a tooltip, and the button stays focusable so keyboard users hear it */
  reason?: string;
  /** a short hint in a tooltip (what it does, where it goes), in place of a title attribute */
  hint?: ReactNode;
  /** the hint's key cap ("L") */
  shortcut?: string;
  children?: ReactNode;
}

export function Button({ variant = "secondary", size = "md", icon: Icon, trailing, pressed, loading, disabled, reason, hint, shortcut, className, children, onClick, type = "button", ...rest }: ButtonProps) {
  const blocked = Boolean(disabled || loading);
  const tail = trailing === undefined ? (variant === "primary" ? "+" : null) : trailing || null;
  const btn = (
    <button
      type={type}
      className={cx("btn", variant !== "secondary" && `btn-${variant}`, size !== "md" && `btn-${size}`, className)}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      aria-disabled={blocked || undefined}
      disabled={Boolean(disabled) && !reason}
      onClick={blocked ? (e: MouseEvent<HTMLButtonElement>) => e.preventDefault() : onClick}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden /> : Icon ? <Icon className="ic" aria-hidden /> : null}
      {children !== undefined && children !== null && <span>{children}</span>}
      {tail && <span aria-hidden>{tail}</span>}
    </button>
  );
  if (disabled && reason) return <Tooltip content={reason}>{btn}</Tooltip>;
  return hint ? (
    <Tooltip content={hint} shortcut={shortcut}>
      {btn}
    </Tooltip>
  ) : (
    btn
  );
}

/** A link in running text or in a value (a tag, a reading) that selects or opens what it names. */
export function LinkButton({ className, type = "button", ...rest }: ComponentPropsWithRef<"button">) {
  return <button type={type} className={cx("link-btn", className)} {...rest} />;
}

export interface IconButtonProps extends Omit<ComponentPropsWithRef<"button">, "children"> {
  icon: LucideIcon;
  /** becomes the aria-label and the tooltip */
  label: string;
  /** shown in the tooltip's key cap ("M") */
  shortcut?: string;
  /** xs only for inline row actions; lg for a primary action beside a big value (the power button) */
  size?: "xs" | "sm" | "md" | "lg";
  /** ctl-border edge and panel-2 fill (the stepper's − and +) */
  bordered?: boolean;
  /** toggle: accent-soft fill and accent-text icon while on */
  pressed?: boolean;
  reason?: string;
  /** a command in flight: a spinner replaces the icon and the button takes no clicks */
  loading?: boolean;
  /** false when the label is already visible next to it */
  tooltip?: boolean;
}

export function IconButton({ icon: Icon, label, shortcut, size = "md", bordered, pressed, disabled, reason, loading, className, type = "button", tooltip = true, onClick, ...rest }: IconButtonProps) {
  const blocked = Boolean(disabled || loading);
  const btn = (
    <button
      type={type}
      className={cx("icon-btn", size !== "md" && `icon-btn-${size}`, bordered && "icon-btn-bordered", className)}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      aria-disabled={blocked || undefined}
      disabled={Boolean(disabled) && !reason}
      onClick={blocked ? (e: MouseEvent<HTMLButtonElement>) => e.preventDefault() : onClick}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden /> : <Icon className="ic" aria-hidden />}
    </button>
  );
  if (!tooltip) return btn;
  return (
    <Tooltip content={disabled && reason ? `${label}: ${reason}` : label} shortcut={shortcut} describe={false}>
      {btn}
    </Tooltip>
  );
}
