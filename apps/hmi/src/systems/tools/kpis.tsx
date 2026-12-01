"use client";
// Alarm-system KPIs (F4): is the alarm load one an operator can handle? Judged against EEMUA 191 and ISA-18.2:
// about 1 alarm per 10 minutes is manageable, more than 10 is a flood; nothing should stand for a day or chatter;
// a P1 should be acknowledged within a minute. The top 10 alarms usually carry most of the load: fix those first.
import { Crosshair } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { Priority } from "@bms/shared";
import { PRIORITY_LABEL } from "@bms/shared";
import { useLive } from "@/data/live";
import { fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { chartTheme, cssVar, EChart } from "@/ui/EChart";
import { Seg } from "@/ui/primitives";
import { RailCard, useApi, useTick, WsLayout } from "../kit";
import { cx, ListRow, PriorityMark as UiPriorityMark, Tooltip } from "@/ui";

interface AlarmKpis {
  from: number;
  to: number;
  total: number;
  perTenMin: { avg: number; peak: number };
  floods: { windows: number; pctTime: number };
  standing: number;
  chattering: { id: string; message: string; device: string; activations: number }[];
  top: { id: string; code?: string; message: string; device: string; activations: number; share: number }[];
  topShare: number;
  byPriority: Record<Priority, number>;
  ackSeconds: { median: number | null; mean: number | null; p1Median: number | null; p1Within60: number | null };
  clearMinutes: { median: number | null; mean: number | null };
  series: { t: number; n: number }[];
  bucketMin: number;
}
type Range = "24h" | "7d" | "30d";
const RANGE_LABEL: Record<Range, string> = { "24h": "24 h", "7d": "7 days", "30d": "30 days" };

const dur = (s: number | null) => (s === null ? "—" : s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${fmt(s / 60, 1)} min` : `${fmt(s / 3600, 1)} h`);
const mins = (m: number | null) => (m === null ? "—" : m < 120 ? `${fmt(m, 0)} min` : `${fmt(m / 60, 1)} h`);

/** one KPI: its value, the target it is judged by, and a quiet colour only when it misses (ISA-101) */
function Tile({ label, value, target, miss = false, sub }: { label: string; value: ReactNode; target: string; miss?: boolean; sub?: ReactNode }) {
  return (
    <div className="panel flex min-w-0 flex-col gap-0.5 p-3">
      <div className="micro truncate">{label}</div>
      <div className={cx("big num text-display-sm leading-tight", miss ? "text-p3-text" : undefined)}>{value}</div>
      <div className="truncate text-2xs text-ink-3">{target}{sub ? <> · {sub}</> : null}</div>
    </div>
  );
}

export function KpiTab({ tabs }: { tabs: ReactNode }) {
  const [range, setRange] = useState<Range>("7d");
  const tick = useTick(60_000);
  const { data, loading } = useApi<AlarmKpis>(`/api/kpi/alarms?range=${range}&t=${tick}`);
  const theme = useView((s) => s.theme);
  const k = data;
  const option = useMemo(() => {
    if (!k) return {};
    const th = chartTheme();
    const step = k.bucketMin;
    const lbl = (t: number) => {
      const d = new Date(t + 5 * 3600_000);
      const hm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
      return step >= 60 ? `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })}${step < 360 ? ` ${hm}` : ""}` : hm;
    };
    const flood = cssVar("--p2"), ok = cssVar("--ink-3"), warn = cssVar("--p3");
    return {
      textStyle: th.textStyle,
      grid: { ...th.grid, top: 18, left: 36 },
      tooltip: { ...th.tooltip, valueFormatter: (v: number) => `${v} alarm${v === 1 ? "" : "s"} in the busiest 10 min` },
      xAxis: { type: "category", data: k.series.map((x) => lbl(x.t)), ...th.axis, axisLabel: { ...th.axis.axisLabel, hideOverlap: true } },
      yAxis: { type: "value", minInterval: 1, ...th.axis },
      series: [{
        type: "bar",
        barMaxWidth: 10,
        data: k.series.map((x) => ({ value: x.n, itemStyle: { color: x.n > 10 ? flood : x.n > 1 ? warn : ok } })),
        markLine: {
          symbol: "none",
          silent: true,
          label: { color: th.textStyle.color, fontSize: 11, position: "insideEndTop" },
          data: [
            { yAxis: 1, lineStyle: { color: ok, type: "dashed" }, label: { formatter: "target 1" } },
            { yAxis: 10, lineStyle: { color: flood, type: "dashed" }, label: { formatter: "flood 10" } },
          ],
        },
      }],
    };
  }, [k, theme]);
  const reg = useLive((s) => s.registry);
  const tag = (id: string) => reg?.deviceById.get(id)?.tag ?? id;
  const locate = (device: string) => {
    const d = reg?.deviceById.get(device);
    if (d) useView.getState().selectDevice(d.id, d.floor, d.room);
  };
  const mix = k ? ([1, 2, 3, 4] as Priority[]).map((p) => ({ p, n: k.byPriority[p] })) : [];
  const mixTotal = mix.reduce((s, x) => s + x.n, 0) || 1;

  return (
    <WsLayout rail={
      <RailCard title="Top 10 alarms" right={k ? <span className="micro">{fmt(k.topShare, 0)} % of all</span> : undefined}>
        {k?.top.length ? (
          <div className="flex min-h-0 flex-col">
            {k.top.map((x, i) => (
              <ListRow key={x.id} className="py-1" aria-label={`${x.message}: show it on the model`} onClick={() => locate(x.device)}>
                <span className="num w-4 shrink-0 text-ink-3">{i + 1}</span>
                <span className="min-w-0 flex-1"><span className="block truncate">{x.message}</span><span className="block truncate text-2xs text-ink-3">{tag(x.device)}{x.code ? ` · ${x.code}` : ""}</span></span>
                <span className="num shrink-0 text-right">{x.activations}<span className="block text-2xs text-ink-3">{fmt(x.share, 0)} %</span></span>
                <Crosshair className="shrink-0 text-ink-3 ic" aria-hidden />
              </ListRow>
            ))}
          </div>
        ) : (
          <div className="text-xs text-ink-3">{loading ? "Loading…" : "No alarms in this range"}</div>
        )}
        <div className="mt-auto text-2xs text-ink-3">The alarms that come back most. Fixing their causes (or rationalising them) cuts the load fastest.</div>
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        <Seg label="KPI period" value={range} onChange={setRange} options={(["24h", "7d", "30d"] as Range[]).map((r) => ({ v: r, label: RANGE_LABEL[r] }))} />
        {k && <span className="num text-xs text-ink-3">{k.total} alarm activations · operator alarms only</span>}
      </div>
      <div className="grid flex-none grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-2">
        <Tile label="Alarms per 10 min" value={k ? fmt(k.perTenMin.avg, 2) : "—"} target="target ≤ 1" miss={!!k && k.perTenMin.avg > 1} sub={k ? `busiest ${k.perTenMin.peak}` : undefined} />
        <Tile label="Floods" value={k ? k.floods.windows : "—"} target="> 10 in 10 min" miss={!!k && k.floods.pctTime >= 1} sub={k ? `${fmt(k.floods.pctTime, 1)} % of the time` : undefined} />
        <Tile label="Standing" value={k ? k.standing : "—"} target="active > 24 h · target < 5" miss={!!k && k.standing >= 5} />
        <Tile label="Chattering" value={k ? k.chattering.length : "—"} target="3 in 10 min · target 0" miss={!!k && k.chattering.length > 0} />
        <Tile label="Time to acknowledge" value={k ? dur(k.ackSeconds.median) : "—"} target="median" sub={k?.ackSeconds.p1Median != null ? `P1 ${dur(k.ackSeconds.p1Median)}, ${k.ackSeconds.p1Within60} % within 60 s` : "no P1 alarms"} miss={!!k && (k.ackSeconds.p1Within60 ?? 100) < 90} />
        <Tile label="Time to clear" value={k ? mins(k.clearMinutes.median) : "—"} target="median, activation to normal" />
      </div>
      <div className="panel flex min-h-0 flex-1 flex-col gap-2 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="micro">Busiest 10 minutes per {k?.bucketMin === 10 ? "10 minutes" : k?.bucketMin === 60 ? "hour" : "6 hours"}</span>
          {mix.length > 0 && (
            <Tooltip content="EEMUA 191 suggests roughly 5 % high, 15 % medium and 80 % low priority">
              <span className="flex items-center gap-3 text-2xs text-ink-3">
                Priority mix
                {mix.map((x) => (
                  <span key={x.p} className="flex items-center gap-1">
                    <UiPriorityMark priority={x.p} size="sm" />
                    <span className="num">{Math.round((x.n / mixTotal) * 100)} %</span>
                    <span className="sr-only">{PRIORITY_LABEL[x.p]}</span>
                  </span>
                ))}
              </span>
            </Tooltip>
          )}
        </div>
        <div className="min-h-0 flex-1"><EChart option={option} /></div>
        {k && k.chattering.length > 0 && (
          <div className="truncate text-2xs text-ink-3">Chattering: {k.chattering.slice(0, 3).map((c) => `${c.message} · ${tag(c.device)} (${c.activations}×)`).join(" · ")}{k.chattering.length > 3 ? ` · +${k.chattering.length - 3} more` : ""}</div>
        )}
      </div>
    </WsLayout>
  );
}
