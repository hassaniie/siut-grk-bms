"use client";
// Shared weekly calendar for HVAC, lighting and PA schedules (the gateway runs them).
import { useMemo, useState } from "react";
import type { ScheduleItem, SystemId } from "@bms/shared";
import { DEFAULT_SCHEDULES, PA_MESSAGES, SYSTEM_BY_ID } from "@bms/shared";
import { toast, useCan } from "@/data/commands";
import { api } from "@/data/gateway";
import { simNow } from "@/data/live";
import { pkt } from "@/lib/format";
import { RailCard, useApi, useTick, WsLayout } from "../kit";
import { cx, PageDots, SegmentedControl, Switch, Tooltip, usePaged } from "@/ui";

const DAYS = [1, 2, 3, 4, 5, 6, 0];
const DAY_LBL = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ASTRO: Record<string, number> = { sunset: 17 + 20 / 60, sunrise: 6 + 45 / 60 };
const hrs = (s: string) => ASTRO[s] ?? (Number(s.slice(0, 2)) + Number(s.slice(3, 5)) / 60);
const daysText = (d: number[]) => (d.length === 7 ? "Every day" : d.join(",") === "1,2,3,4,5,6" ? "Mon–Sat" : d.join(",") === "1,2,3,4,5" ? "Mon–Fri" : d.map((x) => DAY_LBL[x]).join(" "));
function actionText(s: ScheduleItem) {
  if (s.action.startsWith("msg:")) return `Announce "${PA_MESSAGES.find((m) => m.id === s.action.slice(4))?.title ?? s.action.slice(4)}"`;
  if (s.action.startsWith("scene:")) return `Scene ${s.action.slice(6)}`;
  if (s.action.startsWith("sp:")) return `Set point ${s.action.slice(3)} °C`;
  return s.action === "on" ? (s.end ? `On ${s.time} → off ${s.end}` : "Switch on") : s.action;
}

export function ScheduleWorkspace({ system }: { system: string }) {
  const { data, reload } = useApi<ScheduleItem[]>("/api/schedules");
  const canSup = useCan("supervise");
  const [scope, setScope] = useState<"sys" | "all">("sys");
  useTick(30_000);
  const items = (data ?? DEFAULT_SCHEDULES).filter((s) => scope === "all" || s.system === system);
  const now = pkt(simNow());
  const nowH = now.getUTCHours() + now.getUTCMinutes() / 60;
  const today = now.getUTCDay();
  const toggle = (s: ScheduleItem, enabled: boolean) =>
    api(`/api/schedules/${s.id}`, { method: "POST", body: JSON.stringify({ enabled }) })
      .then(() => { toast(`Schedule "${s.title}" ${enabled ? "enabled" : "disabled"}`, "ok"); reload(); })
      .catch((e: Error) => toast(e.message, "error"));
  const pg = usePaged(items, 3.6, 0);
  const blocks = useMemo(() => {
    const out: { key: string; day: number; top: number; h: number; s: ScheduleItem; point: boolean }[] = [];
    for (const s of items) {
      const a = hrs(s.time);
      const b = s.end ? hrs(s.end) : null;
      for (const d of s.days) {
        if (b === null) out.push({ key: `${s.id}-${d}`, day: d, top: a, h: 0, s, point: true });
        else if (b > a) out.push({ key: `${s.id}-${d}`, day: d, top: a, h: b - a, s, point: false });
        else { out.push({ key: `${s.id}-${d}-a`, day: d, top: a, h: 24 - a, s, point: false }); out.push({ key: `${s.id}-${d}-b`, day: (d + 1) % 7, top: 0, h: b, s, point: false }); }
      }
    }
    return out;
  }, [items]);
  const sysName = SYSTEM_BY_ID[system as SystemId]?.label ?? system;
  return (
    <WsLayout rail={
      <RailCard title={`Schedules · ${items.length}`}>
        <div ref={pg.ref} className="min-h-0 flex-1">
          {pg.slice.map((s) => (
            <div key={s.id} className={cx("flex h-14 items-center gap-2 border-b border-line", !s.enabled && "opacity-disabled")}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium">{s.title}</div>
                <div className="truncate text-2xs text-ink-3">{daysText(s.days)} · {s.time}{s.end ? `–${s.end}` : ""} · {SYSTEM_BY_ID[s.system]?.short}</div>
                <div className="truncate text-2xs text-ink-3">{actionText(s)} · {s.target}</div>
              </div>
              <Switch checked={s.enabled} disabled={!canSup} onChange={(v) => toggle(s, v)} label={`Enable ${s.title}`} />
            </div>
          ))}
        </div>
        <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
        {!canSup && <div className="text-2xs text-ink-3">Supervisors can enable or disable schedules.</div>}
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="micro">Week view · {scope === "all" ? "all systems" : sysName} · sunrise/sunset ≈ 06:45 / 17:20</span>
        <SegmentedControl label="Schedule scope" value={scope} onChange={setScope} options={[{ value: "sys", label: sysName }, { value: "all", label: "All systems" }]} />
      </div>
      <div className="panel flex min-h-0 flex-1 flex-col p-2">
        <div className="grid flex-none grid-cols-[2.6rem_repeat(7,minmax(0,1fr))]">
          <span />
          {DAYS.map((d) => <div key={d} className={`micro pb-1 text-center ${d === today ? "!text-ink" : ""}`}>{DAY_LBL[d]}</div>)}
        </div>
        <div className="relative grid min-h-0 flex-1 grid-cols-[2.6rem_repeat(7,minmax(0,1fr))]">
          <div className="relative">
            {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => <span key={h} className="num absolute right-1 -translate-y-1/2 text-2xs text-ink-3" style={{ top: `${(h / 24) * 100}%` }}>{String(h).padStart(2, "0")}:00</span>)}
          </div>
          {DAYS.map((d) => (
            <div key={d} className={cx("relative border-l border-line", d === today && "bg-accent-soft")}>
              {[3, 6, 9, 12, 15, 18, 21].map((h) => <span key={h} className="absolute inset-x-0 h-px bg-line" style={{ top: `${(h / 24) * 100}%` }} />)}
              {blocks.filter((b) => b.day === d).map((b) => (
                b.point ? (
                  <Tooltip key={b.key} content={`${b.s.title} · ${b.s.time}`}>
                <div className={cx("absolute inset-x-1 flex -translate-y-1/2 items-center gap-1", !b.s.enabled && "opacity-disabled")} style={{ top: `${(b.top / 24) * 100}%` }}>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-ink" />
                    <span className="truncate text-2xs leading-none">{b.s.time} {b.s.title}</span>
                  </div>
                </Tooltip>
                ) : (
                  <Tooltip key={b.key} content={`${b.s.title} · ${b.s.time}–${b.s.end}`}>
                <div className={cx("absolute inset-x-1 overflow-hidden rounded-xs border border-line-2 bg-panel-3 px-1 py-0.5", !b.s.enabled && "hatch opacity-disabled")} style={{ top: `${(b.top / 24) * 100}%`, height: `${(b.h / 24) * 100}%` }}>
                    <span className="block truncate text-2xs font-medium leading-tight">{b.s.title}</span>
                    <span className="block truncate text-2xs leading-tight text-ink-3">{SYSTEM_BY_ID[b.s.system]?.short}</span>
                  </div>
                </Tooltip>
                )
              ))}
              {d === today && <span className="absolute inset-x-0 z-overlay h-0.5 bg-accent" style={{ top: `${(nowH / 24) * 100}%` }} />}
            </div>
          ))}
        </div>
      </div>
    </WsLayout>
  );
}
