"use client";
// Shared building blocks for system screens and workspaces.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { Alarm, BmsEvent, CEStep } from "@bms/shared";
import { isUnack, useAlarmList } from "@/data/alarms";
import { FLOOR_LABEL, ROOMS } from "@/data/building";
import { useCan } from "@/data/commands";
import { api } from "@/data/gateway";
import { ackAlarms, simNow, useLive } from "@/data/live";
import { clock } from "@/lib/format";
import { useView } from "@/state/view";
import { AlarmRow, AnalogBar as UiAnalogBar, Button, cx, DataTable, FilterChips as UiFilterChips, Kv as UiKv, Led as UiLed, Sparkline, StateChip as UiStateChip, Tooltip } from "@/ui";
import { Card, Empty, PageDots, rootPx, usePaged, useSize } from "@/ui/primitives";
import { WORKSPACES } from "./workspaces";


// ---------------------------------------------------------------- state colours (ISA-101)
// Normal states stay neutral; colour is reserved for abnormal conditions.
const TONE: Record<string, string> = {
  fire: "var(--p1)", alarm: "var(--p1)", outage: "var(--p1)", tripped: "var(--p1)",
  prealarm: "var(--p2)", alert: "var(--p2)", battery: "var(--p2)", "fire-stop": "var(--p2)", cranking: "var(--p2)",
  fault: "var(--p3)", supervisory: "var(--p3)",
  // HVAC plant: an exhaust fan's trip, an AHU without airflow or cooling, an isolation CAV box short of air
  trip: "var(--p3)", "no-flow": "var(--p2)", "no-cooling": "var(--p3)", "low-flow": "var(--p2)",
  offline: "var(--fault)", disconnected: "var(--fault)",
  live: "var(--accent)", message: "var(--accent)", sounding: "var(--p1)",
};
export const toneOf = (s: string | undefined | null): string | undefined => (s ? TONE[s] : undefined);
export const softOf = (c?: string) => (c ? `color-mix(in srgb, ${c} 14%, transparent)` : undefined);
/** the text-safe twin of a status colour (fills keep the vivid one): var(--p2) → var(--p2-text) */
export const textTone = (c?: string) => (c ? c.replace(/var\(--(p[1-4]|accent|fault|warm|cool|water)\)/, "var(--$1-text)") : undefined);

/** State chip (ISA-101 tones). Use StateChip from "@/ui" (`state`). */
export function StateChip({ s, label, className = "", blink }: { s: string; label?: string; className?: string; blink?: boolean }) {
  return <UiStateChip state={s} label={label} className={className} blink={blink} />;
}

/** Panel indicator lamp. Use Led from "@/ui" (`tone`). */
export function Led({ on, color = "var(--ink)", label, blink, size = 10 }: { on: boolean; color?: string; label: ReactNode; blink?: boolean; size?: number }) {
  return <UiLed on={on} color={color} label={label} blink={blink} px={size === 10 ? undefined : size} />;
}

/** Key/value row. Same as Kv from "@/ui". */
export function Kv({ label, children, className = "" }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <UiKv label={label} className={className}>
      {children}
    </UiKv>
  );
}

/** Horizontal analog bar with pre-alarm / alarm markers. Same as AnalogBar from "@/ui". */
export function AnalogBar(props: { value: number; max: number; pre?: number; alm?: number; unit?: string; decimals?: number }) {
  return <UiAnalogBar {...props} />;
}

/** Sparkline of a point's history that fills its container width. Use Sparkline from "@/ui" (`point`). */
export function FillSpark({ id, hours = 6, h = 44, color }: { id: string; hours?: number; h?: number; color?: string }) {
  return <Sparkline point={id} hours={hours} height={h} color={color} />;
}

// ---------------------------------------------------------------- workspace layout
/** Workspace body: main area plus an inspector rail; the rail's top slot hosts the 3D locator. */
export function WsLayout({ children, rail }: { children: ReactNode; rail?: ReactNode }) {
  const locator = useView((s) => s.locator);
  return (
    <div className="ws-body h-full min-h-0 gap-3 p-3">
      <div className="flex min-h-0 min-w-0 flex-col gap-3">{children}</div>
      <aside className="flex min-h-0 min-w-0 flex-col gap-3">
        <div className={locator ? "ws-locator-slot" : "ws-locator-slot is-off"} />
        <div className="flex min-h-0 flex-1 flex-col">{rail}</div>
      </aside>
    </div>
  );
}

/** Buttons that open a system's workspaces (used on home panels). */
export function WsLaunch({ group }: { group: string }) {
  const list = WORKSPACES[group] ?? [];
  return (
    <div className="flex flex-wrap gap-1.5">
      {list.map((w) => (
        <Button key={w.id} icon={w.icon} onClick={() => useView.getState().openWorkspace(w.id)}>
          {w.label}
        </Button>
      ))}
    </div>
  );
}
export const openWs = (id: string) => () => useView.getState().openWorkspace(id);

// ---------------------------------------------------------------- paging
export interface Col<T> { key: string; label: ReactNode; w: string; render: (r: T) => ReactNode; className?: string }

/** Fixed-height table that pages instead of scrolling. Use DataTable from "@/ui" (`columns`, `onSelect`). */
export function PagedTable<T>({ label, rows, cols, rowKey, onRow, selected, rowRem = 2.25, empty = "No records", footer, dense }: { label: string; rows: T[]; cols: Col<T>[]; rowKey: (r: T) => string; onRow?: (r: T) => void; selected?: string | null; rowRem?: number; empty?: ReactNode; footer?: ReactNode; dense?: boolean }) {
  return (
    <DataTable
      label={label}
      rows={rows}
      rowKey={rowKey}
      columns={cols.map((c) => ({ key: c.key, label: c.label, width: c.w, render: c.render, className: c.className }))}
      onSelect={onRow}
      selected={selected}
      rowRem={rowRem === 2.25 ? undefined : rowRem}
      empty={empty}
      footer={footer}
      dense={dense}
    />
  );
}

/** Tile grid that pages: as many fixed-size tiles as fit. */
export function useGridPaged<T>(items: T[], tileWRem: number, tileHRem: number, gapRem = 0.5) {
  const [ref, size] = useSize<HTMLDivElement>();
  const [page, setPage] = useState(0);
  const px = rootPx();
  const cols = Math.max(1, Math.floor((size.w + gapRem * px) / ((tileWRem + gapRem) * px)));
  const rows = Math.max(1, Math.floor((size.h + gapRem * px) / ((tileHRem + gapRem) * px)));
  const per = cols * rows;
  const pages = Math.max(1, Math.ceil(items.length / per));
  const p = Math.min(page, pages - 1);
  useEffect(() => { if (page !== p) setPage(p); }, [p, page]);
  const slice = useMemo(() => items.slice(p * per, p * per + per), [items, p, per]);
  const style: CSSProperties = { display: "grid", gap: `${gapRem}rem`, gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gridAutoRows: `${tileHRem}rem`, alignContent: "start" };
  return { ref, slice, page: p, pages, setPage, cols, rows, per, style, ready: size.h > 0 };
}

// ---------------------------------------------------------------- data
/** GET a gateway endpoint (optionally refreshing). Pass a stable path (memoise timestamps). */
export function useApi<T>(path: string | null, refreshMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    const load = () => {
      setLoading(true);
      api<T>(path)
        .then((d) => { if (alive) { setData(d); setError(null); } })
        .catch((e: Error) => { if (alive) setError(e.message); })
        .finally(() => { if (alive) setLoading(false); });
    };
    load();
    const i = refreshMs ? setInterval(load, refreshMs) : undefined;
    return () => { alive = false; if (i) clearInterval(i); };
  }, [path, refreshMs, n]);
  return { data, error, loading, reload: () => setN((x) => x + 1) };
}

/** A value that changes every `ms` (to re-derive memoised time windows). */
export function useTick(ms: number) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const i = setInterval(() => setT((x) => x + 1), ms);
    return () => clearInterval(i);
  }, [ms]);
  return t;
}

/** Rail card with a title (inspector). */
export function RailCard({ title, right, children, className = "" }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card title={title} right={right} className={`h-full ${className}`} bodyClass="flex flex-col gap-2">
      {children}
    </Card>
  );
}

// ---------------------------------------------------------------- alarms & events
/** Paged alarm list card for a system (right panel). Rows locate the device in 3D. */
export function AlarmCard({ title, filter, empty = "No active alarms", onExpand, className }: { title: string; filter: (a: Alarm) => boolean; empty?: string; onExpand?: () => void; className?: string }) {
  const list = useAlarmList(filter);
  const reg = useLive((s) => s.registry);
  const canAck = useCan("ack");
  const pg = usePaged(list, 2.5, 0);
  const unack = list.filter(isUnack);
  return (
    <Card
      title={`${title} · ${list.length}`}
      onExpand={onExpand ?? (() => useView.getState().setTool("alarms"))}
      bodyClass="flex flex-col"
      minRows={2}
      className={className}
      right={
        canAck && unack.length > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => ackAlarms(pg.slice.filter(isUnack).map((a) => a.id))}>
            Ack page ({pg.slice.filter(isUnack).length})
          </Button>
        ) : undefined
      }
    >
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!list.length ? (
          <Empty>{empty}</Empty>
        ) : (
          pg.slice.map((a) => {
            const d = reg?.deviceById.get(a.device);
            return <AlarmRow key={a.id} alarm={a} stacked className="h-10" place={`${d?.tag ?? a.device} · ${a.room ? ROOMS.get(a.room)?.room.name : FLOOR_LABEL[a.floor]}`} now={simNow()} onOpen={d ? () => useView.getState().selectDevice(d.id, d.floor, d.room) : undefined} />;
          })
        )}
      </div>
      <PageDots page={pg.page} pages={pg.pages} setPage={pg.setPage} />
    </Card>
  );
}

/** Paged list of recent events (from the live journal). */
export function EventsPaged({ filter, rowRem = 2.1 }: { filter?: (e: BmsEvent) => boolean; rowRem?: number }) {
  const events = useLive((s) => s.events);
  const list = useMemo(() => (filter ? events.filter(filter) : events), [events, filter]);
  const pg = usePaged(list, rowRem, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!list.length ? <Empty>No events yet</Empty> : pg.slice.map((e) => (
          <div key={e.id} className="flex items-center gap-2 border-b border-line text-2xs" style={{ height: `${rowRem}rem` }}>
            <span className="num w-11 shrink-0 text-ink-3">{clock(e.t, false)}</span>
            <span className="micro w-[max(4.5rem,72px)] shrink-0 truncate text-2xs">{e.kind}</span>
            <span className="min-w-0 flex-1 truncate">{e.text}</span>
            {e.user && <span className="max-w-24 shrink-0 truncate text-ink-3">{e.user}</span>}
          </div>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} setPage={pg.setPage} />
    </div>
  );
}

/** Compact step progress (cause & effect). */
export function StepDots({ steps }: { steps: CEStep[] }) {
  return (
    <div className="mt-2 flex gap-1">
      {steps.map((s) => (
        <Tooltip key={s.id} content={`${s.label}: ${s.status}`}>
          <span className={cx("h-1.5 flex-1 rounded-full", s.status === "done" ? "bg-ink" : s.status === "failed" ? "bg-p1" : "bg-line-2", s.status === "skipped" && "hatch")} />
        </Tooltip>
      ))}
    </div>
  );
}

/** Filter chips (single choice) with counts. Use FilterChips from "@/ui" (`options: { value, label, count }`). */
export function FilterChips<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: ReactNode; n?: number }[]; onChange: (v: T) => void }) {
  return <UiFilterChips<T> value={value} options={options.map((o) => ({ value: o.v, label: o.label, count: o.n }))} onChange={onChange} />;
}
