"use client";
// Meters and the Sparkline (design system cards): Bar, AnalogBar, BandBar, Gauge, Ring, Sparkline.
// Colour only for meaning: p2 / p1 past a warning or alarm limit, water and light for physical quantities.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { api } from "@/data/gateway";
import { simNow } from "@/data/live";
import { useSize } from "./hooks";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const frac = (v: number, max: number) => (max > 0 ? Math.max(0, Math.min(1, v / max)) : 0);
type Limit = "p1" | "p2" | undefined;
const limitOf = (v: number, warn?: number, alarm?: number): Limit => (alarm !== undefined && v >= alarm ? "p1" : warn !== undefined && v >= warn ? "p2" : undefined);
/** text in a limit's colour (full class names, so Tailwind finds them) */
const LIMIT_TEXT: Record<"p1" | "p2", string> = { p1: "text-p1-text", p2: "text-p2-text" };

// ---------------------------------------------------------------- Bar
export interface BarProps {
  value: number;
  max?: number;
  /** the fill turns p2 / p1 past these */
  warn?: number;
  alarm?: number;
  /** physical meaning only (a tank in water) */
  tone?: "water" | "light" | "accent";
  /** any other CSS colour (screens not yet on tones) */
  color?: string;
  /** height in px (the default is the bar token) */
  height?: number;
  className?: string;
}

export function Bar({ value, max = 100, warn, alarm, tone, color, height, className }: BarProps) {
  const lim = limitOf(value, warn, alarm);
  const style = { "--val": `${frac(value, max) * 100}%`, ...(height ? { "--bar-h": `${height}px` } : {}), ...(color && !lim && !tone ? { "--bar-c": color } : {}) } as CSSProperties;
  return (
    <div className={cx("bar", lim ? `b-${lim}` : tone && `b-${tone}`, className)} style={style}>
      <span />
    </div>
  );
}

// ---------------------------------------------------------------- AnalogBar
export interface AnalogBarProps {
  value: number;
  max: number;
  /** pre-alarm and alarm markers */
  pre?: number;
  alm?: number;
  unit?: string;
  decimals?: number;
}

/** A measured value with its pre-alarm and alarm marks (detector obscuration, gas level). */
export function AnalogBar({ value, max, pre, alm, unit, decimals = 1 }: AnalogBarProps) {
  const lim = limitOf(value, pre, alm);
  return (
    <div>
      <div className="analog-head">
        <span className={cx("big num text-display", lim && LIMIT_TEXT[lim])}>
          {Number.isFinite(value) ? value.toFixed(decimals) : "----"}
          <span className="unit">{unit}</span>
        </span>
        <span className="micro">
          {pre !== undefined && <>pre {pre}</>}
          {alm !== undefined && <> · alarm {alm}</>}
        </span>
      </div>
      <div className="analog-track" style={{ "--val": `${frac(value, max) * 100}%`, ...(lim ? { "--bar-c": `var(--${lim})` } : {}) } as CSSProperties}>
        <div className="fill" />
        {pre !== undefined && <span className="mark m-p2" style={{ left: `${frac(pre, max) * 100}%` }} />}
        {alm !== undefined && <span className="mark m-p1" style={{ left: `${frac(alm, max) * 100}%` }} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- BandBar
export interface BandBarProps {
  value: number;
  /** the healthy band [low, high] */
  band: [number, number];
  min: number;
  max: number;
  /** the pin's colour when the value is out of band (the alarm it would raise) */
  tone?: "p2" | "p3";
  label?: string;
  className?: string;
}

/** Where a value sits against its band (room temperature 20–25 °C, isolation pressure). */
export function BandBar({ value, band, min, max, tone, label, className }: BandBarProps) {
  const at = (v: number) => `${frac(v - min, max - min) * 100}%`;
  const out = value < band[0] || value > band[1];
  return (
    <div className={cx("band-track", className)} role="img" aria-label={label}>
      <span className="band" style={{ left: at(band[0]), width: `calc(${at(band[1])} - ${at(band[0])})` }} />
      <span className={cx("pin", out && tone && `pin-${tone}`)} style={{ left: at(value) }} />
    </div>
  );
}

// ---------------------------------------------------------------- Gauge
export interface GaugeProps {
  value: number;
  max: number;
  /** px */
  size?: number;
  label?: ReactNode;
  unit?: ReactNode;
  warn?: number;
  alarm?: number;
  decimals?: number;
}

/** Semi-circular gauge (energy consumption): the arc turns p2 / p1 past the limits, the warning zone tinted. */
export function Gauge({ value, max, size = 150, label, unit, warn, alarm, decimals = 0 }: GaugeProps) {
  const f = frac(value, max);
  const a0 = Math.PI * 0.8;
  const a1 = Math.PI * 2.2;
  // Points on the dial, rounded: the server and the browser compute sin / cos to different last digits, and an
  // unrounded path would not hydrate.
  const at = (a: number, r: number) => [Math.round((50 + r * Math.cos(a)) * 1000) / 1000, Math.round((50 + r * Math.sin(a)) * 1000) / 1000];
  const arc = (from: number, to: number, r: number) => {
    const [x0, y0] = at(from, r);
    const [x1, y1] = at(to, r);
    return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const lim = limitOf(value, warn, alarm);
  const ang = a0 + (a1 - a0) * f;
  const needle = lim ? `var(--${lim})` : "var(--ink)";
  const [nx0, ny0] = at(ang, 30);
  const [nx1, ny1] = at(ang, 46);
  return (
    <div className="gauge" style={{ width: size, height: size * 0.78 }}>
      <svg viewBox="0 0 100 78" aria-hidden>
        <path className="arc-track" d={arc(a0, a1, 40)} strokeWidth="5" strokeLinecap="round" />
        {warn !== undefined && <path className="arc-warn" d={arc(a0 + (a1 - a0) * frac(warn, max), a1, 40)} strokeWidth="5" />}
        <path className={cx("arc-val", lim && `a-${lim}`)} d={arc(a0, Math.max(a0 + 0.001, ang), 40)} strokeWidth="5" />
        <line x1={nx0} y1={ny0} x2={nx1} y2={ny1} stroke={needle} strokeWidth="1.5" />
      </svg>
      <div className="gauge-read">
        <div className={cx("big num text-display-sm", lim && LIMIT_TEXT[lim])}>{value.toLocaleString("en-US", { maximumFractionDigits: decimals, minimumFractionDigits: decimals })}</div>
        <div className="micro">{unit}</div>
        {label && <div className="mt-0.5 text-2xs text-ink-3">{label}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Ring
export interface RingProps {
  value: number;
  total: number;
  label?: ReactNode;
  /** px */
  size?: number;
  tone?: "accent" | "ink" | "p1" | "p2";
  /** any other CSS colour (screens not yet on tones) */
  color?: string;
  children?: ReactNode;
}

/** Status ring ("ON 13"): how many of a set are in a state. */
export function Ring({ value, total, label, size = 112, tone, color, children }: RingProps) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const f = total > 0 ? Math.min(1, value / total) : 0;
  const t = tone ?? (color ? undefined : "accent");
  return (
    <div className="status-ring" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" aria-hidden>
        <circle className="arc-track" cx="50" cy="50" r={r} strokeWidth="3" />
        <circle className={cx("arc-val", t && t !== "ink" && `a-${t}`)} cx="50" cy="50" r={r} strokeWidth="4.5" strokeDasharray={`${c * f} ${c}`} style={color && !t ? { stroke: color } : undefined} />
      </svg>
      <div className="status-ring-read">
        {label && <div className="micro">{label}</div>}
        {children ?? <div className="big num text-display-lg">{value}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Sparkline
/** A point's history over the last hours (refreshed every 30 s). */
export function usePointHistory(id: string | undefined, hours = 6) {
  const [data, setData] = useState<number[]>([]);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    const load = () => {
      const to = simNow();
      api<{ series: Record<string, (number | null)[]> }>(`/api/history?points=${encodeURIComponent(id)}&from=${to - hours * 3600_000}&to=${to}&step=${Math.round((hours * 3600_000) / 80)}`)
        .then((r) => {
          if (alive) setData((r.series[id] ?? []).filter((x): x is number => x !== null));
        })
        .catch(() => {});
    };
    load();
    const i = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(i);
    };
  }, [id, hours]);
  return data;
}

export interface SparklineProps {
  /** the values to draw, or */
  data?: number[];
  /** a point whose last `hours` of history to draw */
  point?: string;
  hours?: number;
  /** px; leave out to fill the container's width */
  width?: number;
  /** px */
  height?: number;
  /** a series colour other than ink-2 */
  color?: string;
  className?: string;
}

function sparkPath(data: number[], w: number, h: number) {
  const mn = Math.min(...data);
  const mx = Math.max(...data);
  const r = mx - mn || 1;
  return data.map((v, i) => `${i ? "L" : "M"}${((i / (data.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - mn) / r) * (h - 4)).toFixed(1)}`).join(" ");
}

/** A small trend without axes. One component for an array, a point's history, a fixed width or the container's. */
export function Sparkline({ data, point, hours = 6, width, height = 44, color, className }: SparklineProps) {
  const history = usePointHistory(data ? undefined : point, hours);
  const series = data ?? history;
  const [ref, size] = useSize<HTMLDivElement>();
  const w = width ?? Math.floor(size.w);
  const svg = (
    <svg className={cx("spark", width !== undefined && className)} width={w} height={height} style={color ? ({ "--spark-c": color } as CSSProperties) : undefined} aria-hidden>
      {series.length >= 2 && w > 0 && <path d={sparkPath(series, w, height)} />}
    </svg>
  );
  if (width !== undefined) return svg;
  return (
    <div ref={ref} className={cx("w-full", className)} style={{ height }}>
      {size.w > 0 && svg}
    </div>
  );
}
