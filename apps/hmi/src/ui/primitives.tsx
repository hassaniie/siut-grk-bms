"use client";
// The names screens used before migration phase 2, kept as thin wrappers over the design system's components in
// "@/ui" so every screen takes the new look now. New code imports from "@/ui"; phase 3 moves the screens there.
import type { CSSProperties, ReactNode } from "react";
import type { Priority, Quality, Scalar } from "@bms/shared";
import { PageDots as UiPageDots } from "./data";
import { Card as UiCard, PriorityMark as UiPriorityMark, Stat as UiStat, Value as UiValue } from "./display";
import { SegmentedControl, Switch } from "./inputs";
import { Bar as UiBar, Gauge as UiGauge, Ring as UiRing, Sparkline } from "./meters";

export { rootPx, usePaged, useSize } from "./hooks";

/** Card with a micro title, optional actions and expand (⤢). Use Card from "@/ui" (`actions` instead of `right`). */
export function Card({ title, right, onExpand, expanded, fit, minRows, children, className, bodyClass, style }: { title: ReactNode; right?: ReactNode; onExpand?: () => void; expanded?: boolean; fit?: boolean; minRows?: number; children: ReactNode; className?: string; bodyClass?: string; style?: CSSProperties }) {
  return (
    <UiCard title={title} actions={right} onExpand={onExpand} expanded={expanded} fit={fit} minRows={minRows} className={className} bodyClass={bodyClass} style={style}>
      {children}
    </UiCard>
  );
}

/** ISA-101 priority mark. Use PriorityMark from "@/ui" (`priority`, `state`, `size`). */
export function PriorityMark({ p, size = 16, hollow = false, blink = false }: { p: Priority; size?: number; hollow?: boolean; blink?: boolean }) {
  return <UiPriorityMark priority={p} px={size} state={blink ? "unack" : hollow ? "rtn-unack" : "acked"} />;
}

/** Live value bound to a point (one decimal and no unit unless given, as before). Use Value from "@/ui" (`point`). */
export function Value({ id, decimals, unit, className, map }: { id: string; decimals?: number; unit?: string; className?: string; map?: (v: Scalar) => ReactNode }) {
  return <UiValue point={id} decimals={decimals ?? 1} unit={unit ?? ""} className={className} map={map} />;
}

/** A value with its data quality. Use Value from "@/ui" (`value`, `quality`). */
export function QVal({ v, q, decimals = 1, unit, className, map }: { v: Scalar; q: Quality; decimals?: number; unit?: string; className?: string; map?: (v: Scalar) => ReactNode }) {
  return <UiValue value={v} quality={q} decimals={decimals} unit={unit ?? ""} className={className} map={map} />;
}

export function Stat({ label, children, sub, className }: { label: ReactNode; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <UiStat label={label} sub={sub} className={className}>
      {children}
    </UiStat>
  );
}

const RING_TONE: Record<string, "accent" | "ink" | "p1" | "p2"> = { "var(--accent)": "accent", "var(--ink)": "ink", "var(--p1)": "p1", "var(--p2)": "p2" };

/** Status ring ("ON 22"). Use Ring from "@/ui" (`tone`). */
export function Ring({ value, total, label, size = 112, color = "var(--accent)", children }: { value: number; total: number; label?: string; size?: number; color?: string; children?: ReactNode }) {
  return (
    <UiRing value={value} total={total} label={label} size={size} tone={RING_TONE[color]} color={RING_TONE[color] ? undefined : color}>
      {children}
    </UiRing>
  );
}

/** Semi-circular gauge. Same as Gauge from "@/ui". */
export function Gauge(props: { value: number; max: number; size?: number; label?: string; unit?: string; warn?: number; alarm?: number; decimals?: number }) {
  return <UiGauge {...props} />;
}

/** Horizontal bar. Use Bar from "@/ui" (`tone` for water and light). */
export function Bar({ value, max = 100, color = "var(--ink-2)", warn, alarm, height = 6 }: { value: number; max?: number; color?: string; warn?: number; alarm?: number; height?: number }) {
  return <UiBar value={value} max={max} warn={warn} alarm={alarm} height={height} color={color === "var(--ink-2)" ? undefined : color} />;
}

/** Page dots. Use PageDots from "@/ui" (`onPage`). */
export function PageDots({ page, pages, setPage }: { page: number; pages: number; setPage: (n: number) => void }) {
  return <UiPageDots page={page} pages={pages} onPage={setPage} />;
}

/** On/off switch. Use Switch from "@/ui" (`checked`, or `point` for a plant point). */
export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; /** the switch's accessible name (the row label it sits beside) */ label: string }) {
  return <Switch checked={on} onChange={onChange} disabled={disabled} label={label} />;
}

/** Segmented choice. Use SegmentedControl from "@/ui" (`label`, `options: { value, label }`). */
export function Seg<T extends string>({ value, options, onChange, disabled, label }: { value: T; options: { v: T; label: ReactNode }[]; onChange: (v: T) => void; disabled?: boolean; /** the group's accessible name */ label: string }) {
  return <SegmentedControl<T> label={label} value={value} options={options.map((o) => ({ value: o.v, label: o.label }))} onChange={onChange} disabled={disabled} />;
}

/** Text-only empty message. Use EmptyState from "@/ui" (icon, title, body, action). */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="grid h-full place-items-center px-4 text-center text-xs text-ink-3">{children}</div>;
}

export function Dot({ color, size = 8, blink }: { color: string; size?: number; blink?: boolean }) {
  return <span className={`inline-block shrink-0 rounded-full ${blink ? "blink" : ""}`} style={{ width: size, height: size, background: color }} />;
}

/** Small inline sparkline from an array. Use Sparkline from "@/ui". */
export function Spark({ data, w = 120, h = 28, color = "var(--ink-2)" }: { data: number[]; w?: number; h?: number; color?: string }) {
  return <Sparkline data={data} width={w} height={h} color={color === "var(--ink-2)" ? undefined : color} />;
}
