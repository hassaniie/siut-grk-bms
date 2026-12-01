"use client";
// Historical trends: pick up to 8 pens, ranges from 1 h to 30 days, compare with the previous period.
import { Download, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { PointDef, Registry, SystemId } from "@bms/shared";
import { SYSTEM_BY_ID } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { simNow, useLive } from "@/data/live";
import { dateTime, pkt } from "@/lib/format";
import { useView } from "@/state/view";
import { chartTheme, EChart } from "@/ui/EChart";
import { RailCard, useApi, useTick, WsLayout } from "../kit";
import { Button, EmptyState, FilterChips, IconButton, ListRow, PageDots, SegmentedControl, Switch, TextField, usePaged } from "@/ui";

type Range = "1h" | "6h" | "24h" | "7d" | "30d";
const SPAN: Record<Range, number> = { "1h": 3600_000, "6h": 6 * 3600_000, "24h": 86400_000, "7d": 7 * 86400_000, "30d": 30 * 86400_000 };
const MAX_PENS = 8;
interface Series { from: number; to: number; step: number; t: number[]; series: Record<string, (number | null)[]>; enums: Record<string, string[] | undefined> }

function presets(reg: Registry | null): { id: string; label: string; pens: string[] }[] {
  // the dialysis bays' own room sensors (F10), and the AHUs' supply and return air
  const sensorIn = (room: string) => reg?.devices.find((d) => d.kind === "env" && d.room === room)?.id;
  const bays = ["FF-BAY1", "FF-BAY2", "FF-BAY3", "FF-BAY4", "FF-BAY5", "FF-BAY6"].map(sensorIn).filter(Boolean).map((id) => `${id}.temp`);
  const ahus = (reg?.devices ?? []).filter((d) => d.kind === "ahu");
  return [
    { id: "demand", label: "Demand & solar", pens: ["RF.LV.EN.EMI1.kw", "RF.LV.EN.EMI2.kw", "RF.LV.EN.EMPV.kw"] },
    { id: "bays", label: "Dialysis bays °C", pens: bays },
    { id: "ahu-sa", label: "AHU supply air °C", pens: ahus.map((d) => `${d.id}.sat`) },
    { id: "ahu-ra", label: "AHU return air °C", pens: ahus.map((d) => `${d.id}.rat`) },
    { id: "tanks", label: "Tank levels", pens: ["SITE.WH1.WT.UGT1.level", "SITE.WH2.WT.UGT2.level", "RF.BMW.WT.OHWT.level"] },
    { id: "tx", label: "Transformer", pens: ["SITE.TX.EN.TX01.load", "SITE.TX.EN.TX01.oilT"] },
    { id: "gens", label: "Gensets", pens: ["SITE.GEN.EN.GEN1.kw", "SITE.GEN.EN.GEN2.kw", "SITE.GEN.EN.GEN1.engT", "SITE.GEN.EN.GEN2.engT"] },
    { id: "wx", label: "Weather", pens: ["RF.ROOF.ST.WX01.temp", "RF.ROOF.ST.WX01.rh", "RF.ROOF.ST.WX01.solar"] },
  ];
}

const label = (reg: Registry | null, id: string) => {
  const p = reg?.pointById.get(id);
  const d = p ? reg?.deviceById.get(p.device) : undefined;
  return { tag: d?.tag ?? id, name: p?.name ?? "", unit: p?.unit ?? (p?.enum ? "state" : p?.type === "bool" ? "on/off" : ""), room: d?.room ? ROOMS.get(d.room)?.room.name ?? "" : "", p };
};
const tlabel = (t: number, long: boolean) => {
  const d = pkt(t);
  const hm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  return long ? `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")} ${hm}` : hm;
};

function PenPicker({ pens, toggle }: { pens: string[]; toggle: (id: string) => void }) {
  const reg = useLive((s) => s.registry);
  const [q, setQ] = useState("");
  const [sys, setSys] = useState<"all" | SystemId>("all");
  const points = useMemo(() => {
    if (!reg) return [] as PointDef[];
    const needle = q.trim().toLowerCase();
    return reg.points.filter((p) => {
      if (!p.history) return false;
      const d = reg.deviceById.get(p.device)!;
      if (sys !== "all" && d.system !== sys) return false;
      if (!needle) return true;
      return `${d.tag} ${d.name} ${p.name} ${d.room ? ROOMS.get(d.room)?.room.name ?? "" : ""}`.toLowerCase().includes(needle);
    });
  }, [reg, q, sys]);
  const pg = usePaged(points, 2.4, 0);
  return (
    <RailCard title={`Points · ${points.length}`}>
      <TextField label="Search points" hideLabel size="md" icon={Search} value={q} onChange={setQ} placeholder="Search tag, room or signal" />
      <FilterChips value={sys} onChange={setSys} options={(["all", "hvac", "energy", "water", "lighting", "fire", "site"] as const).map((s) => ({ value: s, label: s === "all" ? "All" : s === "site" ? "Weather" : SYSTEM_BY_ID[s].short }))} />
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((p) => {
          const l = label(reg, p.id);
          const on = pens.includes(p.id);
          return (
            <ListRow key={p.id} className="h-10" selected={on} disabled={!on && pens.length >= MAX_PENS} onClick={() => toggle(p.id)}>
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{l.tag} · {l.name}</span><span className="block truncate text-2xs text-ink-3">{l.room || "—"}{l.unit ? ` · ${l.unit}` : ""}</span></span>
              {on ? <X className="text-ink-2 ic" /> : <Plus className="text-ink-3 ic" />}
            </ListRow>
          );
        })}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </RailCard>
  );
}

export function TrendsWorkspace() {
  const reg = useLive((s) => s.registry);
  const theme = useView((s) => s.theme);
  const P = useMemo(() => presets(reg), [reg]);
  const [pens, setPens] = useState<string[]>(["RF.LV.EN.EMI1.kw", "RF.LV.EN.EMI2.kw", "RF.LV.EN.EMPV.kw"]);
  const [range, setRange] = useState<Range>("24h");
  const [compare, setCompare] = useState(false);
  const tick = useTick(30_000);
  const win = useMemo(() => {
    const to = simNow();
    const span = SPAN[range];
    return { from: to - span, to, span, step: Math.max(10_000, Math.round(span / 300)) };
  }, [range, range === "1h" || range === "6h" || range === "24h" ? tick : 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = pens.join(",");
  const cur = useApi<Series>(pens.length ? `/api/history?points=${q}&from=${win.from}&to=${win.to}&step=${win.step}` : null);
  const prev = useApi<Series>(compare && pens.length ? `/api/history?points=${q}&from=${win.from - win.span}&to=${win.to - win.span}&step=${win.step}` : null);
  const toggle = (id: string) => setPens((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= MAX_PENS ? p : [...p, id]));

  const option = useMemo(() => {
    const data = cur.data;
    if (!data || !pens.length) return {};
    const th = chartTheme();
    const units: string[] = [];
    for (const id of pens) { const u = label(reg, id).unit; if (!units.includes(u)) units.push(u); }
    const axisOf = (id: string) => Math.min(1, units.indexOf(label(reg, id).unit));
    const long = SPAN[range] > 86400_000;
    const series = pens.flatMap((id, i) => {
      const l = label(reg, id);
      const stepped = l.p?.type === "bool" || Boolean(l.p?.enum);
      const color = th.series[i % th.series.length];
      const main = { name: `${l.tag} · ${l.name}`, type: "line", showSymbol: false, step: stepped ? "end" : undefined, smooth: !stepped && !long, yAxisIndex: axisOf(id), lineStyle: { width: 1.6, color }, itemStyle: { color }, data: data.t.map((t, k) => [t, data.series[id]?.[k] ?? null]) };
      if (!compare || !prev.data) return [main];
      const pd = prev.data;
      return [main, { name: `${l.tag} · previous`, type: "line", showSymbol: false, step: main.step, smooth: main.smooth, yAxisIndex: main.yAxisIndex, lineStyle: { width: 1, type: "dashed", color, opacity: 0.6 }, itemStyle: { color }, data: pd.t.map((t, k) => [t + win.span, pd.series[id]?.[k] ?? null]) }];
    });
    return {
      textStyle: th.textStyle,
      grid: { left: 54, right: units.length > 1 ? 54 : 18, top: 34, bottom: 52 },
      tooltip: { ...th.tooltip, formatter: (ps: { value: [number, number | null]; seriesName: string; marker: string }[]) => `${dateTime(ps[0]?.value[0] ?? 0)}<br/>${ps.map((p) => `${p.marker}${p.seriesName}: <b>${p.value[1] == null ? "—" : Number(p.value[1]).toFixed(2)}</b>`).join("<br/>")}` },
      legend: { top: 0, left: 0, type: "scroll", textStyle: { color: th.textStyle.color, fontSize: 11 }, itemWidth: 12, itemHeight: 8 },
      xAxis: { type: "time", min: win.from, max: win.to, ...th.axis, axisLabel: { ...th.axis.axisLabel, formatter: (v: number) => tlabel(v, long) } },
      yAxis: units.slice(0, 2).map((u, i) => ({ type: "value", name: u, scale: true, position: i ? "right" : "left", nameTextStyle: { color: th.axis.axisLabel.color, fontSize: 11 }, ...th.axis, splitLine: i ? { show: false } : th.axis.splitLine })),
      dataZoom: [{ type: "inside" }, { type: "slider", height: 16, bottom: 8, borderColor: "transparent", textStyle: { color: th.axis.axisLabel.color, fontSize: 11 }, labelFormatter: (v: number) => tlabel(v, long) }],
      series,
    };
  }, [cur.data, prev.data, pens, reg, compare, theme, range, win]);

  const exportCsv = () => {
    const data = cur.data;
    if (!data) return;
    const head = ["time_pkt", ...pens.map((id) => { const l = label(reg, id); return `${l.tag} ${l.name}${l.unit ? ` (${l.unit})` : ""}`; })];
    const lines = data.t.map((t, k) => [dateTime(t), ...pens.map((id) => data.series[id]?.[k] ?? "")].join(","));
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `trend-${range}-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <WsLayout rail={<PenPicker pens={pens} toggle={toggle} />}>
      <div className="flex flex-none flex-wrap items-center gap-2">
        <SegmentedControl label="Trend period" value={range} onChange={setRange} options={(Object.keys(SPAN) as Range[]).map((r) => ({ value: r, label: r }))} />
        <span className="flex items-center gap-2 text-xs text-ink-2"><Switch checked={compare} onChange={setCompare} label="Compare previous period" /> Compare previous</span>
        <span className="h-5 w-px bg-line" />
        <span className="micro">Presets</span>
        {P.map((p) => <Button key={p.id} size="sm" onClick={() => setPens(p.pens.slice(0, MAX_PENS))}>{p.label}</Button>)}
        <div className="flex-1" />
        <Button icon={Download} disabled={!cur.data} onClick={exportCsv}>CSV</Button>
      </div>
      <div className="flex flex-none flex-wrap gap-1.5">
        {pens.map((id, i) => {
          const l = label(reg, id);
          return (
            <span key={id} className="chip h-[max(24px,1.75rem)] gap-1.5 pl-2 pr-1">
              <span className="h-2 w-2 rounded-full" style={{ background: chartTheme().series[i % 7] }} />
              {l.tag} · {l.name}{l.unit ? ` (${l.unit})` : ""}
              <IconButton icon={X} size="xs" label="Remove pen" onClick={() => toggle(id)} />
            </span>
          );
        })}
        {!pens.length && <span className="text-xs text-ink-3">Add points from the list on the right, or choose a preset.</span>}
      </div>
      <div className="panel min-h-0 flex-1 p-2">{pens.length ? (cur.loading && !cur.data ? <EmptyState variant="text">Loading history…</EmptyState> : <EChart option={option} />) : <EmptyState variant="text">No pens selected</EmptyState>}</div>
    </WsLayout>
  );
}
