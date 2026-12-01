"use client";
// Reports (FRS): PDF via jsPDF + autotable, Excel via exceljs. Data comes from the gateway historian.
import { FileDown, FileSpreadsheet } from "lucide-react";
import { useEffect, useState } from "react";
import type { Alarm, BmsEvent, Registry, SystemId } from "@bms/shared";
import { canReport, PRIORITY_LABEL, SLD_NODES, SYSTEM_BY_ID, TARIFF_PKR_PER_KWH } from "@bms/shared";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { toast } from "@/data/commands";
import { api } from "@/data/gateway";
import { simNow, useLive } from "@/data/live";
import { useSession } from "@/data/session";
import { tags } from "@/data/tags";
import { dateTime, pkt } from "@/lib/format";
import { RailCard, WsLayout } from "../kit";
import { Button, type Column, DataTable, EmptyState, SegmentedControl, Tile } from "@/ui";

type Rng = "today" | "7d" | "30d" | "month";
type Cell = string | number;
interface ReportData { columns: string[]; rows: Cell[][]; summary?: [string, string][] }
interface ReportDef { id: string; title: string; desc: string; system?: string; snapshot?: boolean; load: (from: number, to: number, reg: Registry) => Promise<ReportData> }

const get = <T,>(path: string) => api<T>(path);
const roomName = (id?: string) => (id ? ROOMS.get(id)?.room.name ?? id : "");
const sys = (s?: string) => (s ? SYSTEM_BY_ID[s as SystemId]?.short ?? s : "");
const num = (v: number, d = 1) => Number(v.toFixed(d));
const dayLabel = (t: number) => { const d = pkt(t); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`; };
const BLENDED = (TARIFF_PKR_PER_KWH.peak * 5 + TARIFF_PKR_PER_KWH.offPeak * 19) / 24;

const REPORTS: ReportDef[] = [
  {
    id: "alarm-record", title: "Alarm record", desc: "Every alarm with activation, clearance, acknowledgement and duration.",
    load: async (from, to, reg) => {
      const list = await get<Alarm[]>(`/api/alarms/history?from=${from}&to=${to}&limit=20000`);
      return {
        columns: ["Activated", "Priority", "System", "Device", "Message", "Location", "Value", "Cleared", "Duration (min)", "Acknowledged by"],
        rows: list.map((a) => [dateTime(a.activeAt), `P${a.priority} ${PRIORITY_LABEL[a.priority]}`, sys(a.system), reg.deviceById.get(a.device)?.tag ?? a.device, a.message, a.room ? roomName(a.room) : FLOOR_LABEL[a.floor], typeof a.value === "number" ? num(a.value, 2) : String(a.value ?? ""), a.rtnAt ? dateTime(a.rtnAt) : "active", a.rtnAt ? Math.round((a.rtnAt - a.activeAt) / 60000) : "", a.ackBy ?? ""]),
        summary: [["Alarms", String(list.length)], ...([1, 2, 3, 4] as const).map((p): [string, string] => [`P${p}`, String(list.filter((a) => a.priority === p).length)])],
      };
    },
  },
  {
    id: "audit-log", title: "Event & audit log", desc: "Sign-ins, commands, acknowledgements and automation steps.",
    load: async (from, to) => {
      const list = await get<BmsEvent[]>(`/api/events?from=${from}&to=${to}&limit=20000`);
      return { columns: ["Time", "Kind", "System", "User", "Event"], rows: list.map((e) => [dateTime(e.t), e.kind, sys(e.system), e.user ?? "", e.text]), summary: [["Events", String(list.length)], ["Commands", String(list.filter((e) => e.kind === "command").length)]] };
    },
  },
  {
    id: "hvac-hours", title: "HVAC running hours & energy", desc: "Per unit (AHUs, condensing units, split ACs, exhaust fans): status, running hours and metered energy (snapshot).", snapshot: true,
    load: async (_f, _t, reg) => {
      const kinds: Record<string, string> = { ahu: "AHU", cu: "Condensing unit", split: "Split AC", ef: "Exhaust fan" };
      const units = reg.devices.filter((d) => d.kind in kinds);
      const serves = (d: (typeof units)[number]) => String((d.meta as { area?: string } | undefined)?.area ?? roomName(d.room));
      const metered = (k: string) => k === "ahu" || k === "split";
      const rows = units.map((d) => [d.tag, kinds[d.kind], serves(d), d.floor, tags.str(`${d.id}.status`), num(tags.num(`${d.id}.hours`), 0), metered(d.kind) ? num(tags.num(`${d.id}.kwh`), 0) : ""] as Cell[]);
      return { columns: ["Unit", "Type", "Serves", "Floor", "Status", "Running hours", "Energy kWh"], rows, summary: [["Units", String(units.length)], ["Energy (AHU fans and heater, split ACs)", `${Math.round(units.filter((d) => metered(d.kind)).reduce((a, d) => a + tags.num(`${d.id}.kwh`), 0)).toLocaleString()} kWh`]] };
    },
  },
  {
    id: "energy-kwh", title: "Energy consumption & MDI", desc: "Daily kWh by source with estimated cost, plus maximum demand.",
    load: async (from, to) => {
      const meters = ["RF.LV.EN.EMI1", "RF.LV.EN.EMI2", "RF.LV.EN.EMPV"];
      const r = await get<{ buckets: { start: number; label: string }[]; rows: Record<string, number[]> }>(`/api/energy/consumption?meters=${meters.join(",")}&from=${from}&to=${to}&bucket=day`);
      const rows = r.buckets.map((b, i) => { const g = r.rows[meters[0]][i] ?? 0, gen = r.rows[meters[1]][i] ?? 0, pv = r.rows[meters[2]][i] ?? 0; return [dayLabel(b.start), num(g), num(gen), num(pv), num(g + gen + pv), Math.round(g * BLENDED)] as Cell[]; });
      const tot = rows.reduce((a, x) => a + Number(x[4]), 0);
      return { columns: ["Date", "Grid kWh", "Generator kWh", "Solar kWh", "Total kWh", "Est. grid cost PKR"], rows, summary: [["Total", `${Math.round(tot).toLocaleString()} kWh`], ["MDI this month", `${tags.num("RF.LV.EN.EMI1.mdi").toFixed(1)} kW at ${tags.str("RF.LV.EN.EMI1.mdiAt")}`]] };
    },
  },
  {
    id: "feeder-kwh", title: "Feeder energy breakdown", desc: "kWh per LV feeder for the period.",
    load: async (from, to) => {
      const fs = SLD_NODES.filter((n) => /\.F\d\d$/.test(n.id));
      const r = await get<{ rows: Record<string, number[]> }>(`/api/energy/consumption?meters=${fs.map((f) => f.meter).join(",")}&from=${from}&to=${to}&bucket=month`);
      const rows = fs.map((f) => [f.label, f.sub ?? "", num((r.rows[f.meter!] ?? []).reduce((a, b) => a + b, 0), 0)] as Cell[]).sort((a, b) => Number(b[2]) - Number(a[2]));
      return { columns: ["Feeder", "Rating / use", "Energy kWh"], rows };
    },
  },
  {
    id: "lighting-switching", title: "Lighting switching record", desc: "Every group switching with source (auto, schedule, manual, gang, emergency).",
    load: async (from, to) => {
      const list = await get<{ t: number; tag: string; room: string; on: boolean; level: number; source: string }[]>(`/api/lighting/switching?from=${from}&to=${to}`);
      return { columns: ["Time", "Group", "Space", "Switched", "Level %", "Source"], rows: list.map((s) => [dateTime(s.t), s.tag, s.room, s.on ? "ON" : "OFF", s.level, s.source]), summary: [["Switching operations", String(list.length)]] };
    },
  },
  {
    id: "water-levels", title: "Water levels & consumption", desc: "Hourly tank levels, demand and supply pressure.",
    load: async (from, to) => {
      const pts = ["RF.BMW.WT.OHWT.level", "SITE.WH1.WT.UGT1.level", "SITE.WH2.WT.UGT2.level", "RF.BMW.WT.FM01.flow", "RF.BMW.WT.PT01.bar"];
      const step = Math.max(3600_000, Math.round((to - from) / 720 / 3600_000) * 3600_000);
      const r = await get<{ t: number[]; series: Record<string, (number | null)[]> }>(`/api/history?points=${pts.join(",")}&from=${from}&to=${to}&step=${step}`);
      return { columns: ["Time", "OHWT %", "UGT-01 %", "UGT-02 %", "Demand L/min", "Pressure bar"], rows: r.t.map((t, i) => [dateTime(t), ...pts.map((p) => { const v = r.series[p]?.[i]; return v == null ? "" : num(v, p.endsWith("bar") ? 2 : 1); })]) };
    },
  },
  {
    id: "fire-devices", title: "Fire device status", desc: "Every detector, call point and sounder with state and analog value (snapshot).", snapshot: true,
    load: async (_f, _t, reg) => {
      const devs = reg.devices.filter((d) => ["smoke", "heat", "mcp", "sounder"].includes(d.kind));
      const st = (id: string, kind: string) => (kind === "sounder" ? (tags.bool(`${id}.fault`) ? "fault" : tags.bool(`${id}.on`) ? "sounding" : "normal") : tags.str(`${id}.state`));
      const rows = devs.map((d) => { const m = (d.meta ?? {}) as { loop?: number; address?: number }; return [d.tag, d.kind, roomName(d.room), d.zone ?? "", `${m.loop ?? ""}/${m.address ?? ""}`, st(d.id, d.kind), d.kind === "smoke" || d.kind === "heat" ? num(tags.num(`${d.id}.value`), 2) : ""] as Cell[]; });
      rows.sort((a, b) => (a[5] === "normal" ? 1 : 0) - (b[5] === "normal" ? 1 : 0));
      return { columns: ["Tag", "Type", "Location", "Zone", "Loop/addr", "State", "Value"], rows, summary: [["Devices", String(devs.length)], ["Abnormal", String(rows.filter((r) => r[5] !== "normal").length)]] };
    },
  },
];

function rangeWindow(rng: Rng): { from: number; to: number; text: string } {
  const to = simNow();
  const mid = to - ((to + 5 * 3600_000) % 86400_000);
  if (rng === "today") return { from: mid, to, text: `Today (${dayLabel(to)})` };
  if (rng === "7d") return { from: mid - 6 * 86400_000, to, text: `Last 7 days (${dayLabel(mid - 6 * 86400_000)} → ${dayLabel(to)})` };
  if (rng === "30d") return { from: mid - 29 * 86400_000, to, text: `Last 30 days (${dayLabel(mid - 29 * 86400_000)} → ${dayLabel(to)})` };
  const d = pkt(to);
  const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 5 * 3600_000;
  return { from: ms, to, text: `Month to date (${dayLabel(ms)} → ${dayLabel(to)})` };
}

const stamp = () => { const d = pkt(simNow()); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}`; };
function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function toPdf(def: ReportDef, data: ReportData, rangeText: string, user: string) {
  const { jsPDF } = await import("jspdf");
  const { autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  doc.setFont("helvetica", "bold"); doc.setFontSize(13);
  doc.text("SIUT Trust Hospital, Gujjar Khan — Building Management System", 36, 38);
  doc.setFont("helvetica", "normal"); doc.setFontSize(11);
  doc.text(def.title, 36, 56);
  doc.setFontSize(8.5); doc.setTextColor(110);
  doc.text(`${def.snapshot ? "Snapshot" : rangeText} · generated ${dateTime(simNow())} PKT by ${user}`, 36, 71);
  let y = 84;
  if (data.summary?.length) { doc.text(data.summary.map(([k, v]) => `${k}: ${v}`).join("    "), 36, y); y += 12; }
  doc.setTextColor(0);
  autoTable(doc, {
    head: [data.columns], body: data.rows.map((r) => r.map(String)), startY: y + 4, margin: { left: 36, right: 36 },
    styles: { fontSize: 8, cellPadding: 2.6, lineColor: [220, 220, 216], lineWidth: 0.4 }, // lint-type-ignore: PDF points (print), not screen pixels
    headStyles: { fillColor: [20, 23, 27], textColor: 255, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [246, 246, 244] },
    didDrawPage: () => { doc.setFontSize(7.5); doc.setTextColor(130); doc.text(`SIUT GRK BMS · ${def.title} · page ${doc.getNumberOfPages()}`, W - 36, doc.internal.pageSize.getHeight() - 18, { align: "right" }); doc.setTextColor(0); },
  });
  doc.save(`${def.id}-${stamp()}.pdf`);
}

async function toXlsx(def: ReportDef, data: ReportData, rangeText: string, user: string) {
  const mod = (await import("exceljs")) as unknown as { Workbook?: new () => import("exceljs").Workbook; default?: { Workbook: new () => import("exceljs").Workbook } };
  const Workbook = mod.Workbook ?? mod.default!.Workbook;
  const wb = new Workbook();
  wb.creator = "SIUT GRK BMS";
  const ws = wb.addWorksheet(def.title.slice(0, 31));
  ws.addRow(["SIUT Trust Hospital, Gujjar Khan — Building Management System"]).font = { bold: true, size: 13 };
  ws.addRow([def.title]).font = { bold: true, size: 11 };
  ws.addRow([`${def.snapshot ? "Snapshot" : rangeText} · generated ${dateTime(simNow())} PKT by ${user}`]).font = { color: { argb: "FF6E6E6E" }, size: 9 };
  for (const [k, v] of data.summary ?? []) ws.addRow([k, v]);
  ws.addRow([]);
  const head = ws.addRow(data.columns);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF14171B" } }; });
  for (const r of data.rows) ws.addRow(r);
  data.columns.forEach((c, i) => { ws.getColumn(i + 1).width = Math.min(48, Math.max(10, c.length + 2, ...data.rows.slice(0, 200).map((r) => String(r[i] ?? "").length + 2))); });
  ws.views = [{ state: "frozen", ySplit: head.number }];
  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${def.id}-${stamp()}.xlsx`);
}

export function ReportsWorkspace() {
  const reg = useLive((s) => s.registry);
  const user = useSession((s) => s.user);
  const [id, setId] = useState(REPORTS[0].id);
  const [rng, setRng] = useState<Rng>("7d");
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"" | "pdf" | "xlsx">("");
  const def = REPORTS.find((r) => r.id === id)!;
  const win = rangeWindow(rng);
  const allowed = canReport(user?.role);
  useEffect(() => {
    if (!reg) return;
    let alive = true;
    setLoading(true);
    const w = rangeWindow(rng);
    def.load(w.from, w.to, reg).then((d) => { if (alive) setData(d); }).catch((e: Error) => { if (alive) { setData(null); toast(`Report: ${e.message}`, "error"); } }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [id, rng, reg]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (kind: "pdf" | "xlsx") => {
    if (!data) return;
    setBusy(kind);
    try {
      await (kind === "pdf" ? toPdf : toXlsx)(def, data, win.text, user?.name ?? user?.username ?? "operator");
      toast(`${def.title} · ${kind.toUpperCase()} downloaded`, "ok");
    } catch (e) {
      toast(`Export failed: ${(e as Error).message}`, "error");
    } finally { setBusy(""); }
  };
  const rowsI = (data?.rows ?? []).map((r, i) => ({ i, r }));
  const cols: Column<{ i: number; r: Cell[] }>[] = (data?.columns ?? []).map((c, i) => ({ key: String(i), label: c, width: i === 0 ? "minmax(7rem,1fr)" : c.length > 12 || ["Message", "Event", "Location", "Space", "Room"].includes(c) ? "minmax(0,1.6fr)" : "minmax(0,1fr)", render: (x) => String(x.r[i] ?? "") }));
  return (
    <WsLayout rail={
      <RailCard title="Reports">
        {/* on touch the tiles are 44 px, so they sit closer together */}
        <div className="flex flex-col gap-2 comfortable:gap-1">
          {REPORTS.map((r) => (
            <Tile key={r.id} onClick={() => setId(r.id)} selected={r.id === id} className="w-full py-1.5">
              <span className="block text-xs font-medium">{r.title}</span>
              <span className="block truncate text-2xs text-ink-3">{r.snapshot ? "Snapshot · " : ""}{r.desc}</span>
            </Tile>
          ))}
        </div>
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{def.title}</div>
          <div className="truncate text-2xs text-ink-3">{def.snapshot ? "Snapshot of live values" : win.text} · {data ? `${data.rows.length.toLocaleString()} rows` : "…"}</div>
        </div>
        {!def.snapshot && <SegmentedControl label="Report period" value={rng} onChange={setRng} options={[{ value: "today", label: "Today" }, { value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }, { value: "month", label: "This month" }]} />}
        <Button icon={FileDown} disabled={!allowed || !data || busy !== ""} onClick={() => run("pdf")}>{busy === "pdf" ? "Building…" : "PDF"}</Button>
        <Button icon={FileSpreadsheet} disabled={!allowed || !data || busy !== ""} onClick={() => run("xlsx")}>{busy === "xlsx" ? "Building…" : "Excel"}</Button>
      </div>
      {data?.summary && <div className="flex flex-none flex-wrap gap-x-5 gap-y-1 text-xs">{data.summary.map(([k, v]) => <span key={k}><span className="micro">{k}</span> <span className="num ml-1">{v}</span></span>)}</div>}
      {!allowed && <div className="flex-none text-xs text-p3-text">Your role can view but not export reports.</div>}
      <div className="panel flex min-h-0 flex-1 flex-col p-2">
        {loading && !data ? <EmptyState variant="text">Preparing report…</EmptyState> : data ? <DataTable label={def.title} rows={rowsI} columns={cols} rowKey={(x) => String(x.i)} dense empty="No records for this period" /> : <EmptyState variant="text">No data</EmptyState>}
      </div>
    </WsLayout>
  );
}
