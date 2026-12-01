"use client";
// Shift log and handover (F6). The report is built by the gateway from the records every console shares: the plant
// as it stands (open incidents, alarms, overrides, clinical rooms, supply and water, work orders) and what happened
// during the shift. Operators write what the next shift must know into the shift log; the outgoing operator hands
// over with a note and the incoming one accepts, both recorded in the audit journal. Nothing here scrolls: long
// lists page.
import { CheckCheck, FileDown, Handshake, Send } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { Handover, HandoverReport, Priority, ShiftEntry, ShiftInfo, ShiftTag } from "@bms/shared";
import { useCan } from "@/data/commands";
import { api } from "@/data/gateway";
import { openIncident } from "@/data/incidents";
import { simNow } from "@/data/live";
import { useSession } from "@/data/session";
import { dateTime } from "@/lib/format";
import { RailCard, useApi, WsLayout } from "../kit";
import { OnCallView } from "./oncall";
import { Button, Card, cx, ListRow, PageDots, PriorityMark, PriorityMark as UiPriorityMark, SegmentedControl, Select, textClass, TextField, usePaged } from "@/ui";

interface ShiftsResp { current: ShiftInfo; previous: ShiftInfo; log: ShiftEntry[]; previousLog: ShiftEntry[]; pending: Handover | null; handovers: Handover[] }
type Which = "current" | "previous";
const TAGS: { v: ShiftTag; label: string }[] = [
  { v: "general", label: "General" }, { v: "plant", label: "Plant" }, { v: "safety", label: "Safety" }, { v: "maintenance", label: "Maintenance" }, { v: "visitor", label: "Contractor / visitor" },
];
const hm = (t: number) => dateTime(t).slice(-5);
const span = (s: ShiftInfo) => `${s.label} · ${dateTime(s.from).slice(0, 6)} ${hm(s.from)}–${hm(s.to)}`;
const P = [1, 2, 3, 4] as Priority[];
const dur = (s: number | null) => (s === null ? "—" : s < 120 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);

/** a list that pages to the space it has */
function Lines<T>({ items, row, empty, rem = 2.1 }: { items: T[]; row: (x: T, i: number) => ReactNode; empty: ReactNode; rem?: number }) {
  const pg = usePaged(items, rem, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {items.length ? pg.slice.map((x, i) => <ListRow key={i} style={{ height: `${rem}rem` }}>{row(x, i)}</ListRow>) : <div className="py-1 text-xs text-ink-3">{empty}</div>}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

function Fig({ label, children, tone }: { label: string; children: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="micro truncate">{label}</div>
      <div className={cx("num truncate text-lg leading-tight", textClass(tone))}>{children}</div>
    </div>
  );
}

function PCounts({ counts, unack }: { counts: Record<Priority, number>; unack?: Record<Priority, number> }) {
  return (
    <span className="flex items-center gap-2.5">
      {P.map((p) => (
        <span key={p} className="flex items-center gap-1"><PriorityMark state={Boolean(unack?.[p]) ? "unack" : "acked"} priority={p} px={12} /><span className="num text-sm">{counts[p]}</span></span>
      ))}
    </span>
  );
}

function Report({ r, received }: { r: HandoverReport; received?: Handover }) {
  const n = r.now, d = r.during;
  const late = n.workorders.overdue.length;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-2 gap-2">
      <Card title={`Incidents · ${n.incidents.length} open`} bodyClass="flex flex-col gap-1.5">
        <Lines items={n.incidents} empty="No open incidents" rem={2.4} row={(i) => (
          <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start text-left" hint="Open the incident" onClick={() => openIncident(i.id)}>
            <span className="flex min-w-0 items-center gap-2">
              <UiPriorityMark priority={i.priority} size="sm" state={!i.acked ? "unack" : i.state === "cleared" ? "rtn-unack" : "acked"} />
              <span className="min-w-0 flex-1"><span className="block truncate">{i.title}</span><span className="block truncate text-2xs text-ink-3">{i.where} · since {dateTime(i.openedAt)}{i.state === "cleared" ? " · cleared" : ""}</span></span>
            </span>
          </Button>
        )} />
        <div className="flex-none text-2xs text-ink-3">This shift: {d.incidents.opened.length} opened, {d.incidents.closed.length} closed</div>
      </Card>
      <Card title="Alarms" bodyClass="flex flex-col gap-2">
        <div className="flex flex-none flex-wrap items-center justify-between gap-x-2 gap-y-1"><span className="micro">Active now</span><PCounts counts={n.active} unack={n.unacked} /></div>
        <div className="grid flex-none grid-cols-3 gap-2">
          <Fig label="This shift">{d.alarms.total}</Fig>
          <Fig label="Per 10 min" tone={d.alarms.perTenMin > 1 ? "var(--p3)" : undefined}>{d.alarms.perTenMin.toFixed(2)}</Fig>
          <Fig label="P1 to ack">{dur(d.alarms.p1AckMedianS)}</Fig>
        </div>
        <div className="flex-none text-2xs text-ink-3">Busiest 10 min {d.alarms.peak}{d.alarms.floods ? ` · ${d.alarms.floods} flood${d.alarms.floods > 1 ? "s" : ""}` : ""} · {n.standing} standing over 24 h</div>
        <Lines items={d.alarms.top} empty="No alarms this shift" row={(t) => (<><span className="num w-6 shrink-0 text-right">{t.n}×</span><span className="min-w-0 flex-1 truncate">{t.message}</span><span className="num shrink-0 text-2xs text-ink-3">{t.device}</span></>)} />
      </Card>
      <Card title="Plant" bodyClass="flex flex-col gap-1.5">
        <div className="flex-none text-xs"><span className="micro">Supply </span><span className={n.supply.source === "WAPDA" ? undefined : "text-p2-text"}>{n.supply.detail}</span></div>
        {d.outages.length > 0 && <div className="flex-none text-2xs text-ink-3">Outages this shift: {d.outages.map((o) => `${o.id} at ${hm(o.start)}, ${o.minutes} min${o.transferS ? `, transfer ${o.transferS} s` : ""}`).join(" · ")}</div>}
        <div className="flex flex-none flex-wrap gap-x-3 gap-y-0.5 text-xs">
          {n.water.map((w) => <span key={w.tank} className="num">{w.tank} {w.level} %{w.eta !== null ? <span className={textClass("var(--p3)")}> · low in {w.eta} min</span> : ""}</span>)}
        </div>
        <div className="micro flex-none pt-1">Clinical rooms</div>
        <Lines items={n.clinical} empty="All within band" row={(c) => (<><PriorityMark priority={2} px={11} /><span className={cx("min-w-0 flex-1 truncate", textClass("var(--p2)"))}>{c.room}</span><span className="shrink-0 text-2xs">{c.issue}</span></>)} />
        <div className="flex-none text-2xs text-ink-3">Maintenance queue: {n.maintenance.items} items, {n.maintenance.withoutOrder} without a work order</div>
      </Card>
      <Card title={`Overrides · ${n.overrides.length}`} bodyClass="flex flex-col">
        <Lines items={n.overrides} empty="None: everything is in automatic" rem={2.4} row={(o) => (
          <span className="min-w-0 flex-1"><span className="block truncate">{o.what}</span><span className="block truncate text-2xs text-ink-3">{o.kind}{o.where ? ` · ${o.where}` : ""}{o.since ? ` · since ${dateTime(o.since)}` : ""}{o.by ? ` · ${o.by}` : ""}</span></span>
        )} />
      </Card>
      <Card title="Work orders" bodyClass="flex flex-col gap-1.5">
        <div className="grid flex-none grid-cols-4 gap-2">
          <Fig label="Open">{n.workorders.open}</Fig>
          <Fig label="Started">{n.workorders.inProgress}</Fig>
          <Fig label="On hold">{n.workorders.onHold}</Fig>
          <Fig label="Overdue" tone={late ? "var(--p3)" : undefined}>{late}</Fig>
        </div>
        <div className="flex-none text-2xs text-ink-3">This shift: {d.workorders.opened.length} raised, {d.workorders.closed.length} closed</div>
        <Lines items={[...n.workorders.overdue.map((w) => ({ id: w.id, title: w.title, note: `overdue · ${w.team}`, late: true })), ...d.workorders.opened.map((w) => ({ id: w.id, title: w.title, note: `raised · ${w.team}`, late: false }))]} empty="Nothing raised or overdue" row={(w) => (
          <><span className={cx("num w-18 shrink-0 whitespace-nowrap", w.late ? "text-p3-text" : "text-ink-3")}>{w.id}</span><span className="min-w-0 flex-1 truncate">{w.title}</span><span className="shrink-0 text-2xs">{w.note}</span></>
        )} />
      </Card>
      <Card title="Received at the start of this shift" bodyClass="flex flex-col gap-1.5">
        {received ? (
          <>
            <div className="flex-none text-xs">From <b>{received.by}</b> at {dateTime(received.at)}{received.acceptedBy ? <> · accepted by <b>{received.acceptedBy}</b> {received.acceptedAt ? hm(received.acceptedAt) : ""}</> : null}</div>
            {received.note && <div className="flex-none rounded-sm border border-line bg-panel-2 p-2 text-xs leading-snug">{received.note}</div>}
            <div className="flex-none text-2xs text-ink-3">Then: {received.report.now.incidents.length} open incidents, {P.reduce((s, p) => s + received.report.now.active[p], 0)} active alarms, {received.report.now.overrides.length} overrides, {received.report.now.workorders.open + received.report.now.workorders.inProgress + received.report.now.workorders.onHold} open work orders</div>
          </>
        ) : <div className="text-xs text-ink-3">No handover was recorded for this shift.</div>}
        <div className="mt-auto flex-none text-2xs text-ink-3">{d.commands} operator actions this shift. The report is rebuilt from the gateway&apos;s records each time it is opened.</div>
      </Card>
    </div>
  );
}

/** the shift workspace: the handover (report, log, hand over and accept) and the on-call escalation (F5) */
export function ShiftWorkspace() {
  const [view, setView] = useState<"handover" | "oncall">("handover");
  const head = <SegmentedControl label="Shift view" value={view} onChange={setView} options={[{ value: "handover", label: "Handover" }, { value: "oncall", label: "On-call" }]} />;
  return view === "oncall" ? <OnCallView head={head} /> : <HandoverView head={head} />;
}

function HandoverView({ head }: { head: ReactNode }) {
  const [which, setWhich] = useState<Which>("current");
  const [v, setV] = useState(0);
  const shifts = useApi<ShiftsResp>(`/api/shifts?v=${v}`, 15_000);
  const report = useApi<HandoverReport>(`/api/shifts/report?shift=${which}&v=${v}`, 30_000);
  const reload = () => setV((x) => x + 1);
  const s = shifts.data;
  const r = report.data;
  // the handover this shift received: the latest accepted one for the shift before the one shown
  const shown = which === "current" ? s?.current : s?.previous;
  const received = useMemo(() => {
    if (!s || !shown) return undefined;
    return s.handovers.find((h) => h.shift.to <= shown.from + 60_000 && h.shift.to >= shown.from - 60_000);
  }, [s, shown]);
  const user = useSession((x) => x.user)?.name ?? "";
  return (
    <WsLayout rail={s ? <ShiftRail s={s} which={which} onChanged={reload} /> : <RailCard title="Shift log"><div className="text-xs text-ink-3">Loading…</div></RailCard>}>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {head}
        <SegmentedControl label="Which shift" value={which} onChange={setWhich} options={[{ value: "current", label: s ? `This shift · ${s.current.label}` : "This shift" }, { value: "previous", label: s ? `Previous · ${s.previous.label}` : "Previous shift" }]} />
        {shown && <span className="num text-xs text-ink-3">{span(shown)}{r ? ` · report built ${hm(r.generatedAt)}` : ""}</span>}
        {s?.pending && <span className="chip tone-accent">HANDOVER WAITING · {s.pending.shift.label.toUpperCase()}</span>}
        <span className="flex-1" />
        <Button icon={FileDown} disabled={!r} onClick={() => r && void handoverPdf(r, s?.pending?.shift.key === r.shift.key ? s.pending : received, which === "current" ? s?.log ?? [] : s?.previousLog ?? [], user)}>PDF</Button>
      </div>
      {r ? <Report r={r} received={received} /> : <div className="text-xs text-ink-3">{report.error ?? "Building the report…"}</div>}
    </WsLayout>
  );
}

// ---------------------------------------------------------------- rail: log, hand over, accept
function ShiftRail({ s, which, onChanged }: { s: ShiftsResp; which: Which; onChanged: () => void }) {
  const canAck = useCan("ack");
  const me = useSession((x) => x.user)?.username;
  const [text, setText] = useState("");
  const [tag, setTag] = useState<ShiftTag>("general");
  const [note, setNote] = useState("");
  const [mode, setMode] = useState<"log" | "handover">("log");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const log = useMemo(() => [...(which === "current" ? s.log : s.previousLog)].reverse(), [s, which]);
  const pg = usePaged(log, 2.9, 0);
  const now = simNow();
  const post = async (path: string, body: object, after?: () => void) => {
    setBusy(true);
    setErr(null);
    try {
      await api(path, { method: "POST", body: JSON.stringify(body) });
      after?.();
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim().length >= 2) void post("/api/shifts/log", { text: text.trim(), tag }, () => setText(""));
  };
  const minsLeft = Math.max(0, Math.round((s.current.to - now) / 60_000));
  const pending = s.pending;
  return (
    <RailCard title={`Shift log · ${(which === "current" ? s.current : s.previous).label}`} right={<span className="micro">{log.length} entries</span>}>
      {pending ? (
        <div className="flex flex-none flex-col gap-1.5 rounded-sm border border-accent p-2">
          <div className="text-xs"><b>{pending.shift.label} shift</b> handed over by <b>{pending.by}</b> at {hm(pending.at)}</div>
          {pending.note && <div className="text-xs leading-snug text-ink-2">{pending.note}</div>}
          <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); void post("/api/shifts/accept", { note: note.trim() || undefined }, () => setNote("")); }}>
            <TextField label="Note on accepting" hideLabel size="md" className="flex-1" value={note} maxLength={1000} disabled={!canAck || busy} placeholder={pending.by === me ? "Accept as the incoming operator" : "Optional note"} onChange={setNote} />
            <Button type="submit" variant="primary" icon={CheckCheck} disabled={!canAck || busy} reason={!canAck ? "Your role cannot acknowledge" : undefined}>Accept</Button>
          </form>
        </div>
      ) : mode === "handover" ? (
        <form className="flex flex-none flex-col gap-1.5 rounded-sm border border-line p-2" onSubmit={(e) => { e.preventDefault(); void post("/api/shifts/handover", { note: note.trim() || undefined, shift: which }, () => { setNote(""); setMode("log"); }); }}>
          <TextField label="Handover note for the next shift" size="md" value={note} maxLength={1000} disabled={busy} placeholder="What they must watch, what is pending, who was called" onChange={setNote} autoFocus />
          <div className="text-2xs text-ink-3">The report as it stands now is attached and kept in the audit journal once accepted.</div>
          <div className="flex gap-1.5">
            <Button type="submit" variant="primary" icon={Handshake} disabled={!canAck || busy} reason={!canAck ? "Your role cannot acknowledge" : undefined}>Hand over</Button>
            <Button type="button" onClick={() => setMode("log")}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1">
          <Button icon={Handshake} disabled={!canAck} onClick={() => setMode("handover")} reason="Your role cannot acknowledge">Hand over {which === "current" ? "this" : "the previous"} shift</Button>
          {which === "current" && <span className="text-2xs text-ink-3">{minsLeft < 60 ? `${minsLeft} min left` : `ends ${hm(s.current.to)}`}</span>}
        </div>
      )}
      {err && <div className="flex-none text-xs text-p1-text" role="alert">{err}</div>}
      <div ref={pg.ref} className="min-h-0 flex-1">
        {log.length ? pg.slice.map((e) => (
          <div key={e.id} className="flex h-12 flex-col justify-center border-b border-line text-xs">
            <span className="line-clamp-2 leading-snug">{e.tag !== "general" && <span className="micro mr-1">{e.tag}</span>}{e.text}</span>
            <span className="num truncate text-2xs text-ink-3">{hm(e.t)} · {e.user}</span>
          </div>
        )) : <div className="text-xs text-ink-3">Nothing written yet. Note what the next shift should know: calls made, contractors on site, equipment out of service.</div>}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
      {which === "current" && (
        <form className="flex flex-none flex-col gap-1.5 border-t border-line pt-2" onSubmit={add}>
          <TextField label="Shift log entry" hideLabel size="md" value={text} maxLength={500} disabled={!canAck || busy} placeholder={canAck ? "Write an entry for the next shift…" : "Your role cannot write here"} onChange={setText} />
          <div className="flex gap-1.5">
            <Select<ShiftTag> label="Kind of entry" hideLabel size="md" className="min-w-0 flex-1" value={tag} disabled={!canAck} onChange={(t) => t && setTag(t)} options={TAGS.map((t) => ({ value: t.v, label: t.label }))} />
            <Button type="submit" icon={Send} disabled={!canAck || busy || text.trim().length < 2} reason={!canAck ? "Your role cannot acknowledge" : undefined}>Add</Button>
          </div>
        </form>
      )}
    </RailCard>
  );
}

// ---------------------------------------------------------------- PDF
async function handoverPdf(r: HandoverReport, h: Handover | undefined, log: ShiftEntry[], user: string) {
  const { jsPDF } = await import("jspdf");
  const { autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  let y = 38;
  doc.setFont("helvetica", "bold"); doc.setFontSize(13);
  doc.text("SIUT Trust Hospital, Gujjar Khan — Building Management System", 36, y);
  doc.setFont("helvetica", "normal"); doc.setFontSize(11);
  doc.text(`Shift handover · ${span(r.shift)}`, 36, (y += 18));
  doc.setFontSize(8.5); doc.setTextColor(110);
  doc.text(`Report built ${dateTime(r.generatedAt)} PKT · printed by ${user}${h ? ` · handed over by ${h.by} ${dateTime(h.at)}${h.acceptedBy ? `, accepted by ${h.acceptedBy}` : ""}` : ""}`, 36, (y += 14));
  doc.setTextColor(0);
  if (h?.note) { doc.setFontSize(9.5); doc.text(doc.splitTextToSize(`Note: ${h.note}`, W - 72), 36, (y += 16)); y += 10; }
  const table = (title: string, head: string[], body: (string | number)[][]) => {
    autoTable(doc, {
      head: [[{ content: title, colSpan: head.length, styles: { halign: "left", fillColor: [20, 23, 27], textColor: 255 } }], head],
      body: body.length ? body.map((row) => row.map(String)) : [[{ content: "None", colSpan: head.length }]],
      startY: y + 10, margin: { left: 36, right: 36 },
      styles: { fontSize: 8, cellPadding: 2.6, lineColor: [220, 220, 216], lineWidth: 0.4 }, // lint-type-ignore: PDF points (print), not screen pixels
      headStyles: { fillColor: [235, 235, 232], textColor: 20, fontStyle: "bold" },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  };
  const n = r.now, d = r.during;
  table("Now", ["", ""], [
    ["Supply", n.supply.detail],
    ["Active alarms (P1/P2/P3/P4)", P.map((p) => n.active[p]).join(" / ") + `  · unacknowledged ${P.map((p) => n.unacked[p]).join(" / ")}`],
    ["Standing alarms (> 24 h)", n.standing],
    ["Water", n.water.map((w) => `${w.tank} ${w.level} %${w.eta !== null ? ` (low in ${w.eta} min)` : ""}`).join(", ")],
    ["Clinical rooms", n.clinical.length ? n.clinical.map((c) => `${c.room}: ${c.issue}`).join("; ") : "All within band"],
    ["Work orders", `${n.workorders.open} open, ${n.workorders.inProgress} in progress, ${n.workorders.onHold} on hold, ${n.workorders.overdue.length} overdue`],
    ["Maintenance queue", `${n.maintenance.items} items, ${n.maintenance.withoutOrder} without a work order`],
  ]);
  table("Open incidents", ["Incident", "Where", "Since", "State"], n.incidents.map((i) => [`P${i.priority} ${i.title}`, i.where, dateTime(i.openedAt), `${i.state}${i.acked ? "" : ", unacknowledged"}`]));
  table("Overrides", ["Kind", "What", "Where", "Since / by"], n.overrides.map((o) => [o.kind, o.what, o.where ?? "", `${o.since ? dateTime(o.since) : ""}${o.by ? ` ${o.by}` : ""}`]));
  table("During the shift", ["", ""], [
    ["Alarms", `${d.alarms.total} (P1/P2/P3/P4 ${P.map((p) => d.alarms.byPriority[p]).join(" / ")}) · ${d.alarms.perTenMin.toFixed(2)} per 10 min, busiest ${d.alarms.peak}, ${d.alarms.floods} floods · P1 to acknowledge ${dur(d.alarms.p1AckMedianS)}`],
    ["Most frequent", d.alarms.top.map((t) => `${t.message} · ${t.device} (${t.n}×)`).join("; ") || "—"],
    ["Incidents", `${d.incidents.opened.length} opened, ${d.incidents.closed.length} closed`],
    ["Outages", d.outages.map((o) => `${o.id} ${dateTime(o.start)}, ${o.minutes} min${o.transferS ? `, transfer ${o.transferS} s` : ""}`).join("; ") || "None"],
    ["Work orders", `${d.workorders.opened.length} raised: ${d.workorders.opened.map((w) => `${w.id} ${w.title}`).join("; ") || "—"} · ${d.workorders.closed.length} closed`],
    ["Operator actions", d.commands],
  ]);
  table("Shift log", ["Time", "By", "Kind", "Entry"], log.map((e) => [dateTime(e.t), e.user, e.tag, e.text]));
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(130);
    doc.text(`SIUT GRK BMS · shift handover ${r.shift.key} · page ${i} of ${pages}`, W - 36, doc.internal.pageSize.getHeight() - 18, { align: "right" });
  }
  doc.save(`handover-${r.shift.key}.pdf`);
}
