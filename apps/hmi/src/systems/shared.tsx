"use client";
import { ArrowLeft, Ban, Crosshair, Wrench } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Alarm, DeviceDef, Priority } from "@bms/shared";
import { CRITICALITY_LABEL, CRITICALITY_NOTE, ftIn, roomCriticality, SYSTEM_BY_ID, ZONE_BY_ID } from "@bms/shared";
import { isUnack } from "@/data/alarms";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { useCan } from "@/data/commands";
import { api } from "@/data/gateway";
import { ackAlarms, simNow, useLive } from "@/data/live";
import { ago } from "@/lib/format";
import { useView } from "@/state/view";
import { Button, IconButton, Sparkline, Tooltip } from "@/ui";
import { PriorityMark } from "@/ui/primitives";

/** Left panel scaffold: ← back, micro label, big aircenter-style title, sub line. */
export function ContextShell({ micro, title, sub, right, children, back = true }: { micro: ReactNode; title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; back?: boolean }) {
  return (
    <div className="panel flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex-none px-4 pb-3 pt-3">
        <div className="flex items-center justify-between gap-2">
          {back ? (
            <IconButton icon={ArrowLeft} label="Back" bordered className="-ml-1.5" onClick={() => useView.getState().back()} />
          ) : <span />}
          <div className="micro truncate text-right">{micro}</div>
        </div>
        <div className="mt-3 flex items-end justify-between gap-2">
          <div className="big min-w-0 text-display">{title}</div>
          {right}
        </div>
        {sub && <div className="mt-1.5 text-xs text-ink-3">{sub}</div>}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 pb-4">{children}</div>
    </div>
  );
}

export function Section({ title, right, children, className = "", grow }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string; grow?: boolean }) {
  return (
    <div className={`${grow ? "flex min-h-0 flex-1 flex-col" : "flex-none"} ${className}`}>
      <div className="mb-1.5 flex items-center justify-between border-b border-line pb-1">
        <span className="micro">{title}</span>
        {right}
      </div>
      {children}
    </div>
  );
}

/** a room's floor, size and zone, and its criticality when it has one (why its alarms may rank higher) */
export function roomSub(id: string): ReactNode {
  const r = ROOMS.get(id);
  if (!r) return "";
  const w = r.bb[2] - r.bb[0], h = r.bb[3] - r.bb[1];
  const crit = roomCriticality(id);
  const text = `${FLOOR_LABEL[r.floor]} · ${r.room.rect ? `${ftIn(w)} × ${ftIn(h)} · ` : ""}${Math.round(r.area)} ft² · ${ZONE_BY_ID[r.room.zone]?.id ?? r.room.zone}`;
  if (!crit) return text;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>{text}</span>
      <Tooltip content={CRITICALITY_NOTE[crit]}>
        <span className="chip">{CRITICALITY_LABEL[crit]}</span>
      </Tooltip>
    </span>
  );
}

/** alarm rows for a filter (used in rooms/devices) */
export function AlarmMiniList({ filter, max = 4 }: { filter: (a: Alarm) => boolean; max?: number }) {
  const alarms = useLive((s) => s.alarms);
  const alerts = useLive((s) => s.alerts);
  const canAck = useCan("ack");
  const byP = (a: Alarm, b: Alarm) => a.priority - b.priority || b.activeAt - a.activeAt;
  // operator alarms first, then this place's maintenance and disablement items (quiet, never blinking)
  const list = [...Object.values(alarms).filter((a) => a.state !== "SHELVED" && filter(a)).sort(byP), ...Object.values(alerts).filter(filter).sort(byP)];
  if (!list.length) return <div className="text-xs text-ink-3">No active alarms</div>;
  return (
    <div className="space-y-1">
      {list.slice(0, max).map((a) => a.category ? (
        <div key={a.id} className="flex items-center gap-2 rounded-xs border border-dashed border-line px-2 py-1.5 text-xs text-ink-2">
          {a.category === "maintenance" ? <Wrench className="ic" aria-hidden /> : <Ban className="ic" aria-hidden />}
          <span className="min-w-0 flex-1 truncate">{a.message}</span>
          <span className="micro">{a.wo ?? (a.category === "maintenance" ? "Maintenance" : "Disabled")}</span>
        </div>
      ) : (
        <div key={a.id} className="flex items-center gap-2 rounded-xs border border-line px-2 py-1.5 text-xs">
          <PriorityMark p={a.priority as Priority} size={13} blink={a.state === "UNACK_ACTIVE"} hollow={a.state === "UNACK_RTN"} />
          <span className="min-w-0 flex-1 truncate">{a.message}</span>
          <span className="num text-ink-3">{ago(a.activeAt, simNow())}</span>
          {isUnack(a) && canAck && <Button variant="ghost" size="sm" aria-label={`Acknowledge: ${a.message}`} onClick={() => ackAlarms([a.id])}>Ack</Button>}
        </div>
      ))}
      {list.length > max && <div className="text-2xs text-ink-3">+{list.length - max} more</div>}
    </div>
  );
}

export function DeviceHeaderSub({ d }: { d: DeviceDef }) {
  const room = d.room ? ROOMS.get(d.room) : undefined;
  return (
    <span>
      {SYSTEM_BY_ID[d.system as keyof typeof SYSTEM_BY_ID]?.label ?? d.system} · {room ? room.room.name : FLOOR_LABEL[d.floor]}
      {room ? ` · ${FLOOR_LABEL[room.floor]}` : ""}
    </span>
  );
}

export function LocateButton({ d }: { d: DeviceDef }) {
  return (
    <Button icon={Crosshair} onClick={() => useView.getState().selectDevice(d.id, d.floor, d.room)} hint="Show in 3D">Locate</Button>
  );
}

/** small history sparkline for a point (last N hours). Use Sparkline from "@/ui" (`point`). */
export function PointSpark({ id, hours = 6, w = 300, h = 46, color }: { id: string; hours?: number; w?: number; h?: number; color?: string }) {
  return <Sparkline point={id} hours={hours} width={w} height={h} color={color} />;
}
