"use client";
// Display (design system cards): Card, Tile, Value, Stat, Kv, StateChip, PriorityMark, Led, EmptyState, Kbd, Loader
// (Spinner, Skeleton, Progress).
import { Maximize2, Minimize2, type LucideIcon } from "lucide-react";
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from "react";
import type { Priority, Quality, Scalar } from "@bms/shared";
import { useTag } from "@/data/tags";
import { fmt } from "@/lib/format";
import { Button, IconButton } from "./Button";
import { usePoint } from "./point";
import { Tooltip } from "./Tooltip";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Colours a component may take: the alarm priorities, offline (fault), live/selection (accent), and disabled (hatch). */
/** A state chip's tone (the status tones plus disabled). */
export type ChipTone = "p1" | "p2" | "p3" | "p4" | "fault" | "accent" | "disabled";

// ---------------------------------------------------------------- Card, Tile
export interface CardProps {
  /** sentence case; shown uppercase by micro */
  title: ReactNode;
  /** the right side of the header */
  actions?: ReactNode;
  /** shows ⤢, labelled "Expand <title>" */
  onExpand?: () => void;
  expanded?: boolean;
  /** size to content inside an auto grid row */
  fit?: boolean;
  /** a growing card that pages its list: never shrinks below this many rows (plus header, page dots, paddings) */
  minRows?: number;
  /** accent edge (a rail card bound to the selection) */
  selected?: boolean;
  className?: string;
  bodyClass?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function Card({ title, actions, onExpand, expanded, fit, minRows, selected, className, bodyClass, style, children }: CardProps) {
  const name = typeof title === "string" ? ` ${title}` : "";
  return (
    <section className={cx("card", fit && "is-fit", minRows ? "has-min-rows" : undefined, selected && "is-selected", className)} style={minRows ? ({ minHeight: "var(--card-min-h)", ...style, "--min-rows": minRows } as CSSProperties) : style}>
      <header className="card-h">
        <h2 className="micro">{title}</h2>
        {actions}
        {onExpand && <IconButton icon={expanded ? Minimize2 : Maximize2} label={`${expanded ? "Collapse" : "Expand"}${name}`} onClick={onExpand} className="-mr-1.5" />}
      </header>
      <div className={cx("card-b", bodyClass)}>{children}</div>
    </section>
  );
}

export interface TileProps extends Omit<HTMLAttributes<HTMLElement>, "onClick" | "children"> {
  /** an abnormal state: the border takes its colour */
  tone?: "p1" | "p2" | "p3" | "p4" | "fault";
  /** and the fill its soft tint (zones, rooms: the state reads from across the room) */
  tint?: boolean;
  /** the one being inspected (ink edge) */
  selected?: boolean;
  /** picked for a group action (accent edge and fill) */
  checked?: boolean;
  /** floats over the 3D view: panel-glass with a backdrop blur */
  glass?: boolean;
  /** a tile that opens or selects what it shows renders as a button (with role="button" it stays a div, for a tile that
   *  holds buttons of its own) */
  onClick?: () => void;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}

/** A small framed summary (a zone, a unit, a room); clickable when it opens or selects what it shows. */
export function Tile({ tone, tint, selected, checked, glass, onClick, className, children, ref, ...rest }: TileProps) {
  const cls = cx("tile", glass && "is-glass", tone && `tone-${tone}`, tint && tone && "is-tinted", selected && "is-selected", checked && "is-checked", className);
  if (onClick && rest.role === "button")
    return (
      <div ref={ref as Ref<HTMLDivElement>} className={cls} onClick={onClick} {...rest}>
        {children}
      </div>
    );
  return onClick ? (
    <button ref={ref as Ref<HTMLButtonElement>} type="button" className={cls} aria-pressed={selected ?? checked} onClick={onClick} {...rest}>
      {children}
    </button>
  ) : (
    <div ref={ref as Ref<HTMLDivElement>} className={cls} {...rest}>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- Value, Stat, Kv
export type ValueSize = "xs" | "sm" | "lg" | "display-sm" | "display" | "display-lg" | "display-xl";
const VALUE_SIZE: Record<ValueSize, string> = { xs: "text-xs", sm: "text-sm", lg: "text-lg", "display-sm": "big text-display-sm", display: "big text-display", "display-lg": "big text-display-lg", "display-xl": "big text-display-xl" };
const QUALITY_WORD: Partial<Record<Quality, string>> = { stale: "Quality: stale (not updating)", bad: "Quality: bad (no reading)", manual: "Quality: manual (set by hand)" };

export interface ValueProps {
  /** live binding to a point (its decimals and unit unless given) */
  point?: string;
  /** unbound use */
  value?: Scalar;
  quality?: Quality;
  decimals?: number;
  unit?: string;
  size?: ValueSize;
  /** only when the value itself is out of limits */
  tone?: Priority;
  /** value to word ("closed") */
  map?: (v: Scalar) => ReactNode;
  className?: string;
}

/** A value with its unit and data quality: stale dims, bad shows ---- on the hatch. Never shows frozen data as live. */
export function Value({ point, value, quality, decimals, unit, size, tone, map, className }: ValueProps) {
  const def = usePoint(point);
  const [pv, pq] = useTag(point);
  const v = point ? pv : (value ?? null);
  const q: Quality = point ? pq : (quality ?? "good");
  const d = decimals ?? def?.decimals ?? 1;
  const u = unit ?? def?.unit;
  const bad = q === "bad" || v === null || v === undefined;
  const el = (
    <span className={cx("value num", q === "stale" && "q-stale", bad && "q-bad", tone && `tone-p${tone}`, size && VALUE_SIZE[size], className)}>
      {bad ? "----" : map ? map(v) : fmt(v, d)}
      {u && !bad && <span className="unit">{u}</span>}
    </span>
  );
  const why = QUALITY_WORD[q];
  return why ? <Tooltip content={why}>{el}</Tooltip> : el;
}

export function Stat({ label, children, sub, className }: { label: ReactNode; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cx("stat", className)}>
      <div className="micro">{label}</div>
      <div className="stat-v">{children}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export function Kv({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx("kv", className)}>
      <span className="kv-k">{label}</span>
      <span className="kv-v">{children}</span>
    </div>
  );
}

// ---------------------------------------------------------------- StateChip
/** Device and system states that take a colour (ISA-101: normal states stay neutral). */
export const STATE_TONE: Record<string, ChipTone> = {
  fire: "p1", alarm: "p1", outage: "p1", tripped: "p1", sounding: "p1",
  prealarm: "p2", alert: "p2", battery: "p2", "fire-stop": "p2", cranking: "p2", "no-flow": "p2", "low-flow": "p2",
  fault: "p3", supervisory: "p3", trip: "p3", "no-cooling": "p3",
  offline: "fault", disconnected: "fault",
  live: "accent", message: "accent",
  disabled: "disabled",
};

export interface StateChipProps {
  /** mapped to a tone by the state table */
  state: string;
  label?: ReactNode;
  /** only for an unacknowledged alarm state */
  blink?: boolean;
  icon?: LucideIcon;
  tone?: ChipTone;
  /** lg: the state headline of a faceplate (control-sm tall, text-xs) */
  size?: "md" | "lg";
  className?: string;
}

export function StateChip({ state, label, blink, icon: Icon, tone, size = "md", className }: StateChipProps) {
  const t = tone ?? STATE_TONE[state];
  return (
    <span className={cx("chip", size === "lg" && "chip-lg", t && `tone-${t}`, blink && "blink", className)}>
      {Icon && <Icon className="ic" aria-hidden />}
      {label ?? (state || "—")}
    </span>
  );
}

// ---------------------------------------------------------------- PriorityMark
export type AlarmMarkState = "unack" | "acked" | "rtn-unack";
const MARK_WORD: Record<AlarmMarkState, string> = { unack: ", unacknowledged", acked: "", "rtn-unack": ", cleared, not acknowledged" };

export interface PriorityMarkProps {
  priority: Priority;
  /** unack blinks at 1 Hz; rtn-unack (cleared, not acknowledged) is hollow */
  state?: AlarmMarkState;
  size?: "sm" | "md" | "lg";
  /** an exact pixel size (screens not yet on the icon sizes) */
  px?: number;
  className?: string;
}

/** ISA-101 priority mark: colour + shape + number, never colour alone. */
export function PriorityMark({ priority: p, state = "acked", size = "md", px, className }: PriorityMarkProps) {
  const c = `var(--p${p})`;
  const hollow = state === "rtn-unack";
  const common = { fill: hollow ? "none" : c, stroke: c, strokeWidth: 1.6 };
  return (
    <svg viewBox="0 0 16 16" role="img" aria-label={`Priority ${p}${MARK_WORD[state]}`} className={cx("pmark", size !== "md" && `pmark-${size}`, state === "unack" && "blink", className)} style={px ? { width: px, height: px } : undefined}>
      {p === 1 && <path d="M8 1 L15 8 L8 15 L1 8 Z" {...common} />}
      {p === 2 && <path d="M8 1.5 L15 14 L1 14 Z" {...common} />}
      {p === 3 && <rect x="2" y="2" width="12" height="12" rx="1" {...common} />}
      {p === 4 && <circle cx="8" cy="8" r="6.5" {...common} />}
      <text x="8" y={p === 2 ? 12.4 : 11.2} textAnchor="middle" fontSize="8" fill={hollow ? c : "var(--ink-inv)"}>
        {p}
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------- Led
export type LedTone = "ink" | "p1" | "p2" | "p3" | "p4" | "fault" | "accent" | "cool" | "heat" | "dry" | "fan";
const LED_TONE_OF: Record<string, LedTone> = {
  "var(--ink)": "ink", "var(--p1)": "p1", "var(--p2)": "p2", "var(--p3)": "p3", "var(--p4)": "p4", "var(--fault)": "fault",
  "var(--accent)": "accent", "var(--cool)": "cool", "var(--heat)": "heat", "var(--dry)": "dry", "var(--fanmode)": "fan",
};
/** the Led tone for a CSS colour from a state table (var(--p2) → p2); undefined for any other colour */
export const ledToneOf = (color?: string): LedTone | undefined => (color ? LED_TONE_OF[color] : undefined);

export interface LedProps {
  on: boolean;
  /** colour only for an abnormal state or a mode */
  tone?: LedTone;
  /** any other CSS colour (screens not yet on tones) */
  color?: string;
  label: ReactNode;
  /** unacknowledged alarm only */
  blink?: boolean;
  /** an exact pixel size for the lamp */
  px?: number;
  className?: string;
}

/** Panel indicator lamp with its label: lit in ink for normal, in a colour for an abnormal state or a mode. */
export function Led({ on, tone, color, label, blink, px, className }: LedProps) {
  const t = tone ?? ledToneOf(color) ?? (color ? undefined : "ink");
  return (
    <span className={cx("led", on && "is-on", t && `l-${t}`, className)} style={color && !t ? ({ "--led-c": color } as CSSProperties) : undefined}>
      <span className={cx("led-lamp", on && blink && "blink")} style={px ? { width: px, height: px } : undefined} />
      <span className="led-label">{label}</span>
    </span>
  );
}

// ---------------------------------------------------------------- EmptyState
export interface EmptyStateProps {
  icon?: LucideIcon;
  /** "No alarms on this floor" */
  title?: ReactNode;
  /** "New alarms appear here and in the banner." */
  body?: ReactNode;
  action?: { label: string; onClick: () => void };
  /** "text": one quiet line centred in its space ("Select an alarm for details"), given as children */
  variant?: "text";
  children?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, body, action, variant, children, className }: EmptyStateProps) {
  if (variant === "text") return <div className={cx("grid h-full place-items-center px-4 text-center text-xs text-ink-3", className)}>{children}</div>;
  return (
    <div className={cx("empty", className)}>
      {Icon && <Icon className="ic" aria-hidden />}
      {title && <div className="empty-title">{title}</div>}
      {body && <div className="empty-body">{body}</div>}
      {action && (
        <Button size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

// ---------------------------------------------------------------- Loader: Spinner, Skeleton, Progress
/** A spinner with what is happening ("Starting AHU-04"), never "Loading…" alone. */
export function Spinner({ label, className }: { label?: ReactNode; className?: string }) {
  if (!label) return <span className={cx("spinner", className)} aria-hidden />;
  return (
    <span className={cx("loader", className)} role="status">
      <span className="spinner" aria-hidden />
      {label}
    </span>
  );
}

export function Skeleton({ shape = "lines", lines = 3, className }: { shape?: "lines" | "value" | "card" | "table"; lines?: number; className?: string }) {
  if (shape === "value") return <div className={cx("skeleton sk-value", className)} aria-hidden />;
  const n = shape === "table" ? Math.max(lines, 4) : lines;
  return (
    <div className={cx("flex flex-col gap-2", shape === "card" && "panel p-3", className)} aria-hidden>
      {shape === "card" && <div className="skeleton sk-value" />}
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className={cx("skeleton sk-line", i === n - 1 && "sk-short")} />
      ))}
    </div>
  );
}

export function Progress({ value, label }: { value: number; label: ReactNode }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={typeof label === "string" ? label : undefined}>
      <div className="progress-head">
        <span>{label}</span>
        <span className="num">{Math.round(v)} %</span>
      </div>
      <div className="bar" style={{ "--val": `${v}%` } as CSSProperties}>
        <span />
      </div>
    </div>
  );
}
