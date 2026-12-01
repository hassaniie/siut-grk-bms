"use client";
import { Power } from "lucide-react";
import type { PointDef, Scalar } from "@bms/shared";
import { writePoint } from "@/data/commands";
import { useLive } from "@/data/live";
import { useTag } from "@/data/tags";
import { cap, fmt } from "@/lib/format";
import { cx, SegmentedControl, Slider, Stepper, Switch, Tooltip, usePoint, useWritable } from "@/ui";

export { usePoint, useWritable } from "@/ui";

/** On/off switch bound to a writable point. Use Switch from "@/ui" (`point`). */
export function PointToggle({ id, label }: { id: string; label?: string }) {
  const p = usePoint(id);
  return <Switch point={id} label={label ?? p?.name ?? ""} />;
}

export function PowerButton({ id }: { id: string }) {
  const p = usePoint(id);
  const ok = useWritable(p);
  const [v, q] = useTag(id);
  const on = Boolean(v);
  return (
    <Tooltip content={on ? "Switch off" : "Switch on"}>
      <button type="button" aria-label={on ? "Switch off" : "Switch on"} aria-pressed={on} className={cx("flex h-11 w-11 items-center justify-center rounded-full border transition-colors disabled:opacity-disabled", on ? "border-ink bg-ink text-ink-inv" : "border-line-2 text-ink-2")} disabled={!ok || q === "bad"} onClick={() => void writePoint(id, !on)}>
        <Power className="ic ic-lg" />
      </button>
    </Tooltip>
  );
}

/** Segmented choice bound to a writable enum point. Use SegmentedControl from "@/ui" (`point`). */
export function PointSeg({ id, options, labels }: { id: string; options?: string[]; labels?: Record<string, string> }) {
  const p = usePoint(id);
  return <SegmentedControl point={id} label={p?.name ?? ""} options={options?.map((o) => ({ value: o, label: labels?.[o] ?? o }))} labels={labels} />;
}

/** Large set-point editor (− value +), commits after a short pause. Use Stepper from "@/ui". */
export function SetpointStepper({ ids, step = 0.5, unit = "°C", min = 16, max = 30, big = true }: { ids: string[]; step?: number; unit?: string; min?: number; max?: number; big?: boolean }) {
  return <Stepper point={ids} label="Set point" step={step} unit={unit} min={min} max={max} decimals={1} size={big ? "md" : "sm"} />;
}

/** Slider bound to a writable point, written on release. Use Slider from "@/ui" (`point`). */
export function PointSlider({ id, unit = "%" }: { id: string; unit?: string }) {
  const p = usePoint(id);
  return <Slider point={id} unit={unit} label={p?.name ?? "Level"} />;
}

/** read-only key/value rows for a device's points */
export function PointRows({ deviceId, keys, cols = 1 }: { deviceId: string; keys?: string[]; cols?: number }) {
  const reg = useLive((s) => s.registry);
  const pts = (reg?.pointsByDevice.get(deviceId) ?? []).filter((p) => !keys || keys.includes(p.key));
  const ordered = keys ? keys.map((k) => pts.find((p) => p.key === k)).filter(Boolean) as PointDef[] : pts;
  return (
    <div className="grid gap-x-4" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))` }}>
      {ordered.map((p) => <PointRow key={p.id} p={p} />)}
    </div>
  );
}
function PointRow({ p }: { p: PointDef }) {
  const [v, q] = useTag(p.id);
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-line py-1 text-xs">
      <span className="truncate text-ink-3">{p.name}</span>
      <span className={`num shrink-0 ${q === "stale" ? "q-stale" : ""} ${q === "bad" ? "q-bad rounded-xs px-1" : ""}`}>{fmtPoint(p, v, q)}</span>
    </div>
  );
}
export function fmtPoint(p: PointDef | undefined, v: Scalar, q?: string) {
  if (q === "bad" || v === null || v === undefined) return "----";
  if (typeof v === "string") return v === "" ? "—" : cap(v);
  if (typeof v === "boolean") return v ? (p?.key === "fail" || p?.key === "fault" ? "FAULT" : "ON") : p?.key === "fail" || p?.key === "fault" ? "OK" : "OFF";
  return `${fmt(v, p?.decimals ?? 1)}${p?.unit ? " " + p.unit : ""}`;
}
