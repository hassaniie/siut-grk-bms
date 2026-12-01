"use client";
// Control-room keyboard operation: one place for every shortcut, plus the "?" help sheet.
import { Keyboard } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import type { Alarm } from "@bms/shared";
import { can } from "@bms/shared";
import { isUnack, sortAlarms } from "@/data/alarms";
import { openIncident, pickBanner, unackedOf } from "@/data/incidents";
import { toast } from "@/data/commands";
import { ackAlarms, simNow, useLive } from "@/data/live";
import { useSession } from "@/data/session";
import { goHome, useView, type SystemView, type ToolView } from "@/state/view";
import { Dialog, Kbd } from "@/ui";
import { locateAlarm, locateIncident } from "./AlarmBanner";

const SYSTEM_KEYS: Record<string, SystemView> = { "1": "fire", "2": "hvac", "3": "lighting", "4": "energy", "5": "pa", "6": "water" };
const TOOL_KEYS: Record<string, ToolView> = { s: "alarms", g: "shift", t: "trends", r: "reports" };

export const SHORTCUTS: [string, string][] = [
  ["A", "Acknowledge what the banner shows (an incident or an alarm)"],
  ["L", "Locate it on the model"],
  ["I", "Incidents: timeline, response and notes"],
  ["M", "Mute the alarm horn on this console"],
  ["S", "Alarm summary"],
  ["H", "Home: the whole building"],
  ["1–6", "Fire, HVAC, Lighting, Energy, PA, Water"],
  ["G", "Shift log and handover"],
  ["X", "X-ray: rooms in alarm seen through the building"],
  ["T · R", "Trends · Reports"],
  ["Esc", "Close the open tool, or go back one level"],
  ["?", "Show these shortcuts"],
];

/** the alarm the banner shows: the highest-priority unacknowledged one, in the banner's own order */
function bannerAlarm(): Alarm | undefined {
  return Object.values(useLive.getState().alarms).filter((a) => a.state !== "SHELVED").sort(sortAlarms).find(isUnack);
}
function typingIn(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/** Global shortcuts; off while typing in a field or while a dialog is open (dialogs handle their own keys). */
export function OperatorKeys() {
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      if (document.querySelector("[role=dialog][aria-modal], [role=alertdialog][aria-modal]")) return;
      const v = useView.getState();
      const key = e.key === "/" && e.shiftKey ? "?" : e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === "?") setHelp(true);
      else if (key === "Escape") {
        if (v.workspace || v.tool) v.openWorkspace(null);
        else if (v.selection || v.floor) v.back();
        else return;
      } else if (key === "a") {
        const { incidents, alarms } = useLive.getState();
        const pick = pickBanner(incidents, alarms);
        const a = pick.alarm ?? bannerAlarm();
        if (!can(useSession.getState().user?.role, "ack")) toast("Your role cannot acknowledge alarms", "error");
        else if (pick.incident && unackedOf(pick.incident, alarms).length) {
          const ids = unackedOf(pick.incident, alarms);
          ackAlarms(ids);
          toast(`Acknowledged ${ids.length} alarm${ids.length > 1 ? "s" : ""}: ${pick.incident.title}`, "ok");
        } else if (!a) toast("No unacknowledged alarms", "info");
        else {
          ackAlarms([a.id]);
          toast(`Acknowledged: ${a.message}`, "ok");
        }
      } else if (key === "l") {
        const { incidents, alarms } = useLive.getState();
        const pick = pickBanner(incidents, alarms);
        const a = pick.alarm ?? bannerAlarm() ?? Object.values(alarms).filter((x) => x.state !== "SHELVED").sort(sortAlarms)[0];
        if (pick.incident) locateIncident(pick.incident);
        else if (a) locateAlarm(a);
        else toast("No active alarms to locate", "info");
      } else if (key === "i") {
        openIncident(pickBanner(useLive.getState().incidents, useLive.getState().alarms).incident?.id);
      } else if (key === "m") {
        useLive.setState({ hornSilencedAt: simNow() });
        toast("Alarm horn silenced on this console", "info");
      } else if (key === "x") {
        // x-ray belongs to the outside view: from inside a floor it goes back out to the whole building
        if (!v.xray && v.mode !== "exterior") v.selectFloor(null);
        v.toggle("xray");
        toast(v.xray ? "X-ray off" : "X-ray on: rooms in alarm show through the building", "info");
      } else if (key === "h" || key === "Home") goHome();
      else if (SYSTEM_KEYS[key]) v.setSystem(SYSTEM_KEYS[key]);
      else if (TOOL_KEYS[key]) v.setTool(v.tool === TOOL_KEYS[key] ? null : TOOL_KEYS[key]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!help) return;
    // "?" closes it again (Esc is the dialog's own)
    const onKey = (e: KeyboardEvent) => { if (e.key === "?") { e.preventDefault(); setHelp(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [help]);
  return (
    <Dialog open={help} title="Keyboard shortcuts" icon={Keyboard} cancelLabel="Close" onCancel={() => setHelp(false)}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2.5 text-sm">
        {SHORTCUTS.map(([k, d]) => (
          <Fragment key={k}>
            <dt><Kbd>{k}</Kbd></dt>
            <dd className="m-0 text-ink-2">{d}</dd>
          </Fragment>
        ))}
      </dl>
      <p className="mt-4 text-xs text-ink-3">Shortcuts are off while you type in a field or a dialog is open.</p>
    </Dialog>
  );
}
