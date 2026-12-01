"use client";
// On-call escalation (F5): who is called when an incident is not acknowledged, and every message the BMS has
// prepared. Messages are held in the outbox unless the site connects a messaging gateway and switches it to live,
// so a demo or a commissioning test never texts anyone. Recording that a person responded goes on the incident.
import { PhoneCall, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { OnCallPerson, OnCallRoster, OutboxMessage, Priority, ShiftInfo } from "@bms/shared";
import { useCan } from "@/data/commands";
import { openIncident } from "@/data/incidents";
import { api } from "@/data/gateway";
import { dateTime } from "@/lib/format";
import { RailCard, useApi, WsLayout } from "../kit";
import { Button, type Column, cx, DataTable, FilterChips, IconButton, Kv, LinkButton, PriorityMark, Tooltip } from "@/ui";

interface OnCallResp { roster: OnCallRoster; policy: Record<Priority, number[]>; onDuty: string | null; shift: ShiftInfo; delivery: { live: boolean; describe: string }; outbox: OutboxMessage[] }
type SF = "all" | "held" | "sent" | "failed";
const LEVEL = ["Update", "Duty engineer", "Team lead", "Manager"];
const CHANNEL: Record<string, string> = { sms: "SMS", whatsapp: "WhatsApp", email: "E-mail" };
const WHO = ["", "duty engineer", "team lead", "facilities manager"];

function MsgStatus({ m, live }: { m: OutboxMessage; live: boolean }) {
  const tone = m.status === "failed" ? "var(--p3)" : undefined;
  return (
    <Tooltip content={m.status === "held" ? (live ? "Waiting for the gateway" : "Not sent: no live messaging gateway") : m.error}>
      <span className={cx("chip", tone && "tone-p3")}>
      {m.respondedAt ? "RESPONDED" : m.status.toUpperCase()}
    </span>
    </Tooltip>
  );
}

export function OnCallView({ head }: { head: ReactNode }) {
  const { data, loading, reload } = useApi<OnCallResp>("/api/oncall", 10_000);
  const [sf, setSf] = useState<SF>("all");
  const [sel, setSel] = useState<string | null>(null);
  const all = useMemo(() => data?.outbox ?? [], [data]);
  const rows = all.filter((m) => sf === "all" || m.status === sf);
  const role = (id: string) => data?.roster.people.find((p) => p.id === id)?.role ?? "";
  const cols: Column<OutboxMessage>[] = [
    { key: "t", label: "Time", width: "7rem", className: "num", render: (m) => dateTime(m.t) },
    { key: "inc", label: "Incident", width: "max(5.4rem, 72px)", className: "num", render: (m) => m.incident },
    { key: "to", label: "To", width: "minmax(0,1fr)", render: (m) => <span className="truncate">{m.name} <span className="text-ink-3">· {role(m.to)}</span></span> },
    { key: "ch", label: "By", width: "max(5.6rem, 74px)", render: (m) => CHANNEL[m.channel] ?? m.channel },
    { key: "lv", label: "Level", width: "max(6.6rem, 88px)", render: (m) => <span className="text-ink-2">{LEVEL[m.level]}</span> },
    { key: "msg", label: "Message", width: "minmax(0,1.6fr)", render: (m) => <span className="truncate text-ink-2">{m.text}</span> },
    { key: "st", label: "Status", width: "max(6.6rem, 88px)", render: (m) => <MsgStatus m={m} live={Boolean(data?.delivery.live)} /> },
  ];
  const focus = all.find((m) => m.id === sel);
  return (
    <WsLayout rail={focus && data ? <MessageRail m={focus} data={data} onChanged={reload} onClose={() => setSel(null)} /> : <RosterRail data={data} />}>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {head}
        <FilterChips<SF> value={sf} onChange={setSf} options={[
          { value: "all", label: "All messages", count: all.length }, { value: "held", label: "Held", count: all.filter((m) => m.status === "held").length },
          { value: "sent", label: "Sent", count: all.filter((m) => m.status === "sent").length }, { value: "failed", label: "Failed", count: all.filter((m) => m.status === "failed").length },
        ]} />
      </div>
      {data && !data.delivery.live && (
        <div className="flex-none rounded-sm border border-line bg-panel-2 px-3 py-2 text-xs text-ink-2">
          <b>Outbox only.</b> {data.delivery.describe}. Nothing reaches a phone until the site connects a messaging gateway (BMS_NOTIFY_WEBHOOK) and sets BMS_NOTIFY_LIVE=true.
        </div>
      )}
      <DataTable label="On-call staff" rows={rows} columns={cols} rowKey={(m) => m.id} selected={sel} onSelect={(m) => setSel(m.id)} empty={loading && !data ? "Loading…" : "No messages: no incident has gone unacknowledged long enough to call anyone"} />
    </WsLayout>
  );
}

function Person({ p, label }: { p?: OnCallPerson; label: string }) {
  if (!p) return <Kv label={label}>—</Kv>;
  return (
    <div className="border-b border-line py-1 text-xs">
      <div className="flex items-baseline justify-between gap-2"><span className="truncate text-ink-3">{label}</span><span className="shrink-0 whitespace-nowrap font-medium">{p.name}</span></div>
      <div className="num truncate text-right text-2xs text-ink-3">{p.channels.map((c) => CHANNEL[c]).join(", ")} · {p.phone ?? p.email}</div>
    </div>
  );
}

function RosterRail({ data }: { data: OnCallResp | null }) {
  if (!data) return <RailCard title="On call"><div className="text-xs text-ink-3">Loading…</div></RailCard>;
  const by = (id?: string) => data.roster.people.find((p) => p.id === id);
  const leads = Object.entries(data.roster.leads);
  return (
    <RailCard title={`On call · ${data.shift.label} shift`} right={data.roster.example ? <span className="micro">example roster</span> : undefined}>
      <Person label="Duty engineer (level 1)" p={by(data.onDuty ?? undefined)} />
      <Person label="Facilities manager (level 3)" p={by(data.roster.manager)} />
      <div className="micro pt-1">Team leads (level 2)</div>
      <div className="grid grid-cols-1">
        {leads.map(([team, id]) => <Kv key={team} label={team}>{by(id)?.name ?? "—"}</Kv>)}
      </div>
      <div className="micro pt-1">When an incident is not acknowledged</div>
      {([1, 2, 3, 4] as Priority[]).map((p) => (
        <div key={p} className="flex items-start gap-2 text-xs">
          <PriorityMark priority={p} px={12} />
          <span className="text-ink-2">{data.policy[p]?.length ? data.policy[p].map((m, i) => `${m} min: ${WHO[i + 1]}`).join(" · ") : "stays with the control room"}</span>
        </div>
      ))}
      <div className="mt-auto text-2xs text-ink-3">
        {data.roster.example ? "Fictional people, example.org addresses and placeholder numbers. SIUT replaces them with its own roster (data/oncall.json) before go-live." : "The site's own roster (data/oncall.json)."} When an incident is acknowledged, everyone called gets a short update.
      </div>
    </RailCard>
  );
}

function MessageRail({ m, data, onChanged, onClose }: { m: OutboxMessage; data: OnCallResp; onChanged: () => void; onClose: () => void }) {
  const canAck = useCan("ack");
  const [err, setErr] = useState<string | null>(null);
  const p = data.roster.people.find((x) => x.id === m.to);
  return (
    <RailCard title={<span className="num">{m.id}</span>} right={<span className="flex items-center gap-1.5"><MsgStatus m={m} live={data.delivery.live} /><IconButton icon={X} size="xs" label="Close message" onClick={onClose} /></span>}>
      <div className="text-sm font-medium">{m.name}</div>
      <div className="micro">{p?.role ?? ""} · {LEVEL[m.level]}</div>
      <div className="flex-none">
        <Kv label="By">{CHANNEL[m.channel]} · {m.address || "no address"}</Kv>
        <Kv label="Prepared">{dateTime(m.t)}</Kv>
        <Kv label="Incident"><LinkButton onClick={() => openIncident(m.incident)}>{m.incident}</LinkButton></Kv>
        {m.error && <Kv label="Error"><span className="text-p1-text">{m.error}</span></Kv>}
        {m.respondedAt && <Kv label="Responded">{dateTime(m.respondedAt)} · noted by {m.respondedBy}</Kv>}
      </div>
      <div className="flex-none rounded-sm border border-line bg-panel-2 p-2 text-xs leading-snug">{m.text}</div>
      {m.level > 0 && !m.respondedAt && (
        <Button icon={PhoneCall} className="self-start" disabled={!canAck} hint="They called back or are on their way: noted on the incident" onClick={() => api(`/api/oncall/outbox/${encodeURIComponent(m.id)}/responded`, { method: "POST" }).then(onChanged, (e: Error) => setErr(e.message))} reason="Your role cannot acknowledge">{m.name.split(" ").at(-1)} responded</Button>
      )}
      {err && <div className="text-xs text-p1-text" role="alert">{err}</div>}
      <div className="mt-auto text-2xs text-ink-3">{data.delivery.live ? data.delivery.describe : "Held in the outbox: not sent to anyone."}</div>
    </RailCard>
  );
}
