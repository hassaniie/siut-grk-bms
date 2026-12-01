"use client";
// Two registers beside the alarm summary, so nothing that needs follow-up is forgotten:
// - Maintenance (A5): lamp failures, dirty filters, service intervals, speaker lines. They never sound or count as
//   alarms; each one gets a work order for the maintenance desk and clears itself when the fault is fixed.
// - Overrides (U6): everything taken out of automatic operation (manual modes, shelved alarms, disabled detectors,
//   disabled schedules), who did it and since when, with the way back to automatic.
import { BellRing, ClipboardList, Crosshair, RotateCcw, ShieldCheck, Wrench } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Alarm, DeviceDef, Permission, ScheduleItem, SystemId } from "@bms/shared";
import { SYSTEM_BY_ID } from "@bms/shared";
import { isUnack } from "@/data/alarms";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { deviceAction, useCan, writePoint } from "@/data/commands";
import { api } from "@/data/gateway";
import { ackAlarms, simNow, unshelveAlarm, useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { ago, dateTime } from "@/lib/format";
import { CommandNotice } from "@/shell/Feedback";
import { useView } from "@/state/view";
import { AlarmGuidance } from "../guidance";
import { RailCard, useApi, WsLayout } from "../kit";
import { WorkOrdersView } from "./workorders";
import { Button, type Column, cx, DataTable, FilterChips, Kv, LinkButton, PriorityMark, SegmentedControl } from "@/ui";

const sysLbl = (s?: string) => (s ? SYSTEM_BY_ID[s as SystemId]?.short ?? s : "");
const whereOf = (room?: string, floor?: string) => (room ? ROOMS.get(room)?.room.name ?? room : floor ? FLOOR_LABEL[floor as keyof typeof FLOOR_LABEL] ?? floor : "");
const tagOf = (id: string) => useLive.getState().registry?.deviceById.get(id)?.tag ?? id;
function locateDevice(id: string) {
  const d = useLive.getState().registry?.deviceById.get(id);
  if (d) useView.getState().selectDevice(d.id, d.floor, d.room);
}

// ================================================================ maintenance queue
export function useMaintenance(): Alarm[] {
  const alerts = useLive((s) => s.alerts);
  return useMemo(() => Object.values(alerts).filter((a) => a.category === "maintenance").sort((a, b) => a.priority - b.priority || Number(Boolean(a.wo)) - Number(Boolean(b.wo)) || a.activeAt - b.activeAt), [alerts]);
}

async function raiseWorkOrder(a: Alarm): Promise<string> {
  const r = await api<Alarm>(`/api/alarms/${encodeURIComponent(a.id)}/work-order`, { method: "POST" });
  return r.wo ?? "";
}

type MF = "all" | "open" | "wo";
/** the maintenance tab: the queue of items waiting for a repair, and the work-order register (F7) */
export function MaintenanceTab({ tabs }: { tabs: ReactNode }) {
  const [view, setView] = useState<"queue" | "orders">("queue");
  const [wo, setWo] = useState<string | null>(null);
  const toggle = <SegmentedControl label="Maintenance view" value={view} onChange={setView} options={[{ value: "queue", label: "Queue" }, { value: "orders", label: "Work orders" }]} />;
  if (view === "orders") return <WorkOrdersView tabs={tabs} toggle={toggle} initial={wo} />;
  return <MaintenanceQueue tabs={tabs} toggle={toggle} openWo={(id) => { setWo(id); setView("orders"); }} />;
}

function MaintenanceQueue({ tabs, toggle, openWo }: { tabs: ReactNode; toggle: ReactNode; openWo: (id: string) => void }) {
  const all = useMaintenance();
  const canAck = useCan("ack");
  const [sys, setSys] = useState<"all" | SystemId>("all");
  const [mf, setMf] = useState<MF>("all");
  const [focus, setFocus] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const systems = [...new Set(all.map((a) => a.system))];
  const rows = all.filter((a) => (sys === "all" || a.system === sys) && (mf === "all" || (mf === "open" ? !a.wo : Boolean(a.wo))));
  const now = simNow();
  const order = async (list: Alarm[]) => {
    setBusy(true);
    setNote(null);
    try {
      const wos: string[] = [];
      for (const a of list) wos.push(await raiseWorkOrder(a));
      setNote({ ok: true, text: wos.length === 1 ? `${wos[0]} raised for ${tagOf(list[0].device)}` : `${wos.length} work orders raised (${wos[0]} – ${wos.at(-1)})` });
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const cols: Column<Alarm>[] = [
    { key: "p", label: "", width: "1.8rem", render: (a) => <PriorityMark priority={a.priority} px={13} /> },
    { key: "t", label: "Since", width: "7rem", className: "num", render: (a) => dateTime(a.activeAt) },
    { key: "age", label: "Open", width: "max(4.2rem, 60px)", className: "num text-ink-3", render: (a) => ago(a.activeAt, now) },
    { key: "sys", label: "System", width: "max(5.4rem, 66px)", render: (a) => <span className="micro">{sysLbl(a.system)}</span> },
    { key: "msg", label: "Item", width: "minmax(0,1.3fr)", render: (a) => <span className={cx("truncate", isUnack(a) && "font-semibold")}>{a.message}</span> },
    { key: "dev", label: "Device", width: "6.5rem", className: "num", render: (a) => tagOf(a.device) },
    { key: "loc", label: "Location", width: "minmax(0,1fr)", render: (a) => <span className="truncate text-ink-2">{whereOf(a.room, a.floor)}</span> },
    { key: "wo", label: "Work order", width: "6rem", className: "num", render: (a) => (a.wo ? <LinkButton aria-label={`Open ${a.wo} in the work-order register`} onClick={(e) => { e.stopPropagation(); openWo(a.wo!); }}>{a.wo}</LinkButton> : <span className="text-ink-3">—</span>) },
  ];
  const f = rows.find((a) => a.id === focus) ?? null;
  const open = rows.filter((a) => !a.wo);
  return (
    <WsLayout rail={<MaintenanceRail all={all} focus={f} busy={busy} onOrder={(a) => void order([a])} />}>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        {toggle}
        <FilterChips<"all" | SystemId> value={sys} onChange={setSys} options={[{ value: "all", label: "All systems", count: all.length }, ...systems.map((s) => ({ value: s, label: sysLbl(s), count: all.filter((a) => a.system === s).length }))]} />
        <span className="h-5 w-px bg-line" />
        <FilterChips<MF> value={mf} onChange={setMf} options={[{ value: "all", label: "All" }, { value: "open", label: "Needs a work order", count: all.filter((a) => !a.wo).length }, { value: "wo", label: "Work order raised", count: all.filter((a) => a.wo).length }]} />
      </div>
      <DataTable label="Maintenance queue" rows={rows} columns={cols} rowKey={(a) => a.id} selected={focus} onSelect={(a) => setFocus(a.id)} empty="Nothing waiting for maintenance" footer={
        <div className="flex min-w-0 items-center gap-1.5">
          <Button icon={ClipboardList} disabled={!canAck || busy || !open.length} onClick={() => void order(open)} hint="One work order per item, sent to the maintenance desk" reason={!canAck ? "Your role cannot acknowledge" : undefined}>Raise work orders ({open.length})</Button>
          <Button disabled={!canAck || !rows.some(isUnack)} onClick={() => ackAlarms(rows.filter(isUnack).map((a) => a.id))} hint="Mark as seen without a work order" reason={!canAck ? "Your role cannot acknowledge" : undefined}>Mark all shown seen ({rows.filter(isUnack).length})</Button>
          {note && <span className={cx("truncate text-xs", !note.ok && "text-p1-text")} role="status">{note.text}</span>}
        </div>
      } />
    </WsLayout>
  );
}

function MaintenanceRail({ all, focus, busy, onOrder }: { all: Alarm[]; focus: Alarm | null; busy: boolean; onOrder: (a: Alarm) => void }) {
  const canAck = useCan("ack");
  const now = simNow();
  const oldest = all.reduce<Alarm | null>((m, a) => (!m || a.activeAt < m.activeAt ? a : m), null);
  return (
    <RailCard title="Maintenance queue">
      <div className="grid grid-cols-2 gap-x-3">
        <Kv label="Items">{all.length}</Kv>
        <Kv label="Work orders">{all.filter((a) => a.wo).length}</Kv>
        <Kv label="Need an order">{all.filter((a) => !a.wo).length}</Kv>
        <Kv label="Oldest">{oldest ? ago(oldest.activeAt, now) : "—"}</Kv>
      </div>
      {focus ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 border-t border-line pt-2">
          <div className="flex items-center gap-2">
            <Wrench aria-hidden className="text-ink-2 ic" />
            <span className="micro">Maintenance · {focus.code ?? ""}</span>
          </div>
          <div className="text-sm font-medium leading-snug">{focus.message}</div>
          <div>
            <Kv label="Device">{tagOf(focus.device)}</Kv>
            <Kv label="Location">{whereOf(focus.room, focus.floor)}</Kv>
            <Kv label="Since">{dateTime(focus.activeAt)}</Kv>
            <Kv label="Work order">{focus.wo ?? "Not raised"}</Kv>
          </div>
          <AlarmGuidance alarm={focus} compact />
          <div className="flex flex-wrap gap-1.5">
            {!focus.wo && (
              <Button variant="primary" icon={ClipboardList} disabled={!canAck || busy} onClick={() => onOrder(focus)} reason={!canAck ? "Your role cannot acknowledge" : undefined}>Raise work order</Button>
            )}
            <Button icon={Crosshair} onClick={() => locateDevice(focus.device)}>Locate</Button>
          </div>
        </div>
      ) : (
        <div className="text-xs text-ink-3">These need a repair, not an operator response: they never sound or count as alarms, and each clears by itself once fixed. Select one for its details.</div>
      )}
    </RailCard>
  );
}

// ================================================================ overrides register
export interface Override {
  key: string;
  kind: "manual" | "shelved" | "disabled" | "schedule";
  system: SystemId;
  what: string;
  where: string;
  since?: number;
  by?: string;
  detail: string;
  device?: string;
  action?: { label: string; perm: Exclude<Permission, "view">; run: () => void };
}
const KIND_LABEL: Record<Override["kind"], string> = { manual: "Manual mode", shelved: "Shelved alarm", disabled: "Disabled device", schedule: "Schedule off" };

/** who last commanded a device, from the recent event log (best effort) */
function lastBy(tag: string): string | undefined {
  return useLive.getState().events.find((e) => e.kind === "command" && e.text.includes(tag) && e.user)?.user;
}

/** everything currently taken out of automatic operation; re-derived as live values change */
export function useOverrides(): Override[] {
  const reg = useLive((s) => s.registry);
  const alarms = useLive((s) => s.alarms);
  const alerts = useLive((s) => s.alerts);
  const v = useTagVersion(1000);
  const { data: schedules, reload } = useApi<ScheduleItem[]>("/api/schedules", 60_000);
  const events = useLive((s) => s.events);
  // a schedule change is logged as a command: reload the calendar when one arrives
  const schedEvt = events.find((e) => e.kind === "command" && e.text.startsWith("Schedule "))?.id;
  useEffect(() => { if (schedEvt !== undefined) reload(); }, [schedEvt]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    if (!reg) return [];
    const out: Override[] = [];
    // manual modes: any writable mode point that offers "manual" and is in it
    for (const p of reg.points) {
      if (p.key !== "mode" || !p.writable || !p.enum?.includes("manual") || tags.str(p.id) !== "manual") continue;
      const d = reg.deviceById.get(p.device) as DeviceDef;
      const back = p.enum.includes("auto") ? "auto" : p.enum.find((s) => s !== "manual") ?? "auto";
      out.push({
        key: `m:${p.id}`, kind: "manual", system: d.system as SystemId, what: `${d.tag} in manual`, where: whereOf(d.room, d.floor), device: d.id,
        since: tags.ts[p.idx] || undefined, by: lastBy(d.tag), detail: `${p.name}: MANUAL. Automatic control is suspended until it is returned to ${back.toUpperCase()}.`,
        action: { label: `Return to ${back.toUpperCase()}`, perm: p.perm && p.perm !== "view" ? p.perm : "operate", run: () => void writePoint(p.id, back, `${d.tag} · mode → ${back.toUpperCase()}`) },
      });
    }
    // shelved alarms
    for (const a of Object.values(alarms)) {
      if (a.state !== "SHELVED") continue;
      out.push({
        key: `s:${a.id}`, kind: "shelved", system: a.system as SystemId, what: a.message, where: whereOf(a.room, a.floor), device: a.device, since: a.ackAt, by: a.ackBy,
        detail: `Shelved${a.shelvedUntil ? ` until ${dateTime(a.shelvedUntil)}` : ""}: it will not sound or show until then.`,
        action: { label: "Unshelve", perm: "supervise", run: () => unshelveAlarm(a.id) },
      });
    }
    // disabled fire detectors (and any other disablement item)
    for (const a of Object.values(alerts)) {
      if (a.category !== "disablement") continue;
      const tag = tagOf(a.device);
      out.push({
        key: `d:${a.id}`, kind: "disabled", system: a.system as SystemId, what: `${tag} disabled`, where: whereOf(a.room, a.floor), device: a.device, since: a.activeAt, by: lastBy(tag),
        detail: "A disabled detector cannot raise a fire alarm: this room has reduced fire protection until it is re-enabled.",
        action: { label: "Re-enable", perm: "supervise", run: () => void deviceAction(a.device, "enable", { device: a.device }, `${tag} · enable`) },
      });
    }
    // schedules switched off
    for (const s of schedules ?? []) {
      if (s.enabled) continue;
      out.push({
        key: `c:${s.id}`, kind: "schedule", system: s.system, what: `Schedule "${s.title}" off`, where: s.target.replace(/^(zone|type):/, ""),
        detail: `${s.time}${s.end ? `–${s.end}` : ""} · ${s.action}. The calendar skips it until it is enabled again.`,
        action: { label: "Enable", perm: "supervise", run: () => void api(`/api/schedules/${encodeURIComponent(s.id)}`, { method: "POST", body: JSON.stringify({ enabled: true }) }).then(reload) },
      });
    }
    return out.sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  }, [reg, alarms, alerts, v, schedules]); // eslint-disable-line react-hooks/exhaustive-deps
}

type OF = "all" | Override["kind"];
export function OverridesTab({ tabs }: { tabs: ReactNode }) {
  const all = useOverrides();
  const [kf, setKf] = useState<OF>("all");
  const [focus, setFocus] = useState<string | null>(null);
  const rows = all.filter((o) => kf === "all" || o.kind === kf);
  const now = simNow();
  const cols: Column<Override>[] = [
    { key: "k", label: "Type", width: "8rem", render: (o) => <span className="micro">{KIND_LABEL[o.kind]}</span> },
    { key: "sys", label: "System", width: "max(5.4rem, 66px)", render: (o) => <span className="micro">{sysLbl(o.system)}</span> },
    { key: "w", label: "Override", width: "minmax(0,1.3fr)", render: (o) => <span className="truncate font-medium">{o.what}</span> },
    { key: "loc", label: "Where", width: "minmax(0,1fr)", render: (o) => <span className="truncate text-ink-2">{o.where}</span> },
    { key: "since", label: "For", width: "max(4.6rem, 60px)", className: "num text-ink-3", render: (o) => (o.since ? ago(o.since, now) : "—") },
    { key: "by", label: "By", width: "6rem", render: (o) => <span className="text-ink-2">{o.by ?? "—"}</span> },
    { key: "act", label: "", width: "9rem", render: (o) => <OverrideAction o={o} onRun={() => setFocus(o.key)} /> },
  ];
  const f = rows.find((o) => o.key === focus) ?? null;
  return (
    <WsLayout rail={
      <RailCard title="Overrides register">
        <div className="grid grid-cols-2 gap-x-3">
          {(Object.keys(KIND_LABEL) as Override["kind"][]).map((k) => <Kv key={k} label={KIND_LABEL[k]}>{all.filter((o) => o.kind === k).length}</Kv>)}
        </div>
        {f ? (
          <div className="flex flex-col gap-2 border-t border-line pt-2">
            <span className="micro">{KIND_LABEL[f.kind]} · {sysLbl(f.system)}</span>
            <div className="text-sm font-medium leading-snug">{f.what}</div>
            <div className="text-xs text-ink-2">{f.detail}</div>
            <div>
              <Kv label="Where">{f.where}</Kv>
              <Kv label="Since">{f.since ? dateTime(f.since) : "—"}</Kv>
              <Kv label="By">{f.by ?? "—"}</Kv>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <OverrideAction o={f} primary />
              {f.device && <Button icon={Crosshair} onClick={() => locateDevice(f.device!)}>Locate</Button>}
            </div>
            {/* a refused or failed action stays here until it is dismissed (feedback rules: refusals persist inline) */}
            {f.device && <CommandNotice target={f.device} />}
          </div>
        ) : (
          <div className="text-xs text-ink-3">Everything here runs outside automatic control or alarm cover. Review it at every shift handover and return what is no longer needed.</div>
        )}
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center gap-2">
        {tabs}
        <FilterChips<OF> value={kf} onChange={setKf} options={[{ value: "all", label: "All", count: all.length }, ...(Object.keys(KIND_LABEL) as Override["kind"][]).map((k) => ({ value: k, label: KIND_LABEL[k], count: all.filter((o) => o.kind === k).length }))]} />
      </div>
      <DataTable label="Overrides" rows={rows} columns={cols} rowKey={(o) => o.key} selected={focus} onSelect={(o) => setFocus(o.key)} empty={<span className="flex items-center gap-2"><ShieldCheck className="ic" aria-hidden /> Nothing overridden: every system is under automatic control</span>} />
    </WsLayout>
  );
}

function OverrideAction({ o, primary, onRun }: { o: Override; primary?: boolean; onRun?: () => void }) {
  const allowed = useCan(o.action?.perm ?? "ack");
  if (!o.action) return null;
  const Icon = o.kind === "shelved" ? BellRing : RotateCcw;
  return (
    <Button variant={primary ? "primary" : "secondary"} trailing={false} icon={Icon} disabled={!allowed} reason={`Needs the "${o.action.perm}" permission`} onClick={(e) => { e.stopPropagation(); onRun?.(); o.action!.run(); }}>
      {o.action.label}
    </Button>
  );
}
