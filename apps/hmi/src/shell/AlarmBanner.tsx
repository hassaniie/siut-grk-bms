"use client";
import { Check, Crosshair, ListTree } from "lucide-react";
import { useEffect, useState } from "react";
import { SYSTEM_BY_ID } from "@bms/shared";
import type { Alarm, Incident } from "@bms/shared";
import { isUnack, useAlarmList } from "@/data/alarms";
import { ROOMS, FLOOR_LABEL } from "@/data/building";
import { useCan } from "@/data/commands";
import { activeOf, openIncident, pickBanner, unackedOf, useIncidents } from "@/data/incidents";
import { ackAlarms, simNow, useLive } from "@/data/live";
import { ago } from "@/lib/format";
import { useView } from "@/state/view";
import { Button, cx, PriorityMark, TONE_SOFT, type Tone } from "@/ui";

const softOf = (p: number) => TONE_SOFT[`p${p}` as Tone];

/** Fly the model to an alarm: its system, floor and device (shared by the banner and the L shortcut). */
export function locateAlarm(a: Alarm) {
  const d = useLive.getState().registry?.deviceById.get(a.device);
  const v = useView.getState();
  if (a.system && a.system !== "site") v.setSystem(a.system as never);
  if (d) v.selectDevice(d.id, d.floor, d.room);
}
/** Fly to an incident: its first alarm, or its device once that alarm has gone. */
export function locateIncident(i: Incident) {
  const a = useLive.getState().alarms[i.root];
  if (a) return locateAlarm(a);
  const d = i.device ? useLive.getState().registry?.deviceById.get(i.device) : undefined;
  const v = useView.getState();
  v.setSystem(i.system as never);
  if (d) v.selectDevice(d.id, d.floor, d.room);
}

/**
 * ISA-18.2 banner, always visible. An incident (a fire, a supply failure, a pump trip) shows as one line with its
 * progress, so the operator handles the event; on its own, an unacknowledged alarm shows as before.
 */
export function AlarmBanner() {
  const incidents = useLive((s) => s.incidents);
  const alarms = useLive((s) => s.alarms);
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 5000); return () => clearInterval(i); }, []);
  const pick = pickBanner(incidents, alarms);
  if (pick.incident) return <IncidentBanner i={pick.incident} />;
  return <SingleAlarmBanner />;
}

function IncidentBanner({ i }: { i: Incident }) {
  const alarms = useLive((s) => s.alarms);
  const run = useLive((s) => (i.ce ? s.ce.find((r) => r.id === i.ce) : undefined));
  const others = useIncidents().filter((x) => x.id !== i.id && (x.state === "active" || !x.acked)).length;
  const canAck = useCan("ack");
  const unack = unackedOf(i, alarms);
  const active = activeOf(i, alarms);
  const done = run ? run.steps.filter((s) => s.status === "done").length : 0;
  const cleared = i.state === "cleared";
  return (
    <div className={cx("flex min-w-0 items-center gap-3 border-b border-line px-3 text-sm", !cleared && softOf(i.priority))}>
      <PriorityMark priority={i.priority} size="lg" state={cleared ? "rtn-unack" : unack.length > 0 ? "unack" : "acked"} />
      <span className="micro hidden shrink-0 sm:inline">Incident</span>
      <span className="min-w-0 truncate font-medium">
        {i.title}
        <span className="font-normal text-ink-2"> · {i.where}</span>
        {cleared && <span className="ml-2 font-normal text-ink-3">cleared, to acknowledge</span>}
      </span>
      <span className="num hidden shrink-0 text-xs text-ink-2 lg:inline">
        {active} active · {i.alarms.length} alarm{i.alarms.length === 1 ? "" : "s"}
        {run ? ` · C&E ${done}/${run.steps.length}` : ""}
      </span>
      <span className="num shrink-0 text-xs text-ink-3">{ago(i.openedAt, simNow())}</span>
      <div className="flex-1" />
      {others > 0 && (
        <Button variant="ghost" size="sm" className="num shrink-0" onClick={() => openIncident()}>
          +{others} incident{others > 1 ? "s" : ""}
        </Button>
      )}
      <Button size="sm" icon={ListTree} className="shrink-0" hint="Open the incident: timeline, response, alarms" shortcut="I" onClick={() => openIncident(i.id)}>
        Open
      </Button>
      <Button size="sm" icon={Crosshair} className="shrink-0" hint="Show it on the model" shortcut="L" onClick={() => locateIncident(i)}>
        Locate
      </Button>
      <Button size="sm" icon={Check} className="shrink-0" disabled={!canAck || !unack.length} reason={!canAck ? "Your role cannot acknowledge" : undefined} hint="Acknowledge every alarm in this incident" shortcut="A" onClick={() => ackAlarms(unack)}>
        Ack incident{unack.length ? ` (${unack.length})` : ""}
      </Button>
    </div>
  );
}

function SingleAlarmBanner() {
  const list = useAlarmList();
  const canAck = useCan("ack");
  const reg = useLive((s) => s.registry);
  const unack = list.filter(isUnack);
  const a = unack[0];
  if (!a) {
    return (
      <div className="flex items-center gap-3 border-b border-line bg-panel px-3 text-xs text-ink-3">
        <span className="h-2 w-2 rounded-full bg-ok" />
        <span>No unacknowledged alarms</span>
        {list.length > 0 && <span className="num">· {list.length} active, acknowledged</span>}
        <div className="flex-1" />
        <Button variant="ghost" size="sm" onClick={() => useView.getState().setTool("alarms")}>
          Alarm summary →
        </Button>
      </div>
    );
  }
  const d = reg?.deviceById.get(a.device);
  const room = a.room ? ROOMS.get(a.room) : undefined;
  return (
    <div className={cx("flex min-w-0 items-center gap-3 border-b border-line px-3 text-sm", softOf(a.priority))}>
      <PriorityMark priority={a.priority} size="lg" state={a.state === "UNACK_ACTIVE" ? "unack" : a.state === "UNACK_RTN" ? "rtn-unack" : "acked"} />
      <span className="micro hidden shrink-0 sm:inline">{SYSTEM_BY_ID[a.system as keyof typeof SYSTEM_BY_ID]?.short ?? a.system}</span>
      <span className="min-w-0 truncate font-medium">
        {a.message}
        <span className="font-normal text-ink-2">
          {" "}· {d?.tag ?? a.device}{room ? ` · ${room.room.name}` : ""}{room ? ` (${FLOOR_LABEL[room.floor]})` : ""}
        </span>
        {a.state === "UNACK_RTN" && <span className="ml-2 text-ink-3">returned to normal</span>}
      </span>
      <span className="num shrink-0 text-xs text-ink-3">{ago(a.activeAt, simNow())} ago</span>
      <div className="flex-1" />
      {unack.length > 1 && (
        <Button variant="ghost" size="sm" className="num shrink-0" onClick={() => useView.getState().setTool("alarms")}>
          +{unack.length - 1} more
        </Button>
      )}
      <Button size="sm" icon={Crosshair} className="shrink-0" hint="Show this alarm on the model" shortcut="L" onClick={() => locateAlarm(a)}>
        Locate
      </Button>
      <Button size="sm" icon={Check} className="shrink-0" disabled={!canAck} reason={!canAck ? "Your role cannot acknowledge" : undefined} hint="Acknowledge this alarm" shortcut="A" onClick={() => ackAlarms([a.id])}>
        Ack alarm
      </Button>
    </div>
  );
}
