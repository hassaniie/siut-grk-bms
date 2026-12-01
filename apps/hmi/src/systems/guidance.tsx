"use client";
// Alarm response guidance (shared catalogue) and one-click recommended actions read from the live plant state.
import { ArrowRight } from "lucide-react";
import type { Alarm, AlarmDef, Permission } from "@bms/shared";
import { alarmIdOf, can, guideFor } from "@bms/shared";
import { deviceAction, writePoint } from "@/data/commands";
import { useLive } from "@/data/live";
import { useSession } from "@/data/session";
import { tags, useTagVersion } from "@/data/tags";
import { locateAlarm } from "@/shell/AlarmBanner";
import { useView } from "@/state/view";
import { Button } from "@/ui";

const FACP = "GF.SEC.FA.FACP";
const PUMPS = ["SITE.PMP.WT.P01", "SITE.PMP.WT.P02"];
const FIRE_ALARM = new Set(["FA-101", "FA-111", "FA-121"]);
const ENERGY_SLD = new Set(["EN-101", "EN-111", "EN-121", "EN-131", "EN-201", "EN-202", "EN-211", "EN-212", "EN-221", "EN-222", "EN-251", "EN-252", "EN-301"]);
const GENSETS = new Set(["EN-101", "EN-141", "EN-142", "EN-143", "EN-241", "EN-341", "EN-351", "EN-352", "EN-441"]);

export interface RecAction {
  label: string;
  perm?: Permission;
  run: () => void;
}

/** next steps for an alarm, from its code and the plant's live state (call during render with useTagVersion) */
export function recommendedActions(a: Alarm): RecAction[] {
  const reg = useLive.getState().registry;
  const tagOf = (id: string) => reg?.deviceById.get(id)?.tag ?? id;
  const open = (ws: string) => () => useView.getState().openWorkspace(ws);
  const out: RecAction[] = [];
  const code = a.code ?? "";
  if (FIRE_ALARM.has(code) || code === "FA-102" || code === "FA-112") {
    if (FIRE_ALARM.has(code) && tags.bool(`${FACP}.sounders`) && !tags.bool(`${FACP}.silenced`))
      out.push({ label: "Silence sounders", perm: "ack", run: () => void deviceAction(FACP, "silence", {}, "Fire panel · silence sounders") });
    out.push({ label: "Open cause and effect", run: open("fire.ce") });
  } else if (code === "WT-211" || code === "WT-212") {
    const standby = PUMPS.find((p) => p !== a.device);
    if (standby && tags.str(`${standby}.mode`) === "manual")
      out.push({ label: `Switch ${tagOf(standby)} to AUTO`, perm: "supervise", run: () => void writePoint(`${standby}.mode`, "auto", `${tagOf(standby)} · mode → AUTO`) });
    if (code === "WT-211") out.push({ label: `Reset ${tagOf(a.device)} trip`, perm: "operate", run: () => void deviceAction(a.device, "resetTrip", {}, `${tagOf(a.device)} · reset trip`) });
    out.push({ label: "Open water schematic", run: open("water.schematic") });
  } else if (a.system === "water") {
    out.push({ label: "Open water schematic", run: open("water.schematic") });
  } else if (ENERGY_SLD.has(code) || GENSETS.has(code)) {
    if (ENERGY_SLD.has(code)) out.push({ label: "Open single-line diagram", run: open("energy.sld") });
    if (GENSETS.has(code)) out.push({ label: code.startsWith("EN-35") ? "Open solar and gensets" : "Open standby generation", run: open("energy.gensets") });
  } else if (code === "HV-201" || code === "HV-301" || code === "HV-401") {
    out.push({ label: "Open HVAC insights", run: open("hvac.ida") });
  } else if (a.system === "hvac") {
    out.push({ label: "Open HVAC smart view", run: open("hvac.smart") });
  } else if (a.system === "pa") {
    out.push({ label: "Open PA console", run: open("pa.console") });
  } else if (a.system === "lighting") {
    out.push({ label: "Open lighting groups", run: open("lighting.groups") });
  }
  out.push({ label: "Locate", run: () => locateAlarm(a) });
  return out;
}

/** the definition an alarm was raised from (priority rationale, delays) */
export function alarmDef(a: Alarm): AlarmDef | undefined {
  const p = useLive.getState().registry?.pointById.get(a.point);
  return p?.alarms?.find((d) => alarmIdOf(p.id, d) === a.id);
}

/** cause, risk, response time and steps for an alarm, with its recommended actions as buttons */
export function AlarmGuidance({ alarm, compact }: { alarm: Alarm; compact?: boolean }) {
  useTagVersion(1000);
  const role = useSession((s) => s.user?.role);
  const g = guideFor(alarm.code);
  const def = alarmDef(alarm);
  const why = def?.why ? (def.base ? `P${def.priority}, raised from P${def.base}: ${def.why.toLowerCase()}` : `P${def.priority}: ${def.why.toLowerCase()}`) : null;
  // the compact form sits beside its own Locate button
  const actions = recommendedActions(alarm).filter((x) => !(compact && x.label === "Locate"));
  return (
    <div className="flex min-h-0 flex-col gap-2">
      {g ? (
        <>
          <div className="flex items-baseline gap-2 text-xs">
            <span className="micro">Respond</span>
            <span className="font-semibold">{g.respond}</span>
          </div>
          {!compact && (
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
              <dt className="micro">Cause</dt>
              <dd className="m-0">{g.cause}</dd>
              <dt className="micro">Risk</dt>
              <dd className="m-0">{g.consequence}</dd>
              {why && (
                <>
                  <dt className="micro">Priority</dt>
                  <dd className="m-0">{why}</dd>
                </>
              )}
            </dl>
          )}
          {compact && why && <div className="text-xs text-ink-2">{why}</div>}
          <ol className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
            {(compact ? g.steps.slice(0, 2) : g.steps).map((s, i) => (
              <li key={s} className="flex gap-2">
                <span className="num grid h-4 w-4 shrink-0 place-items-center rounded-full bg-panel-3 text-2xs font-semibold">{i + 1}</span>
                <span className="text-ink-2">{s}</span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <div className="text-xs text-ink-3">No response guidance recorded for this alarm code yet.</div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {actions.map((x, i) => {
          const allowed = !x.perm || can(role, x.perm);
          return (
            <Button key={x.label} variant={i === 0 && x.perm && allowed ? "primary" : "secondary"} trailing={i === 0 && x.perm && allowed ? <ArrowRight className="ic" aria-hidden /> : false} disabled={!allowed} reason={`Needs the "${x.perm}" permission`} onClick={x.run}>
              {x.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
