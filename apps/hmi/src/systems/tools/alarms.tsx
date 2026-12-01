"use client";
// Alarm summary (ISA-18.2 states), alarm history and the event / audit journal.
import { BellOff, Check, ClipboardList, Crosshair, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Alarm, AuditStatus, BmsEvent, Priority, SystemId } from "@bms/shared";
import { PRIORITY_LABEL, SYSTEM_BY_ID } from "@bms/shared";
import { isUnack, useAlarmList } from "@/data/alarms";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { useCan } from "@/data/commands";
import { useIncidentUi } from "@/data/incidents";
import { api } from "@/data/gateway";
import { ackAlarms, shelveAlarm, simNow, useLive } from "@/data/live";
import { ago, clock, dateTime } from "@/lib/format";
import { useView } from "@/state/view";
import { AlarmGuidance } from "../guidance";
import { RailCard, useApi, useTick, WsLayout } from "../kit";
import { IncidentsTab } from "./incidents";
import { KpiTab } from "./kpis";
import { MaintenanceTab, OverridesTab, useMaintenance, useOverrides } from "./registers";
import { Button, Checkbox, type Column, cx, DataTable, EmptyState, FilterChips, Kv, PriorityMark, PriorityMark as UiPriorityMark, SegmentedControl, Tile, Tooltip } from "@/ui";

type Tab = "incidents" | "active" | "history" | "events" | "maintenance" | "overrides" | "kpis";
type SysF = "all" | SystemId;
type PF = "all" | "1" | "2" | "3" | "4";
const SYS_OPTS: SysF[] = ["all", "fire", "hvac", "lighting", "energy", "pa", "water"];
const STATE_LBL: Record<string, string> = { UNACK_ACTIVE: "Unack · active", ACK_ACTIVE: "Ack · active", UNACK_RTN: "Unack · cleared", SHELVED: "Shelved" };
const where = (a: Alarm) => (a.room ? ROOMS.get(a.room)?.room.name ?? a.room : FLOOR_LABEL[a.floor]);
const sysLbl = (s?: string) => (s ? SYSTEM_BY_ID[s as SystemId]?.short ?? s : "");
const fmtVal = (v: Alarm["value"]) => (typeof v === "number" ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)) : typeof v === "boolean" ? (v ? "ON" : "OFF") : String(v ?? ""));
const dur = (ms: number) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`; };

function locate(a: Alarm) {
  const d = useLive.getState().registry?.deviceById.get(a.device);
  if (d) useView.getState().selectDevice(d.id, d.floor, d.room);
}

function AlarmRail({ list, focus }: { list: Alarm[]; focus?: Alarm }) {
  const canAck = useCan("ack"), canSup = useCan("supervise");
  const reg = useLive((s) => s.registry);
  const byP = ([1, 2, 3, 4] as Priority[]).map((p) => ({ p, n: list.filter((a) => a.priority === p).length, u: list.filter((a) => a.priority === p && isUnack(a)).length }));
  const d = focus ? reg?.deviceById.get(focus.device) : undefined;
  return (
    <RailCard title="Alarm summary">
      <div className="grid grid-cols-4 gap-1">
        {byP.map((x) => (
          <Tile key={x.p} className="px-0.5 text-center">
            <div className="flex justify-center"><UiPriorityMark priority={x.p} state={x.u > 0 ? "unack" : "acked"} /></div>
            <div className="big num mt-1 text-lg">{x.n}</div>
            <div className="micro text-2xs tracking-normal">{x.u} unack</div>
          </Tile>
        ))}
      </div>
      {focus ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 border-t border-line pt-2">
          <div className="flex items-center gap-2"><PriorityMark state={focus.state === "UNACK_ACTIVE" ? "unack" : focus.state === "UNACK_RTN" ? "rtn-unack" : "acked"} priority={focus.priority} px={16} /><span className="micro">{PRIORITY_LABEL[focus.priority]} · {focus.code ?? ""}</span></div>
          <div className="text-sm font-medium leading-snug">{focus.message}</div>
          <Kv label="Device">{d?.tag ?? focus.device}</Kv>
          <Kv label="Location">{where(focus)}</Kv>
          <Kv label="Value">{fmtVal(focus.value)}</Kv>
          <Kv label="Activated">{dateTime(focus.activeAt)}</Kv>
          <Kv label="State">{STATE_LBL[focus.state]}</Kv>
          {focus.ackBy && <Kv label="Acknowledged">{focus.ackBy}{focus.ackAt ? ` · ${dateTime(focus.ackAt)}` : ""}</Kv>}
          {focus.wo && <Kv label="Work order">{focus.wo}</Kv>}
          <div className="mt-1 border-t border-line pt-2"><AlarmGuidance alarm={focus} compact /></div>
          <div className="mt-auto flex flex-wrap gap-1.5">
            <Button icon={Crosshair} onClick={() => locate(focus)}>Locate</Button>
            {isUnack(focus) && <Button icon={Check} disabled={!canAck} onClick={() => ackAlarms([focus.id])} reason="Your role cannot acknowledge">Ack alarm</Button>}
            <Button icon={BellOff} disabled={!canSup} hint="Supervisor" onClick={() => shelveAlarm(focus.id, 60)} reason="Supervisor only">Shelve 1 h</Button>
            {!focus.wo && <Button icon={ClipboardList} disabled={!canAck} hint="Send the repair to the maintenance desk; the alarm still needs acknowledging" onClick={() => void api(`/api/alarms/${encodeURIComponent(focus.id)}/work-order`, { method: "POST" })} reason="Your role cannot acknowledge">Work order</Button>}
          </div>
        </div>
      ) : <EmptyState variant="text">Select an alarm for details</EmptyState>}
    </RailCard>
  );
}

function ActiveTab({ tabs }: { tabs: ReactNode }) {
  const all = useAlarmList();
  const canAck = useCan("ack"), canSup = useCan("supervise");
  const incidents = useLive((s) => s.incidents);
  const expected = useMemo(() => new Set(Object.values(incidents).flatMap((i) => i.expected)), [incidents]);
  const [sys, setSys] = useState<SysF>("all");
  const [pf, setPf] = useState<PF>("all");
  // state filter: everything, unacknowledged only, or returned to normal (still to acknowledge after an incident)
  const [stf, setStf] = useState<"all" | "unack" | "rtn">("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [shelveMin, setShelveMin] = useState("60");
  const rows = all.filter((a) => (sys === "all" || a.system === sys) && (pf === "all" || String(a.priority) === pf) && (stf === "all" || (stf === "unack" ? isUnack(a) : a.state === "UNACK_RTN")));
  const now = simNow();
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selected = rows.filter((a) => sel.has(a.id));
  const cols: Column<Alarm>[] = [
    { key: "sel", label: "", width: "2rem", render: (a) => <span className="grid place-items-center" onClick={(e) => e.stopPropagation()}><Checkbox label={<span className="sr-only">Select {a.message}</span>} checked={sel.has(a.id)} onChange={() => toggle(a.id)} /></span> },
    { key: "p", label: "", width: "1.8rem", render: (a) => <UiPriorityMark priority={a.priority} size="sm" state={a.state === "UNACK_ACTIVE" ? "unack" : a.state === "UNACK_RTN" ? "rtn-unack" : "acked"} /> },
    { key: "t", label: "Activated", width: "7rem", className: "num", render: (a) => dateTime(a.activeAt) },
    { key: "age", label: "Age", width: "max(4rem, 60px)", className: "num text-ink-3", render: (a) => ago(a.activeAt, now) },
    { key: "sys", label: "System", width: "max(5.4rem, 66px)", render: (a) => <span className="micro">{sysLbl(a.system)}</span> },
    { key: "msg", label: "Message", width: "minmax(0,1.5fr)", render: (a) => (
      <span className="flex min-w-0 items-center gap-2">
        <span className={cx("truncate", isUnack(a) && "font-semibold")}>{a.message}</span>
        {expected.has(a.id) && (
            <Tooltip content="A designed consequence of an open incident, not a new problem">
              <span className="chip shrink-0">Expected</span>
            </Tooltip>
          )}
      </span>
    ) },
    { key: "loc", label: "Location", width: "minmax(0,1fr)", render: (a) => <span className="text-ink-2">{where(a)}</span> },
    { key: "val", label: "Value", width: "4.4rem", className: "num text-right", render: (a) => fmtVal(a.value) },
    { key: "st", label: "State", width: "max(8.8rem, 124px)", render: (a) => <span className={cx("micro", isUnack(a) ? "text-ink" : undefined)}>{STATE_LBL[a.state]}</span> },
  ];
  return (
    <WsLayout rail={<AlarmRail list={all} focus={all.find((a) => a.id === focus)} />}>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        <FilterChips<SysF> value={sys} onChange={setSys} options={SYS_OPTS.map((s) => ({ value: s, label: s === "all" ? "All systems" : sysLbl(s), count: all.filter((a) => s === "all" || a.system === s).length }))} />
        <span className="h-5 w-px bg-line" />
        <FilterChips<PF> value={pf} onChange={setPf} options={[{ value: "all", label: "All priorities" }, ...(["1", "2", "3", "4"] as PF[]).map((p) => ({ value: p, label: `P${p}`, count: all.filter((a) => String(a.priority) === p).length }))]} />
        <button type="button" className="fchip" aria-pressed={stf === "unack"} onClick={() => setStf(stf === "unack" ? "all" : "unack")}>Unacknowledged only</button>
        <Tooltip content="Alarms that cleared but still need acknowledging">
          <button type="button" className="fchip" aria-pressed={stf === "rtn"} onClick={() => setStf(stf === "rtn" ? "all" : "rtn")}>
          Returned to normal <span className="num text-ink-3">{all.filter((a) => a.state === "UNACK_RTN").length}</span>
        </button>
          </Tooltip>
      </div>
      <DataTable label="Active alarms" rows={rows} columns={cols} rowKey={(a) => a.id} selected={focus} onSelect={(a) => setFocus(a.id)} empty="No active alarms match — the plant is healthy" footer={
        <div className="flex items-center gap-1.5">
          <Button icon={Check} disabled={!canAck || !rows.some(isUnack)} onClick={() => ackAlarms(rows.filter(isUnack).map((a) => a.id))} reason={!canAck ? "Your role cannot acknowledge" : undefined}>Ack all shown ({rows.filter(isUnack).length})</Button>
          <Button disabled={!canAck || !selected.some(isUnack)} onClick={() => { ackAlarms(selected.filter(isUnack).map((a) => a.id)); setSel(new Set()); }} reason={!canAck ? "Your role cannot acknowledge" : undefined}>Ack selected ({selected.length})</Button>
          <SegmentedControl label="Shelve for" value={shelveMin} onChange={setShelveMin} options={[{ value: "15", label: "15m" }, { value: "60", label: "1h" }, { value: "240", label: "4h" }]} disabled={!canSup} />
          <Button icon={BellOff} disabled={!canSup || !selected.length} hint="Supervisor" onClick={() => { selected.forEach((a) => shelveAlarm(a.id, Number(shelveMin))); setSel(new Set()); }} reason={!canSup ? "Supervisor only" : undefined}>Shelve</Button>
        </div>
      } />
    </WsLayout>
  );
}

type Rng = "24h" | "7d" | "30d";
const rngMs: Record<Rng, number> = { "24h": 86400_000, "7d": 7 * 86400_000, "30d": 30 * 86400_000 };

function HistoryTab({ tabs }: { tabs: ReactNode }) {
  const [rng, setRng] = useState<Rng>("7d");
  const [sys, setSys] = useState<SysF>("all");
  const [focus, setFocus] = useState<string | null>(null);
  const tick = useTick(60_000);
  const path = useMemo(() => { const to = simNow(); return `/api/alarms/history?from=${to - rngMs[rng]}&to=${to}&limit=5000`; }, [rng, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, loading } = useApi<Alarm[]>(path);
  const list = useMemo(() => (data ?? []).map((a, i) => ({ ...a, key: `${a.id}|${a.activeAt}|${i}` })), [data]);
  const rows = list.filter((a) => sys === "all" || a.system === sys);
  const cols: Column<(typeof rows)[number]>[] = [
    { key: "p", label: "", width: "1.8rem", render: (a) => <PriorityMark priority={a.priority} px={13} /> },
    { key: "t", label: "Activated", width: "7rem", className: "num", render: (a) => dateTime(a.activeAt) },
    { key: "rtn", label: "Cleared", width: "7rem", className: "num text-ink-2", render: (a) => (a.rtnAt ? dateTime(a.rtnAt) : "—") },
    { key: "dur", label: "Duration", width: "5.5rem", className: "num text-ink-3", render: (a) => (a.rtnAt ? dur(a.rtnAt - a.activeAt) : "active") },
    { key: "sys", label: "System", width: "max(5.4rem, 66px)", render: (a) => <span className="micro">{sysLbl(a.system)}</span> },
    { key: "msg", label: "Message", width: "minmax(0,1.5fr)", render: (a) => a.message },
    { key: "loc", label: "Location", width: "minmax(0,1fr)", render: (a) => <span className="text-ink-2">{where(a)}</span> },
    { key: "ack", label: "Ack by", width: "6rem", render: (a) => <span className="text-ink-3">{a.ackBy ?? "—"}</span> },
  ];
  const f = rows.find((a) => a.key === focus);
  return (
    <WsLayout rail={
      <RailCard title="History">
        <Kv label="Alarms in range">{rows.length}</Kv>
        {([1, 2, 3, 4] as Priority[]).map((p) => <Kv key={p} label={`P${p} · ${PRIORITY_LABEL[p]}`}>{rows.filter((a) => a.priority === p).length}</Kv>)}
        <Kv label="Average per day">{(rows.length / (rngMs[rng] / 86400_000)).toFixed(1)}</Kv>
        <div className="text-2xs text-ink-3">ISA-18.2 target: fewer than 150 alarms per operator per day.</div>
        {f && <div className="border-t border-line pt-2 text-xs"><div className="font-medium">{f.message}</div><div className="text-ink-3">{f.code} · {where(f)} · value {fmtVal(f.value)}</div></div>}
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        <SegmentedControl label="History period" value={rng} onChange={setRng} options={[{ value: "24h", label: "24 h" }, { value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }]} />
        <FilterChips<SysF> value={sys} onChange={setSys} options={SYS_OPTS.map((s) => ({ value: s, label: s === "all" ? "All systems" : sysLbl(s), count: list.filter((a) => s === "all" || a.system === s).length }))} />
      </div>
      <DataTable label="Alarm history" rows={rows} columns={cols} rowKey={(a) => a.key} selected={focus} onSelect={(a) => setFocus(a.key)} empty={loading && !data ? "Loading…" : "No alarms in this range"} />
    </WsLayout>
  );
}

type KindF = "all" | BmsEvent["kind"];

/** The journal's integrity: records written, the last full check, and a re-check for supervisors. */
function AuditJournal() {
  const { data, reload } = useApi<AuditStatus>("/api/audit", 30_000);
  const canCheck = useCan("supervise");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const check = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api<AuditStatus>("/api/audit/verify", { method: "POST" });
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const c = data?.check;
  const bad = Boolean(data?.error) || c?.ok === false;
  const state = !data ? "Reading journal…" : data.error ? "Journal not writing" : c && !c.ok ? "Journal chain broken" : c ? "Journal intact" : "Journal not checked yet";
  const Icon = bad ? ShieldAlert : ShieldCheck;
  return (
    <div className="flex flex-col gap-1.5">
      <div className={cx("flex items-center gap-2 text-sm font-semibold", bad && "text-fault-text")}>
        <Icon aria-hidden className={cx("ic ic-md", !bad && "text-ink-2")} /> {state}
      </div>
      <div>
        <Kv label="Records">{data ? data.records.toLocaleString("en-GB") : "—"}</Kv>
        <Kv label="Last full check">{c ? `${clock(c.checkedAt, false)} · ${c.records.toLocaleString("en-GB")} read` : "—"}</Kv>
      </div>
      {data?.error && <div className="text-xs text-fault-text">{data.error}</div>}
      {c && !c.ok && c.breaks[0] && (
        <div className="text-xs text-fault-text">
          {c.breaks[0].reason} ({c.breaks[0].file}, line {c.breaks[0].line}){c.breaks.length > 1 ? `, and ${c.breaks.length - 1} more` : ""}
        </div>
      )}
      <Button className="self-start" disabled={!canCheck || busy} onClick={check} hint={canCheck ? "Read every journal file and check each record's signature and link" : "Needs a supervisor"}>{busy ? "Checking…" : "Check journal now"}</Button>
      {err && <div className="text-xs text-p1-text">{err}</div>}
    </div>
  );
}
function EventsTab({ tabs }: { tabs: ReactNode }) {
  const [rng, setRng] = useState<Rng>("24h");
  const [kind, setKind] = useState<KindF>("all");
  const tick = useTick(20_000);
  const path = useMemo(() => { const to = simNow(); return `/api/events?from=${to - rngMs[rng]}&to=${to + 60_000}&limit=5000`; }, [rng, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, loading } = useApi<BmsEvent[]>(path);
  const list = data ?? [];
  const rows = list.filter((e) => kind === "all" || e.kind === kind);
  const kinds: KindF[] = ["all", "alarm", "rtn", "ack", "command", "note", "shift", "escalation", "automation", "login", "scenario", "shelve", "system"];
  const cols: Column<BmsEvent>[] = [
    { key: "t", label: "Time", width: "7rem", className: "num", render: (e) => dateTime(e.t) },
    { key: "k", label: "Kind", width: "6rem", render: (e) => <span className={cx("micro", (e.kind === "command" || e.kind === "login") && "text-ink")}>{e.kind}</span> },
    { key: "s", label: "System", width: "max(5.4rem, 66px)", render: (e) => <span className="micro">{sysLbl(e.system)}</span> },
    { key: "u", label: "User", width: "7rem", render: (e) => <span className="text-ink-2">{e.user ?? ""}</span> },
    { key: "x", label: "Event", width: "minmax(0,1fr)", render: (e) => e.text },
  ];
  return (
    <WsLayout rail={
      <RailCard title="Audit trail">
        <AuditJournal />
        <div className="grid grid-cols-2 gap-x-3">
          {kinds.slice(1).map((k) => <Kv key={k} label={k}>{list.filter((e) => e.kind === k).length}</Kv>)}
        </div>
        <div className="text-xs text-ink-3">Every sign-in, command, acknowledgement, note and automation step is written with user and time to a signed, append-only journal that survives restarts.</div>
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        <SegmentedControl label="Events period" value={rng} onChange={setRng} options={[{ value: "24h", label: "24 h" }, { value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }]} />
        <FilterChips<KindF> value={kind} onChange={setKind} options={kinds.map((k) => ({ value: k, label: k === "all" ? "All events" : k, count: k === "all" ? list.length : list.filter((e) => e.kind === k).length }))} />
      </div>
      <DataTable label="Audit trail" rows={rows} columns={cols} rowKey={(e) => String(e.id)} empty={loading && !data ? "Loading…" : "No events in this range"} dense />
    </WsLayout>
  );
}

export function AlarmsWorkspace() {
  const want = useIncidentUi((s) => s.tab);
  const open = useLive((s) => Object.keys(s.incidents).length);
  // opens on Incidents while any are open; the banner's Open and the I key ask for it explicitly
  const [tab, setTab] = useState<Tab>(() => want ?? (Object.keys(useLive.getState().incidents).length ? "incidents" : "active"));
  useEffect(() => {
    if (!want) return;
    setTab(want);
    useIncidentUi.setState({ tab: null });
  }, [want]);
  const maint = useMaintenance().length;
  const overrides = useOverrides().length;
  const tabs = (
    <SegmentedControl label="Alarm views" value={tab} onChange={setTab} options={[
      { value: "incidents", label: `Incidents${open ? ` (${open})` : ""}` }, { value: "active", label: "Active" }, { value: "history", label: "History" }, { value: "events", label: "Events & audit" },
      { value: "maintenance", label: `Maintenance${maint ? ` (${maint})` : ""}` }, { value: "overrides", label: `Overrides${overrides ? ` (${overrides})` : ""}` }, { value: "kpis", label: "KPIs" },
    ]} />
  );
  switch (tab) {
    case "incidents": return <IncidentsTab tabs={tabs} />;
    case "active": return <ActiveTab tabs={tabs} />;
    case "history": return <HistoryTab tabs={tabs} />;
    case "maintenance": return <MaintenanceTab tabs={tabs} />;
    case "overrides": return <OverridesTab tabs={tabs} />;
    case "kpis": return <KpiTab tabs={tabs} />;
    default: return <EventsTab tabs={tabs} />;
  }
}
