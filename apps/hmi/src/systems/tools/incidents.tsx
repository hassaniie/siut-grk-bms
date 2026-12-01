"use client";
// Incidents: the operator works one event (a fire, a supply failure, a pump trip) in one place:
// what happened and in what order, what to do next, which alarms belong to it, and notes for the next shift.
import { Check, Crosshair, Send, Workflow } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { Alarm, Incident, IncidentEntry, IncidentKind } from "@bms/shared";
import { useCan } from "@/data/commands";
import { activeOf, addIncidentNote, unackedOf, useIncidents, useIncidentUi } from "@/data/incidents";
import { ackAlarms, simNow, useLive } from "@/data/live";
import { clock, dateTime } from "@/lib/format";
import { locateIncident } from "@/shell/AlarmBanner";
import { useView } from "@/state/view";
import { AlarmGuidance } from "../guidance";
import { RailCard, useApi, WsLayout } from "../kit";
import { Button, type Column, cx, DataTable, EmptyState, ListRow, PageDots, PriorityMark, PriorityMark as UiPriorityMark, TextField, Tile, Tooltip, usePaged } from "@/ui";

const KIND: Record<IncidentKind, string> = { fire: "Fire alarm", power: "Power", overload: "Energy", water: "Water", hvac: "HVAC", pa: "Public address", general: "General" };
const ENTRY: Record<IncidentEntry["kind"], string> = { alarm: "Alarm", rtn: "Cleared", ack: "Ack", automation: "Automatic", command: "Command", note: "Note", system: "System" };
const dur = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export function IncidentsTab({ tabs }: { tabs: ReactNode }) {
  const open = useIncidents();
  const focus = useIncidentUi((s) => s.focus);
  const { data } = useApi<{ closed: Incident[] }>("/api/incidents", 15000);
  const closed = useMemo(() => (data?.closed ?? []).filter((c) => !open.some((o) => o.id === c.id)), [data, open]);
  const sel = open.find((i) => i.id === focus) ?? closed.find((i) => i.id === focus) ?? open[0];
  return (
    <WsLayout rail={<IncidentRail open={open} closed={closed} sel={sel?.id} />}>
      <div className="flex flex-none flex-wrap items-center gap-2">{tabs}</div>
      {sel ? (
        <IncidentDetail key={sel.id} i={sel} isOpen={open.some((x) => x.id === sel.id)} />
      ) : (
        <div className="card min-h-0 flex-1">
          <EmptyState variant="text">No incidents. A priority 1 or 2 alarm opens one, and related alarms join it.</EmptyState>
        </div>
      )}
    </WsLayout>
  );
}

interface Member {
  id: string;
  a?: Alarm;
  label: string;
  expected: boolean;
  t: number;
}

function IncidentDetail({ i, isOpen }: { i: Incident; isOpen: boolean }) {
  const alarms = useLive((s) => s.alarms);
  const run = useLive((s) => (i.ce ? s.ce.find((r) => r.id === i.ce) : undefined));
  const canAck = useCan("ack");
  const unack = isOpen ? unackedOf(i, alarms) : [];
  const now = simNow();
  // guidance follows the most severe alarm still active (a pre-alarm that became a fire shows the fire response),
  // then anything still to acknowledge; expected consequences never lead
  const rank = (x: Alarm) => (x.state === "UNACK_ACTIVE" || x.state === "ACK_ACTIVE" ? 0 : 1);
  const guideAlarm = i.alarms
    .map((id) => alarms[id])
    .filter((x): x is Alarm => !!x && !i.expected.includes(x.id))
    .sort((x, y) => rank(x) - rank(y) || x.priority - y.priority || x.activeAt - y.activeAt)[0];
  const members: Member[] = useMemo(
    () =>
      i.alarms
        .map((id) => {
          const entry = i.timeline.find((e) => e.alarm === id && e.kind === "alarm");
          const a = alarms[id];
          return { id, a, label: a?.message ?? entry?.text.replace(/^Expected: /, "") ?? id, expected: i.expected.includes(id), t: a?.activeAt ?? entry?.t ?? 0 };
        })
        .sort((x, y) => Number(x.expected) - Number(y.expected) || y.t - x.t),
    [i, alarms],
  );
  const cols: Column<Member>[] = [
    { key: "p", label: "", width: "1.6rem", render: (m) => (m.a ? <PriorityMark state={m.a.state === "UNACK_ACTIVE" ? "unack" : m.a.state === "UNACK_RTN" ? "rtn-unack" : "acked"} priority={m.a.priority} px={13} /> : <span className="text-ink-3">–</span>) },
    {
      key: "msg",
      label: "Alarm",
      width: "minmax(0,1fr)",
      render: (m) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className={cx("truncate", m.a && (m.a.state === "UNACK_ACTIVE" || m.a.state === "UNACK_RTN") && "font-semibold")}>{m.label}</span>
          {m.expected && (
            <Tooltip content="A designed consequence of this incident's cause, not a new problem">
              <span className="chip shrink-0">Expected</span>
            </Tooltip>
          )}
        </span>
      ),
    },
    { key: "st", label: "State", width: "max(8.8rem, 124px)", render: (m) => <span className="micro">{!m.a ? "Cleared" : m.a.state === "UNACK_ACTIVE" ? "Unack · active" : m.a.state === "ACK_ACTIVE" ? "Ack · active" : m.a.state === "UNACK_RTN" ? "Unack · cleared" : "Shelved"}</span> },
    { key: "t", label: "Raised", width: "3.6rem", className: "num text-ink-3", render: (m) => (m.t ? clock(m.t, false) : "") },
  ];
  return (
    <div className="card min-h-0 flex-1">
      <div className="flex flex-none flex-wrap items-start justify-between gap-3 px-4 pb-2 pt-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <PriorityMark state={unack.length > 0 && i.state === "active" ? "unack" : i.state === "cleared" ? "rtn-unack" : "acked"} priority={i.priority} px={16} />
            <span className="micro">
              {i.id} · {KIND[i.kind]} · {i.state === "active" ? "Active" : isOpen ? "Cleared, to acknowledge" : "Closed"}
            </span>
          </div>
          <div className="big mt-1.5 truncate text-display-sm leading-tight">{i.title}</div>
          <div className="mt-0.5 truncate text-xs text-ink-2">{i.where}</div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="num text-right text-xs text-ink-3">
            Opened {dateTime(i.openedAt)} · {dur((i.closedAt ?? now) - i.openedAt)}
            {run && ` · C&E ${run.steps.filter((s) => s.status === "done").length}/${run.steps.length}`}
          </div>
          <div className="flex flex-wrap justify-end gap-1.5">
            {isOpen && (
              <Button variant={unack.length && canAck ? "primary" : "secondary"} icon={Check} disabled={!canAck || !unack.length} reason={!canAck ? "Your role cannot acknowledge" : undefined} onClick={() => ackAlarms(unack)}>
                Ack incident{unack.length ? ` (${unack.length})` : ""}
              </Button>
            )}
            <Button icon={Crosshair} onClick={() => locateIncident(i)}>Locate</Button>
            {i.kind === "fire" && <Button icon={Workflow} onClick={() => useView.getState().openWorkspace("fire.ce")}>Cause and effect</Button>}
          </div>
        </div>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-3 px-4 pb-3">
        <div className="flex min-h-0 flex-col gap-3">
          <section className="flex-none rounded-sm border border-line p-3">
            <div className="micro mb-2">Response{guideAlarm?.code ? ` · ${guideAlarm.code}` : ""}</div>
            {guideAlarm ? <AlarmGuidance alarm={guideAlarm} /> : <div className="text-xs text-ink-3">Every alarm in this incident has cleared. Acknowledge it to close it.</div>}
          </section>
          <section className="flex min-h-0 flex-1 flex-col">
            <div className="micro mb-1">Alarms in this incident · {members.length} ({activeOf(i, alarms)} active)</div>
            <DataTable label="Alarms in this incident" rows={members} columns={cols} rowKey={(m) => m.id} empty="No alarms" dense />
          </section>
        </div>
        <section className="flex min-h-0 flex-col">
          <div className="micro mb-1">Timeline · newest first</div>
          <Timeline i={i} />
          <NoteForm i={i} disabled={!isOpen} />
        </section>
      </div>
    </div>
  );
}

function Timeline({ i }: { i: Incident }) {
  const items = useMemo(() => [...i.timeline].reverse(), [i.timeline]);
  const pg = usePaged(items, 2.1, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((e, k) => (
          <ListRow key={`${e.t}-${pg.page}-${k}`}>
            <span className="num w-11 shrink-0 text-ink-3">{clock(e.t, false)}</span>
            <span className={cx("micro w-[max(4.4rem,64px)] shrink-0", e.kind === "note" ? "text-accent-text" : e.kind === "alarm" && "text-ink")}>{ENTRY[e.kind]}</span>
            <span className="min-w-0 flex-1 truncate">
              {e.text}
              {e.user && <span className="text-ink-3"> · {e.user}</span>}
            </span>
          </ListRow>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

function NoteForm({ i, disabled }: { i: Incident; disabled: boolean }) {
  const [text, setText] = useState("");
  const canAck = useCan("ack");
  const off = disabled || !canAck;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || off) return;
    addIncidentNote(i.id, t);
    setText("");
  };
  return (
    <form className="mt-2 flex flex-none gap-2" onSubmit={submit}>
      <TextField
        label="Add a note to this incident"
        hideLabel
        size="md"
        className="min-w-0 flex-1"
        id={`note-${i.id}`}
        value={text}
        onChange={setText}
        maxLength={500}
        disabled={off}
        placeholder={disabled ? "Closed incidents take no notes" : canAck ? "Add a note: who was called, what was found…" : "Your role cannot add notes"}
      />
      <Button type="submit" icon={Send} disabled={off || !text.trim()}>Add note</Button>
    </form>
  );
}

function IncidentRail({ open, closed, sel }: { open: Incident[]; closed: Incident[]; sel?: string }) {
  const alarms = useLive((s) => s.alarms);
  const items = useMemo(() => [...open, ...closed.slice(0, 20)], [open, closed]);
  const pg = usePaged(items, 4.6, 0);
  return (
    <RailCard title={`Incidents · ${open.length} open`}>
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((i) => {
          const isOpen = open.some((o) => o.id === i.id);
          const un = isOpen ? unackedOf(i, alarms).length : 0;
          const status = !isOpen ? `Closed · lasted ${dur((i.closedAt ?? i.updatedAt) - i.openedAt)}` : i.state === "cleared" ? "Cleared, to acknowledge" : `${activeOf(i, alarms)} active${un ? ` · ${un} unack` : ""}`;
          return (
            <Tile
              key={i.id}
              onClick={() => useIncidentUi.setState({ focus: i.id })}
              aria-current={i.id === sel}
              selected={i.id === sel}
              className={cx("mb-1.5 flex h-17 w-full items-start gap-2", !isOpen && "text-ink-3")}
            >
              <span className="pt-0.5">
                <UiPriorityMark priority={i.priority} size="sm" state={un > 0 && i.state === "active" ? "unack" : i.state === "cleared" || !isOpen ? "rtn-unack" : "acked"} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{i.title}</span>
                <span className="block truncate text-xs text-ink-3">{i.where}</span>
                <span className="num block truncate text-xs text-ink-3">{clock(i.openedAt, false)} · {status}</span>
              </span>
            </Tile>
          );
        })}
        {!items.length && <EmptyState variant="text">No incidents yet</EmptyState>}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </RailCard>
  );
}
