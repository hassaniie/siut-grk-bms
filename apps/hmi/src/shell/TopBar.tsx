"use client";
import { BellOff, Bell, ChevronRight, Hand, LogOut, Moon, Sun, Wifi, WifiOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Priority } from "@bms/shared";
import { ROLE_LABEL } from "@bms/shared";
import { useAlarmCounts } from "@/data/alarms";
import { useIncidentUi } from "@/data/incidents";
import { useOverrides } from "@/systems/tools/registers";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { simNow, useLive, reconnectNow } from "@/data/live";
import { useSession } from "@/data/session";
import { useNum } from "@/data/tags";
import { clock, dateStr } from "@/lib/format";
import { useView } from "@/state/view";
import { BrandMark } from "@/ui/BrandMark";
import { Button, cx, IconButton, PriorityMark, Tooltip } from "@/ui";

export function TopBar() {
  return (
    <header className="flex min-w-0 items-center gap-3 border-b border-line bg-panel px-3">
      <Brand />
      <Breadcrumb />
      <div className="flex-1" />
      <SimChip />
      <Weather />
      <AlarmCounters />
      <OverridesChip />
      <Horn />
      <ThemeToggle />
      <Comms />
      <UserMenu />
      <Clock />
    </header>
  );
}

function Brand() {
  return (
    <button className="flex min-h-control-sm min-w-control-sm shrink-0 items-center gap-2.5" onClick={() => { useView.getState().setSystem("overview"); useView.getState().selectFloor(null); }}>
      <BrandMark />
      <div className="hidden text-left leading-tight lg:block">
        <div className="text-sm font-semibold tracking-wide">SIUT · GUJJAR KHAN</div>
        <div className="micro text-2xs">Building Management System</div>
      </div>
    </button>
  );
}

function Breadcrumb() {
  const { floor, selection, system, tool } = useView();
  const reg = useLive((s) => s.registry);
  const parts: { label: string; on?: () => void }[] = [{ label: "Hospital", on: () => useView.getState().selectFloor(null) }];
  if (floor) parts.push({ label: FLOOR_LABEL[floor], on: () => useView.getState().selectFloor(floor) });
  if (selection?.kind === "room") parts.push({ label: ROOMS.get(selection.id)?.room.name ?? selection.id });
  if (selection?.kind === "device") {
    const d = reg?.deviceById.get(selection.id);
    if (d?.room) parts.push({ label: ROOMS.get(d.room)?.room.name ?? d.room, on: () => useView.getState().selectRoom(d.room!, d.floor) });
    parts.push({ label: d?.tag ?? selection.id });
  }
  const sysLabel = tool ? tool[0].toUpperCase() + tool.slice(1) : system === "overview" ? "Overview" : system === "pa" ? "Public Address" : system[0].toUpperCase() + system.slice(1);
  return (
    <nav className="ml-2 hidden min-w-0 items-center gap-1 text-sm md:flex" aria-label="Breadcrumb">
      <span className="micro mr-1 rounded-xs bg-panel-3 px-1.5 py-0.5 text-ink-2">{sysLabel}</span>
      {parts.map((p, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1">
          {i > 0 && <ChevronRight className="shrink-0 text-ink-3 ic" />}
          <button type="button" onClick={p.on} disabled={!p.on || i === parts.length - 1} aria-current={i === parts.length - 1 ? "page" : undefined} className={cx("min-h-control-sm truncate", i === parts.length - 1 ? "text-ink" : "text-ink-2 hover:text-ink")}>
            {p.label}
          </button>
        </span>
      ))}
    </nav>
  );
}

function SimChip() {
  const sim = useLive((s) => s.sim);
  if (!sim || (sim.speed === 1 && !sim.scenario && Math.abs(sim.time - Date.now()) < 120_000)) return null;
  return (
    <Tooltip content="Simulation: the plant is simulated, at this speed">
      <span className="chip hidden xl:inline-flex">
        SIM{sim.speed !== 1 ? ` ×${sim.speed}` : ""}{sim.scenario ? ` · ${sim.scenario}` : ""}
      </span>
    </Tooltip>
  );
}

function Weather() {
  const t = useNum("RF.ROOF.ST.WX01.temp", NaN);
  const rh = useNum("RF.ROOF.ST.WX01.rh", NaN);
  const aqi = useNum("RF.ROOF.ST.WX01.aqi", NaN);
  if (Number.isNaN(t)) return null;
  return (
    <Tooltip content="Outdoor (weather station WX-01)">
    <div className="hidden items-center gap-3 border-l border-line pl-3 lg:flex">
      <div className="leading-tight">
        <div className="micro text-2xs">Outdoor</div>
        <div className="num text-sm">{t.toFixed(1)}°C <span className="text-ink-3">{Math.round(rh)}%</span></div>
      </div>
      <div className="leading-tight">
        <div className="micro text-2xs">AQI</div>
        <div className={cx("num text-sm", aqi > 200 ? "text-p2-text" : undefined)}>{Math.round(aqi)}</div>
      </div>
    </div>
    </Tooltip>
  );
}

function AlarmCounters() {
  const c = useAlarmCounts("all");
  return (
    <div className="border-l border-line pl-2">
      <Button variant="ghost" hint="Active alarms by priority (unacknowledged / total)" onClick={() => useView.getState().setTool("alarms")}>
        <span className="flex items-center gap-2.5">
          {([1, 2, 3, 4] as Priority[]).map((p) => (
            // a zero count steps back: the mark dims (it is decoration then), the number turns muted ink (still 4.5:1)
            <span key={p} className="flex items-center gap-1">
              <PriorityMark priority={p} state={c.unackByP[p] > 0 ? "unack" : "acked"} className={c.byP[p] ? undefined : "opacity-disabled"} />
              <span className={cx("num text-sm", !c.byP[p] && "text-ink-3")}>{c.byP[p]}</span>
            </span>
          ))}
        </span>
      </Button>
    </div>
  );
}

/** what is out of automatic control or alarm cover, always in view (ISA-101: bypasses must not be forgotten) */
function OverridesChip() {
  const list = useOverrides();
  if (!list.length) return null;
  const kinds = [...new Set(list.map((o) => o.kind))].length;
  const label = `${list.length} override${list.length > 1 ? "s" : ""} in place${kinds > 1 ? " of several kinds" : ""}: open the register`;
  return (
    <Button
      size="sm"
      icon={Hand}
      hint={label}
      aria-label={label}
      onClick={() => {
        useIncidentUi.setState({ tab: "overrides" });
        useView.getState().setTool("alarms");
      }}
    >
      <span className="num">{list.length}</span>
    </Button>
  );
}

function Horn() {
  const silencedAt = useLive((s) => s.hornSilencedAt);
  const alarms = useLive((s) => s.alarms);
  const sounding = Object.values(alarms).some((a) => a.state === "UNACK_ACTIVE" && a.priority <= 2 && a.activeAt > silencedAt);
  return (
    <IconButton
      icon={sounding ? Bell : BellOff}
      label={sounding ? "Silence the alarm horn on this console" : "Alarm horn quiet"}
      shortcut={sounding ? "M" : undefined}
      className={sounding ? "blink text-p1-text" : undefined}
      onClick={() => useLive.setState({ hornSilencedAt: simNow() })}
    />
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useView();
  return (
    <IconButton icon={theme === "dark" ? Sun : Moon} label={`Switch to the ${theme === "dark" ? "light" : "dark"} theme`} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} />
  );
}

function Comms() {
  const conn = useLive((s) => s.conn);
  if (conn === "online")
    return (
      <Tooltip content="Gateway online">
        <span className="flex items-center text-ink-3" role="img" aria-label="Gateway online">
          <Wifi className="ic ic-md" />
        </span>
      </Tooltip>
    );
  return (
    <span className="flex items-center gap-2">
      <Tooltip content="Gateway communication lost: values are stale">
        <span className="flex items-center text-p1-text blink" role="img" aria-label="Gateway communication lost; values are stale">
          <WifiOff className="ic ic-md" />
        </span>
      </Tooltip>
      <Button onClick={reconnectNow}>Reconnect now</Button>
    </span>
  );
}

function UserMenu() {
  const user = useSession((s) => s.user);
  const logout = useSession((s) => s.logout);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", on);
    return () => window.removeEventListener("pointerdown", on);
  }, []);
  if (!user) return null;
  return (
    <div ref={ref} className="relative">
      <Button variant="ghost" aria-haspopup="menu" aria-expanded={open} aria-label={`${user.name}, ${ROLE_LABEL[user.role]}: account menu`} onClick={() => setOpen(!open)}>
        <span className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-panel-3 text-xs font-semibold uppercase">{user.username.slice(0, 2)}</span>
          <span className="hidden text-left leading-tight xl:block">
            <span className="block text-xs">{user.name}</span>
            <span className="micro block text-2xs">{ROLE_LABEL[user.role]}</span>
          </span>
        </span>
      </Button>
      {open && (
        <div className="panel absolute right-0 top-11 z-popover w-56 p-1.5 shadow-elev-3">
          <div className="px-2 py-1.5">
            <div className="text-sm">{user.name}</div>
            <div className="micro">{ROLE_LABEL[user.role]} · {user.username}</div>
          </div>
          <Button variant="ghost" icon={LogOut} className="w-full justify-start" onClick={() => { logout(); window.location.href = "/login"; }}>
            Sign out
          </Button>
        </div>
      )}
    </div>
  );
}

function Clock() {
  const sim = useLive((s) => s.sim);
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, []);
  const t = sim ? simNow() : Date.now();
  return (
    <div className="shrink-0 border-l border-line pl-3 text-right leading-tight">
      <div className="num text-base font-medium">{clock(t)}</div>
      <div className="micro text-2xs">{dateStr(t)}</div>
    </div>
  );
}
