"use client";
import { Bell, Droplets, FileText, Flame, Fan, LayoutGrid, Lightbulb, LineChart, Megaphone, MoreHorizontal, NotebookPen, Settings, Zap, type LucideIcon } from "lucide-react";
import { useState } from "react";
import type { Priority, SystemId } from "@bms/shared";
import { countAlarms, useAlarmList } from "@/data/alarms";
import { goHome, useView, type SystemView, type ToolView } from "@/state/view";
import { Button, cx, PriorityMark, Tooltip } from "@/ui";

// key = the keyboard shortcut (see OperatorKeys)
const SYS: { id: SystemView; label: string; icon: LucideIcon; key: string }[] = [
  { id: "overview", label: "Overview", icon: LayoutGrid, key: "H" },
  { id: "fire", label: "Fire", icon: Flame, key: "1" },
  { id: "hvac", label: "HVAC", icon: Fan, key: "2" },
  { id: "lighting", label: "Lighting", icon: Lightbulb, key: "3" },
  { id: "energy", label: "Energy", icon: Zap, key: "4" },
  { id: "pa", label: "PA", icon: Megaphone, key: "5" },
  { id: "water", label: "Water", icon: Droplets, key: "6" },
];
const TOOLS: { id: ToolView; label: string; icon: LucideIcon; key?: string }[] = [
  { id: "alarms", label: "Alarms", icon: Bell, key: "S" },
  { id: "shift", label: "Shift", icon: NotebookPen, key: "G" },
  { id: "trends", label: "Trends", icon: LineChart, key: "T" },
  { id: "reports", label: "Reports", icon: FileText, key: "R" },
  { id: "settings", label: "Settings", icon: Settings },
];

export function Dock({ compact }: { compact: boolean }) {
  const { system, tool, setSystem, setTool } = useView();
  const list = useAlarmList();
  const [more, setMore] = useState(false);
  const badge = (s: SystemView) => {
    if (s === "overview") return null;
    const c = countAlarms(list.filter((a) => a.system === (s as SystemId)));
    const p = ([1, 2, 3, 4] as Priority[]).find((x) => c.byP[x] > 0);
    if (!p) return null;
    return (
      <span className="badge-count">
        <PriorityMark priority={p} size="sm" state={c.unackByP[p] > 0 ? "unack" : "acked"} />
        {c.total}
      </span>
    );
  };
  const item = (active: boolean, onClick: () => void, Icon: LucideIcon, label: string, b?: React.ReactNode, key?: string) => (
    <Tooltip key={label} content={label} shortcut={key} describe={false}>
      <button type="button" onClick={onClick} aria-keyshortcuts={key} aria-current={active ? "page" : undefined} className="dock-item">
        <Icon className="ic" aria-hidden />
        <span className="max-w-full truncate">{label}</span>
        {b}
      </button>
    </Tooltip>
  );
  return (
    <nav className={cx("dock relative", compact && "is-compact")} aria-label="Systems and tools">
      {SYS.map((s) => item(!tool && system === s.id, () => (s.id === "overview" ? goHome() : setSystem(s.id)), s.icon, s.label, badge(s.id), s.key))}
      <span className="mx-2 my-2 w-px bg-line" />
      {compact ? (
        <>
          {item(Boolean(tool), () => setMore(!more), MoreHorizontal, tool ? TOOLS.find((t) => t.id === tool)!.label : "More")}
          {more && (
            <div className="panel absolute bottom-full right-2 z-popover mb-1 grid grid-cols-2 gap-1 p-1.5 shadow-elev-3">
              {TOOLS.map((t) => (
                <Button
                  key={t.id}
                  icon={t.icon}
                  pressed={tool === t.id}
                  className="justify-start"
                  onClick={() => {
                    setTool(t.id);
                    setMore(false);
                  }}
                >
                  {t.label}
                </Button>
              ))}
            </div>
          )}
        </>
      ) : (
        TOOLS.map((t) => item(tool === t.id, () => setTool(tool === t.id ? null : t.id), t.icon, t.label, undefined, t.key))
      )}
    </nav>
  );
}
