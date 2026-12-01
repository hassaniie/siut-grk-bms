"use client";
// Work-order register (F7): what the maintenance desk works from. Orders come from alarms, the maintenance queue,
// HVAC insights or a request typed here; each goes to a team with a due time from its priority and moves
// open → in progress ⇄ on hold → done, with who and when. Overdue is the only state that takes a colour (ISA-101:
// a late order needs attention; the rest is routine). A site CMMS gets a copy when one is connected, and the CSV
// export feeds one that is not.
import { CheckCircle2, ClipboardList, Crosshair, Download, Pause, Play, Plus, RotateCcw, Send, X } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { DeviceDef, Priority, SystemId, WoStatus, WorkOrder } from "@bms/shared";
import { PRIORITY_LABEL, SYSTEM_BY_ID, WO_TEAMS, woTeamFor } from "@bms/shared";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { useCan } from "@/data/commands";
import { api, gatewayUrl } from "@/data/gateway";
import { simNow, useLive } from "@/data/live";
import { ago, dateTime } from "@/lib/format";
import { useView } from "@/state/view";
import { RailCard, textTone, useApi, WsLayout } from "../kit";
import { Button, Checkbox, type Column, cx, DataTable, FilterChips, IconButton, Kv, LinkButton, PageDots, PriorityMark, SegmentedControl, Select, TextField, usePaged } from "@/ui";

interface WoList { open: WorkOrder[]; closed: WorkOrder[]; teams: string[]; cmms: boolean }
const STATUS_LABEL: Record<WoStatus, string> = { open: "Open", "in-progress": "In progress", "on-hold": "On hold", done: "Done", cancelled: "Cancelled" };
const SOURCE_LABEL: Record<WorkOrder["source"], string> = { alarm: "Alarm", maintenance: "Maintenance queue", insight: "HVAC insight", manual: "Request" };
const P3 = "var(--p3)";
const isClosed = (w: WorkOrder) => w.status === "done" || w.status === "cancelled";
const overdue = (w: WorkOrder, now: number) => !isClosed(w) && now > w.due;

const tagOf = (id?: string) => (id ? useLive.getState().registry?.deviceById.get(id)?.tag ?? id : "");
const whereOf = (w: Pick<WorkOrder, "room" | "floor">) => (w.room ? ROOMS.get(w.room)?.room.name ?? w.room : w.floor ? FLOOR_LABEL[w.floor] ?? w.floor : "");
function locateDevice(id?: string) {
  const d = id ? useLive.getState().registry?.deviceById.get(id) : undefined;
  if (d) useView.getState().selectDevice(d.id, d.floor, d.room);
}
/** "in 3h 10m" or "2h overdue" */
function dueText(w: WorkOrder, now: number) {
  if (isClosed(w)) return w.doneAt ? dateTime(w.doneAt) : "—";
  return now > w.due ? `${ago(w.due, now)} late` : `in ${ago(now, w.due)}`;
}

export function StatusChip({ w, now }: { w: WorkOrder; now: number }) {
  const late = overdue(w, now);
  return (
    <span className={cx("chip", late ? "tone-p3" : isClosed(w) && "text-ink-3")}>
      {(late ? "Overdue" : STATUS_LABEL[w.status]).toUpperCase()}
    </span>
  );
}

/** the register's data; `reload` after a change */
export function useWorkOrders() {
  return useApi<WoList>("/api/workorders", 10_000);
}

async function changeWo(id: string, body: { status?: WoStatus; assignee?: string; note?: string }) {
  return api<WorkOrder>(`/api/workorders/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(body) });
}
/** raise a work order by hand or from an HVAC insight (one open order per insight: asking again returns it) */
export async function raiseWo(body: { title: string; priority: Priority; system?: SystemId; device?: string; room?: string; team?: string; source?: "manual" | "insight"; ref?: string; note?: string }) {
  return api<{ wo: WorkOrder; existing: boolean }>("/api/workorders", { method: "POST", body: JSON.stringify(body) });
}
async function exportCsv() {
  const res = await fetch(`${gatewayUrl()}/api/workorders?format=csv`, { credentials: "include" });
  if (!res.ok) throw new Error(`Export failed (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: `work-orders-${new Date().toISOString().slice(0, 10)}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

type SF = "active" | "open" | "in-progress" | "on-hold" | "closed";

export function WorkOrdersView({ tabs, toggle, initial }: { tabs: ReactNode; toggle: ReactNode; initial?: string | null }) {
  const { data, loading, reload } = useWorkOrders();
  const [sf, setSf] = useState<SF>("active");
  const [team, setTeam] = useState<string>("all");
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const canAck = useCan("ack");
  const now = simNow();
  const all = useMemo(() => [...(data?.open ?? []), ...(data?.closed ?? [])], [data]);
  const inStatus = (w: WorkOrder) => (sf === "active" ? !isClosed(w) : sf === "closed" ? isClosed(w) : w.status === sf);
  const rows = all.filter((w) => inStatus(w) && (team === "all" || w.team === team));
  const teams = [...new Set(all.filter(inStatus).map((w) => w.team))].sort();
  const count = (f: (w: WorkOrder) => boolean) => all.filter(f).length;
  const cols: Column<WorkOrder>[] = [
    { key: "p", label: "", width: "1.8rem", render: (w) => <PriorityMark priority={w.priority} px={13} /> },
    { key: "id", label: "Order", width: "max(5.6rem, 76px)", className: "num", render: (w) => w.id.replace("DEMO-", "D-") },
    { key: "title", label: "Work", width: "minmax(0,1.4fr)", render: (w) => <span className={cx("truncate", w.status === "open" && "font-semibold")}>{w.title}</span> },
    { key: "loc", label: "Where", width: "minmax(0,1fr)", render: (w) => <span className="truncate text-ink-2">{[tagOf(w.device), whereOf(w)].filter(Boolean).join(" · ")}</span> },
    { key: "team", label: "Team", width: "max(6.5rem, 84px)", render: (w) => <span className="truncate">{w.team}</span> },
    { key: "who", label: "Assigned", width: "max(6.5rem, 84px)", render: (w) => <span className="truncate text-ink-2">{w.assignee ?? "—"}</span> },
    { key: "st", label: "Status", width: "max(6.6rem, 88px)", render: (w) => <StatusChip w={w} now={now} /> },
    { key: "due", label: sf === "closed" ? "Closed" : "Due", width: "max(6.4rem, 84px)", className: "num", render: (w) => <span className={overdue(w, now) ? textTone(P3) : isClosed(w) ? "text-ink-3" : undefined}>{dueText(w, now)}</span> },
  ];
  const focus = all.find((w) => w.id === sel) ?? null;
  return (
    <WsLayout rail={
      creating ? <NewWoForm teams={data?.teams ?? [...WO_TEAMS]} onDone={(w) => { setCreating(false); if (w) { setSel(w.id); setSf("active"); reload(); } }} />
        : <WoRail focus={focus} list={all} cmms={Boolean(data?.cmms)} onChanged={reload} onNew={() => setCreating(true)} onClose={() => setSel(null)} />
    }>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        {toggle}
        <FilterChips<SF> value={sf} onChange={setSf} options={[
          { value: "active", label: "Active", count: count((w) => !isClosed(w)) }, { value: "open", label: "Open", count: count((w) => w.status === "open") },
          { value: "in-progress", label: "In progress", count: count((w) => w.status === "in-progress") }, { value: "on-hold", label: "On hold", count: count((w) => w.status === "on-hold") },
          { value: "closed", label: "Closed" },
        ]} />
        {teams.length > 1 && (
          <>
            <span className="h-5 w-px bg-line" />
            <FilterChips<string> value={teams.includes(team) ? team : "all"} onChange={setTeam} options={[{ value: "all", label: "All teams" }, ...teams.map((t) => ({ value: t, label: t, count: all.filter((w) => inStatus(w) && w.team === t).length }))]} />
          </>
        )}
      </div>
      <DataTable label="Work orders" rows={rows} columns={cols} rowKey={(w) => w.id} selected={sel} onSelect={(w) => { setSel(w.id); setCreating(false); }} empty={loading && !data ? "Loading…" : sf === "closed" ? "No closed work orders" : "No work orders waiting"} footer={
        <div className={cx("flex min-w-0 items-center gap-1.5", note && !note.ok ? "text-p1-text" : undefined)}>
          <Button icon={Plus} disabled={!canAck} onClick={() => { setCreating(true); setSel(null); }} reason="Your role cannot acknowledge">New work order</Button>
          <Button icon={Download} onClick={() => exportCsv().then(() => setNote({ ok: true, text: "CSV saved: open and recent closed orders" }), (e: Error) => setNote({ ok: false, text: e.message }))} hint="For a CMMS import or a spreadsheet">Export CSV</Button>
          <span className="truncate text-xs text-ink-3" role="status">
            {note?.text ?? (data?.cmms ? "Connected to the site CMMS: every change is sent there too" : "No CMMS connected: export CSV to import elsewhere")}
          </span>
        </div>
      } />
    </WsLayout>
  );
}

// ---------------------------------------------------------------- inspector
function WoRail({ focus, list, cmms, onChanged, onNew, onClose }: { focus: WorkOrder | null; list: WorkOrder[]; cmms: boolean; onChanged: () => void; onNew: () => void; onClose: () => void }) {
  const canAck = useCan("ack"), canSup = useCan("supervise");
  const now = simNow();
  if (!focus) {
    const active = list.filter((w) => !isClosed(w));
    const week = list.filter((w) => w.status === "done" && w.doneAt && now - w.doneAt < 7 * 86400_000);
    const hours = week.map((w) => (w.doneAt! - w.createdAt) / 3600_000).sort((a, b) => a - b);
    const median = hours.length ? hours[hours.length >> 1] : null;
    return (
      <RailCard title="Work orders">
        <div className="grid grid-cols-2 gap-x-3">
          <Kv label="Open">{active.filter((w) => w.status === "open").length}</Kv>
          <Kv label="In progress">{active.filter((w) => w.status === "in-progress").length}</Kv>
          <Kv label="On hold">{active.filter((w) => w.status === "on-hold").length}</Kv>
          <Kv label="Overdue"><span className={active.some((w) => overdue(w, now)) ? "text-p3-text" : undefined}>{active.filter((w) => overdue(w, now)).length}</span></Kv>
          <Kv label="Done, 7 days">{week.length}</Kv>
          <Kv label="Median to done">{median === null ? "—" : median < 48 ? `${median.toFixed(1)} h` : `${(median / 24).toFixed(1)} d`}</Kv>
        </div>
        <Button variant="primary" icon={Plus} className="self-start" disabled={!canAck} onClick={onNew} reason="Your role cannot acknowledge">New work order</Button>
        <div className="mt-auto text-2xs text-ink-3">
          Due times follow priority: P1 within 4 hours, P2 a day, P3 three days, P4 a week. Raise orders from the maintenance queue, an alarm or an HVAC insight, or here for anything else. {cmms ? "Each change also goes to the site CMMS." : "With a CMMS connected (BMS_CMMS_WEBHOOK), each change would go there too."}
        </div>
      </RailCard>
    );
  }
  return <WoDetail key={focus.id} w={focus} canAck={canAck} canSup={canSup} cmms={cmms} onChanged={onChanged} onClose={onClose} />;
}

function WoDetail({ w, canAck, canSup, cmms, onChanged, onClose }: { w: WorkOrder; canAck: boolean; canSup: boolean; cmms: boolean; onChanged: () => void; onClose: () => void }) {
  const now = simNow();
  const [text, setText] = useState("");
  const [who, setWho] = useState(w.assignee ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const log = useMemo(() => [...w.log].reverse(), [w.log]);
  const pg = usePaged(log, 2.5, 0);
  const run = async (body: { status?: WoStatus; assignee?: string; note?: string }) => {
    setBusy(true);
    setErr(null);
    try {
      await changeWo(w.id, body);
      setText("");
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const move = (status: WoStatus) => void run({ status, note: text.trim() || undefined });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) void run({ note: text.trim() });
  };
  const off = !canAck || busy || Boolean(w.synthetic);
  const act = (s: WoStatus, label: string, icon: ReactNode, sup = false) => (
    <Button key={s} variant={s === "done" ? "primary" : "secondary"} trailing={false} disabled={off || (sup && !canSup)} reason={sup && !canSup ? "Supervisor only" : undefined} hint={text.trim() ? `${label} with your note` : undefined} onClick={() => move(s)}>{icon} {label}</Button>
  );
  const actions: Record<WoStatus, ReactNode[]> = {
    open: [act("in-progress", "Start", <Play className="ic" />), act("on-hold", "Hold", <Pause className="ic" />), act("done", "Done", <CheckCircle2 className="ic" />), act("cancelled", "Cancel", <X className="ic" />, true)],
    "in-progress": [act("on-hold", "Hold", <Pause className="ic" />), act("done", "Done", <CheckCircle2 className="ic" />), act("cancelled", "Cancel", <X className="ic" />, true)],
    "on-hold": [act("in-progress", "Resume", <Play className="ic" />), act("done", "Done", <CheckCircle2 className="ic" />), act("cancelled", "Cancel", <X className="ic" />, true)],
    done: [act("open", "Reopen", <RotateCcw className="ic" />, true)],
    cancelled: [act("open", "Reopen", <RotateCcw className="ic" />, true)],
  };
  return (
    <RailCard title={<span className="num">{w.id}</span>} right={<span className="flex items-center gap-1.5"><StatusChip w={w} now={now} /><IconButton icon={X} size="xs" label="Close details" onClick={onClose} /></span>}>
      <div className="flex items-start gap-2">
        <PriorityMark priority={w.priority} px={15} />
        <div className="min-w-0">
          <div className="text-sm font-medium leading-snug">{w.title}</div>
          <div className="micro">{PRIORITY_LABEL[w.priority]} · {w.team}{w.code ? ` · ${w.code}` : ""}</div>
        </div>
      </div>
      <div className="flex-none">
        {w.device && <Kv label="Device"><LinkButton onClick={() => locateDevice(w.device)}>{tagOf(w.device)}</LinkButton></Kv>}
        <Kv label="Where">{whereOf(w) || "—"}</Kv>
        <Kv label="Raised">{w.createdBy} · {dateTime(w.createdAt)}</Kv>
        <Kv label={isClosed(w) ? "Closed" : "Due"}>{isClosed(w) ? `${w.closedBy ?? ""} · ${w.doneAt ? dateTime(w.doneAt) : ""}` : <span className={overdue(w, now) ? "text-p3-text" : undefined}>{dateTime(w.due)} · {dueText(w, now)}</span>}</Kv>
        <Kv label="From">{SOURCE_LABEL[w.source]}</Kv>
        {w.clearedAt && <Kv label="Fault cleared">{dateTime(w.clearedAt)}, seen by the BMS</Kv>}
        {cmms && <Kv label="CMMS">{w.cmms?.error ? <span className="text-p1-text">{w.cmms.error}</span> : w.cmms?.sentAt ? `sent${w.cmms.ref ? ` · ${w.cmms.ref}` : ""}` : "not sent yet"}</Kv>}
      </div>
      {!isClosed(w) && (
        <form className="flex flex-none items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void run({ assignee: who }); }}>
          <span className="micro shrink-0" aria-hidden>Assigned</span>
          <TextField label="Assigned technician" hideLabel size="md" className="flex-1" value={who} maxLength={60} disabled={off} placeholder="Technician" onChange={setWho} />
          <Button type="submit" disabled={off || who.trim() === (w.assignee ?? "")}>Set</Button>
        </form>
      )}
      <form className="flex flex-none gap-1.5" onSubmit={submit}>
        <TextField label="Note for this work order" hideLabel size="md" className="flex-1" value={text} maxLength={500} disabled={off} placeholder={w.synthetic ? "Demo history: read only" : "Note: found, done, parts needed…"} onChange={setText} />
        <Button type="submit" icon={Send} disabled={off || !text.trim()} aria-label="Add note"></Button>
      </form>
      <div className="flex flex-none flex-wrap gap-1.5">
        {actions[w.status]}
        {w.device && <Button icon={Crosshair} onClick={() => locateDevice(w.device)}>Locate</Button>}
      </div>
      {err && <div className="flex-none text-xs text-p1-text" role="alert">{err}</div>}
      <div className="micro flex-none border-t border-line pt-2">Log</div>
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((e, i) => (
          <div key={`${e.t}-${i}`} className="flex h-10 flex-col justify-center border-b border-line text-xs">
            <span className="truncate">{e.text}</span>
            <span className="num truncate text-2xs text-ink-3">{dateTime(e.t)} · {e.user}</span>
          </div>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </RailCard>
  );
}

// ---------------------------------------------------------------- new order
function NewWoForm({ teams, onDone }: { teams: string[]; onDone: (w?: WorkOrder) => void }) {
  const sel = useView((s) => s.selection);
  const reg = useLive((s) => s.registry);
  const picked: DeviceDef | undefined = sel?.kind === "device" ? reg?.deviceById.get(sel.id) : undefined;
  const pickedRoom = sel?.kind === "room" ? sel.id : picked?.room;
  const [useSel, setUseSel] = useState(Boolean(picked || pickedRoom));
  const [title, setTitle] = useState("");
  const [p, setP] = useState<"1" | "2" | "3" | "4">("3");
  const [team, setTeam] = useState(picked ? woTeamFor(picked.system, picked.kind) : "Facilities");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await raiseWo({ title, priority: Number(p) as Priority, team, device: useSel ? picked?.id : undefined, room: useSel ? pickedRoom : undefined, system: useSel ? picked?.system : undefined, note: text.trim() || undefined });
      onDone(r.wo);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const target = picked ? `${picked.tag} · ${whereOf({ room: picked.room, floor: picked.floor })}` : pickedRoom ? whereOf({ room: pickedRoom }) : "";
  return (
    <RailCard title="New work order" right={<IconButton icon={X} size="xs" label="Cancel" onClick={() => onDone()} />}>
      <form className="flex min-h-0 flex-1 flex-col gap-2" onSubmit={submit}>
        <TextField label="What needs doing" size="lg" value={title} maxLength={160} required minLength={3} placeholder="e.g. Door closer broken, isolation room 1" autoFocus onChange={setTitle} />
        <span className="micro">Priority · {PRIORITY_LABEL[Number(p) as Priority].toLowerCase()}, due within {({ "1": "4 hours", "2": "a day", "3": "3 days", "4": "a week" } as const)[p]}</span>
        <SegmentedControl label="Priority" value={p} onChange={setP} options={(["1", "2", "3", "4"] as const).map((v) => ({ value: v, label: `P${v}` }))} />
        <Select label="Team" value={team} onChange={(t) => t && setTeam(t)} options={teams.map((t) => ({ value: t, label: t }))} />
        <span className="micro">Location</span>
        {target ? (
          <Checkbox label={<span className="truncate">{target}{picked ? ` (${SYSTEM_BY_ID[picked.system]?.short ?? picked.system})` : ""}</span>} checked={useSel} onChange={setUseSel} />
        ) : (
          <span className="text-xs text-ink-3">Select a room or device on the model first to attach it.</span>
        )}
        <TextField label="Details" size="lg" value={text} maxLength={500} placeholder="Optional: what was seen, access, parts" onChange={setText} />
        {err && <div className="text-xs text-p1-text" role="alert">{err}</div>}
        <div className="mt-auto flex gap-1.5">
          <Button type="submit" variant="primary" icon={ClipboardList} disabled={busy || title.trim().length < 3}>Raise work order</Button>
          <Button type="button" onClick={() => onDone()}>Cancel</Button>
        </div>
      </form>
    </RailCard>
  );
}
