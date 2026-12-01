"use client";
import type { PointDef, Scalar } from "@bms/shared";
import { useLive } from "@/data/live";
import { useTag } from "@/data/tags";
import { cap, fmt } from "@/lib/format";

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
