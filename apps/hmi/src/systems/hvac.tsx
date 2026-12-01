"use client";
// HVAC from the tender drawings: five DX air handling units with their condensing units on the roof, split ACs in the
// technical rooms, exhaust fans and the isolation rooms' CAV boxes. Home cards, room and device pages, and the HVAC
// views (the AHU 3D view lives in ./ahu3d).
import { Box, ClipboardList, Crosshair, Droplet, Fan, Power, Snowflake, Sun } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { DeviceDef, Registry, Scalar } from "@bms/shared";
import { ahuServing, CLINICAL_BANDS, clinicalBand } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { deviceAction, useCan, writePoint } from "@/data/commands";
import { simNow, useLive } from "@/data/live";
import { tags, useStr, useTag, useTagVersion } from "@/data/tags";
import { fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { chartTheme, EChart } from "@/ui/EChart";
import { EventsPaged, openWs, RailCard, toneOf, useApi, useGridPaged, useTick, WsLaunch, WsLayout } from "./kit";
import { ClinicalCard, ClinicalDevice, ClinicalStrip } from "./clinical";
import { raiseWo } from "./tools/workorders";
import { RoomOverview } from "./overview";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, roomSub, Section } from "./shared";
import { AnalogBar, Button, Card, type Column, cx, DataTable, EmptyState, FilterChips, IconButton, Kv, Led, LinkButton, ListRow, Notice, PageDots, PowerButton, PriorityMark, PriorityMark as UiPriorityMark, SegmentedControl, Sparkline, Stat, StateChip, Stepper, Switch, textClass, Tile, toneOfColor, Tooltip, usePaged } from "@/ui";

type TileTone = "p1" | "p2" | "p3" | "p4" | "fault";

// ---------------------------------------------------------------- helpers
export type AhuMeta = { area: string; cfm: number; fanKw: number; coolKw: number; heater?: boolean; heaterKw?: number; feeder: string; cus: string[]; rooms: string[]; zones: string[]; size: [number, number, number]; axis: "x" | "y" };
type EfMeta = { area: string; cfm: number; type: "inline" | "axial"; serves: string[]; isolation?: boolean; interlock?: string };
type SplitMeta = { area: string; capacity: number; critical: boolean };
type CavMeta = { area: string; cfm: number; ahu: string };
type CuMeta = { ahu: string; standby: boolean; coolKw: number };
export const metaOf = <T,>(d?: DeviceDef) => (d?.meta ?? {}) as T;
export const hvacOf = (reg: Registry | null, kind: string) => (reg?.devicesBySystem.get("hvac") ?? []).filter((d) => d.kind === kind);
const st = (d: DeviceDef) => tags.str(`${d.id}.status`);
const roomName = (id?: string) => ROOMS.get(id ?? "")?.room.name ?? id ?? "";
const select = (d: DeviceDef) => useView.getState().selectDevice(d.id, d.floor, d.room);
const MODE_ICON: Record<string, ReactNode> = { cool: <Snowflake className="ic" />, heat: <Sun className="ic" />, fan: <Fan className="ic" />, dry: <Droplet className="ic" />, auto: <span className="text-2xs font-bold">A</span> };
const MODES = ["cool", "heat", "fan", "dry", "auto"];
const FANS = ["auto", "low", "med", "high"];

/** open the AHU 3D view on this AHU (selecting it keeps the context panel on the same unit) */
export function openAhu3d(d: DeviceDef) {
  select(d);
  useView.getState().openWorkspace("hvac.ahu");
}
/** what is wrong with an AHU, in a few words, beyond its status */
export function ahuFlags(d: DeviceDef): string[] {
  const m = metaOf<AhuMeta>(d);
  const out: string[] = [];
  if (tags.str(`${d.id}.flow`) === "no-flow") out.push("no airflow");
  if (tags.str(`${d.id}.cool`) === "no-cooling") out.push("no cooling");
  if ((m.cus ?? []).some((c) => tags.str(`${c}.status`) === "fault")) out.push("CU fault");
  if (tags.num(`${d.id}.g4`) >= 150) out.push("G4 dirty");
  if (tags.num(`${d.id}.f9`) >= 250) out.push("F9 dirty");
  return out;
}
const abnormal = (d: DeviceDef) => {
  const s = st(d);
  if (["fault", "offline", "trip", "fire-stop", "low-flow"].includes(s)) return true;
  return d.kind === "ahu" ? ahuFlags(d).length > 0 : d.kind === "ef" ? tags.str(`${d.id}.flow`) === "no-flow" : false;
};

export function hvacGroup(ids: string[], key: string, value: Scalar, label: string) {
  return deviceAction(undefined, "group", { system: "hvac", devices: ids, key, value }, label);
}
const fansAll = (on: boolean) =>
  deviceAction(undefined, "fansAll", { system: "hvac", on }, on ? "Exhaust fans · start all" : "Exhaust fans · stop all", on ? {} : { sbo: true, confirmText: "Stop every exhaust fan.\nToilets, dirty utilities and plant rooms lose their extract, and the isolation rooms go positive within a minute." });

/** most common value of a point across units */
function majority(ids: string[], key: string): string {
  const m = new Map<string, number>();
  for (const id of ids) { const v = tags.str(`${id}.${key}`); m.set(v, (m.get(v) ?? 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

// ---------------------------------------------------------------- controls
function Ctl({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="micro w-16 shrink-0">{label}</span>
      <div className="min-w-0 overflow-hidden">{children}</div>
    </div>
  );
}

/** Split AC control. One unit binds directly to its points; several use group commands. */
export function SplitControls({ ids }: { ids: string[] }) {
  const canOp = useCan("operate");
  useTagVersion(600);
  const [sp, setSp] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (ids.length === 1) {
    const id = ids[0];
    return (
      <div className="flex flex-none flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <PowerButton point={`${id}.on`} />
          <Stepper label="Set point" decimals={1} max={30} min={16} unit="°C" step={0.5} point={[`${id}.sp`]} />
        </div>
        <Ctl label="Mode"><SegmentedControl point={`${id}.mode`} labels={{ cool: "Cool", heat: "Heat", fan: "Fan", dry: "Dry", auto: "Auto" }} /></Ctl>
        <Ctl label="Fan"><SegmentedControl point={`${id}.fan`} labels={{ auto: "Auto", low: "Low", med: "Med", high: "High" }} /></Ctl>
      </div>
    );
  }
  const n = ids.length;
  const on = ids.filter((id) => tags.bool(`${id}.on`)).length;
  const spNow = ids.length ? tags.num(`${ids[0]}.sp`, 24) : 24;
  const cur = sp ?? spNow;
  const setTo = (nv: number) => {
    setSp(nv);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void hvacGroup(ids, "sp", nv, `Set point → ${nv} °C (${n} units)`).then(() => setSp(null)); }, 700);
  };
  return (
    <div className="flex flex-none flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1.5">
          <Button icon={Power} disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => hvacGroup(ids, "on", true, `${n} units ON`)}>
            On
          </Button>
          <Button disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => hvacGroup(ids, "on", false, `${n} units OFF`)}>
            Off
          </Button>
        </div>
        <span className="num text-xs text-ink-3">{on}/{n} on</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="micro">Set point</span>
        <Stepper label="Set point" value={cur} onChange={setTo} min={16} max={30} step={0.5} decimals={1} pending={sp !== null} disabled={!canOp} reason="Your role cannot operate the plant" />
      </div>
      <Ctl label="Mode"><SegmentedControl label="Mode" value={majority(ids, "mode")} disabled={!canOp} options={MODES.map((m) => ({ value: m, label: m }))} onChange={(v) => hvacGroup(ids, "mode", v, `Mode → ${v} (${n} units)`)} /></Ctl>
      <Ctl label="Fan"><SegmentedControl label="Fan speed" value={majority(ids, "fan")} disabled={!canOp} options={FANS.map((m) => ({ value: m, label: m }))} onChange={(v) => hvacGroup(ids, "fan", v, `Fan → ${v} (${n} units)`)} /></Ctl>
    </div>
  );
}

// ---------------------------------------------------------------- right panel
/** items in rows of n, so a tile grid can page by row */
const rowsOf = <T,>(items: T[], n: number): T[][] => Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, i * n + n));

// The AHU, split and fan cards size to their content and page only when their column is short: each list renders
// usePaged's `reserve` (the rows it is not showing) below its slice, so it keeps asking for its full height.
function AhuCard() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const pg = usePaged(hvacOf(reg, "ahu"), 2.25);
  return (
    <Card title="Air handling units" fit onExpand={openWs("hvac.ahu")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1 overflow-hidden">
        {pg.slice.map((d) => {
          const fl = ahuFlags(d);
          return (
            <ListRow key={d.id} className="gap-1.5 pr-0">
              <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start" onClick={() => select(d)}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="w-[max(3.9rem,56px)] shrink-0 whitespace-nowrap font-semibold">{d.tag}</span>
                  <span className="num min-w-0 flex-1 truncate font-normal text-ink-3">
                    SA {fmt(tags.num(`${d.id}.sat`), 1)}° · RA {fmt(tags.num(`${d.id}.rat`), 1)}°{fl.length ? <span className="text-p3-text"> · {fl.join(", ")}</span> : null}
                  </span>
                </span>
              </Button>
              <StateChip state={st(d)} />
              <IconButton icon={Box} size="sm" label={`Open ${d.tag} in 3D`} onClick={() => openAhu3d(d)} />
            </ListRow>
          );
        })}
        <div aria-hidden style={{ height: pg.reserve }} />
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

function SplitCard() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const pg = usePaged(rowsOf(hvacOf(reg, "split"), 4), 2.75);
  return (
    <Card title={`Split ACs · technical rooms`} fit onExpand={openWs("hvac.smart")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1 overflow-hidden">
        {pg.slice.map((row) => (
          <div key={row[0].id} className="grid grid-cols-4 gap-1 pb-1">
            {row.map((d) => {
              const s = st(d), rt = tags.num(`${d.id}.rt`, NaN);
              const c = toneOf(s) ?? (rt > 27 ? "var(--p2)" : undefined);
              return (
                <Tooltip key={d.id} content={`${d.tag} · ${metaOf<SplitMeta>(d).area} · ${s}`}>
                  <Tile onClick={() => select(d)} tone={toneOfColor(c) as TileTone | undefined} tint className="flex h-10 min-w-0 flex-col justify-center">
                    <span className="truncate text-2xs font-semibold">{d.tag}</span>
                    <span className={cx("num truncate text-2xs", textClass(c))}>{s === "offline" || s === "fault" ? s.toUpperCase() : `${fmt(rt, 1)}°`}</span>
                  </Tile>
                </Tooltip>
              );
            })}
          </div>
        ))}
        <div aria-hidden style={{ height: pg.reserve }} />
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

function FansCard() {
  const reg = useLive((s) => s.registry);
  const canSup = useCan("supervise");
  useTagVersion(1000);
  const list = hvacOf(reg, "ef");
  const running = list.filter((d) => st(d) === "run").length;
  const tripped = list.filter((d) => st(d) === "trip").length;
  const pg = usePaged(rowsOf(list, 5), 1.6);
  return (
    <Card title={`Exhaust fans · ${running}/${list.length} running`} fit actions={tripped ? <span className="micro text-p3-text">{tripped} tripped</span> : undefined} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1 overflow-hidden">
        {pg.slice.map((row) => (
          <div key={row[0].id} className="grid grid-cols-5 gap-x-2 pb-1">
            {row.map((d) => {
              const s = st(d);
              return (
                <Button key={d.id} variant="ghost" size="sm" className="min-w-0 justify-start min-h-0 px-0 py-0.5 comfortable:!min-h-control-touch" hint={`${d.tag} · ${metaOf<EfMeta>(d).area} · ${s}`} onClick={() => select(d)}>
                  <Led on={s === "run" || s === "trip"} color={s === "trip" ? "var(--p3)" : "var(--ink)"} label={d.tag} px={8} />
                </Button>
              );
            })}
          </div>
        ))}
        <div aria-hidden style={{ height: pg.reserve }} />
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
      <div className="mt-2 flex gap-1.5">
        <Button className="flex-1" icon={Power} disabled={!canSup} reason="Supervisor only" onClick={() => fansAll(true)}>
          Start all
        </Button>
        <Button className="flex-1" disabled={!canSup} reason="Supervisor only" hint="Select-before-operate" onClick={() => fansAll(false)}>
          Stop all
        </Button>
      </div>
    </Card>
  );
}

interface Finding { type: string; device: string; tag: string; room: string; detail: string; priority: number }
const IDA_TYPES: { type: string; info: string }[] = [
  { type: "Abnormal environment", info: "Return air (AHU) or room temperature (split AC) has stayed 2–3 °C or more from set point for over 20 minutes." },
  { type: "Abnormal running", info: "An AHU's coil is not cooling (supply air far above its target), or a split AC reports an error code." },
  { type: "Filter loading", info: "An AHU filter is close to its change point: plan the change before it alarms." },
  { type: "Abnormal set temperature", info: "Set point outside the recommended band (AHU 19–27 °C, split AC 18–28 °C)." },
  { type: "Sudden change in temperature", info: "A technical room moved more than 2 °C in a short window: door left open, a heat load or a sensor problem." },
  { type: "Frequent start", info: "A split AC starts six or more times an hour: short-cycling wears the compressor." },
  { type: "Inefficient running", info: "A split AC has run over 2 hours without reaching set point: check capacity, filters and refrigerant." },
];

function IdaCard({ className }: { className?: string }) {
  const { data } = useApi<Finding[]>("/api/hvac/ida", 15_000);
  const list = useMemo(() => (data ?? []).slice().sort((a, b) => a.priority - b.priority), [data]);
  const pg = usePaged(list, 2.4, 0);
  const reg = useLive((s) => s.registry);
  return (
    <Card title={`Insights · ${list.length}`} className={className} minRows={1} onExpand={openWs("hvac.ida")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!list.length ? <EmptyState variant="text">No abnormal patterns detected</EmptyState> : pg.slice.map((f, i) => (
          <ListRow key={f.device + f.type + i} className="h-10" onClick={() => { const d = reg?.deviceById.get(f.device); if (d) select(d); }}>
            <UiPriorityMark priority={f.priority as 1 | 2 | 3 | 4} size="sm" />
            <span className="min-w-0 flex-1"><span className="block truncate">{f.type}</span><span className="block truncate text-2xs text-ink-3">{f.tag} · {f.room}</span></span>
          </ListRow>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

export function HvacCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <AhuCard />
      <ClinicalCard className="grow-13 basis-0" />
      <SplitCard />
      <FansCard />
      <IdaCard className="grow-10 basis-0" />
    </div>
  );
}

// ---------------------------------------------------------------- left panel
const ACP = [
  { id: "RF.LV.EN.EMF07", label: "ACP-01 · AHU-01, GF fans" },
  { id: "RF.LV.EN.EMF08", label: "ACP-02 · AHU-02/03, FF fans" },
  { id: "RF.LV.EN.EMF09", label: "ACP-03 · AHU-04/05, roof fans" },
];

export function HvacHome() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1200);
  const ahus = hvacOf(reg, "ahu");
  const hvacKw = ACP.reduce((a, m) => a + tags.num(`${m.id}.kw`), 0);
  const wx = "RF.ROOF.ST.WX01";
  const counts = `${ahus.length} AHU · ${hvacOf(reg, "cu").length} condensing · ${hvacOf(reg, "split").length} split AC · ${hvacOf(reg, "ef").length} exhaust fans`;
  return (
    <ContextShell back={false} micro="DDC controllers · Modbus / BACnet" title="HVAC" sub={`${counts} · ${fmt(hvacKw, 0)} kW on the AC panels`}>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Outdoor">{fmt(tags.num(`${wx}.temp`), 1)}<span className="text-xs text-ink-3"> °C</span></Stat>
        <Stat label="Humidity">{fmt(tags.num(`${wx}.rh`), 0)}<span className="text-xs text-ink-3"> %</span></Stat>
        <Stat label="AQI">{fmt(tags.num(`${wx}.aqi`), 0)}</Stat>
      </div>
      <Section title="Air handling units · return air">
        {ahus.map((d) => (
          <ListRow key={d.id} onClick={() => select(d)}>
            <span className="w-[max(3.9rem,56px)] shrink-0 font-semibold">{d.tag}</span>
            <span className="min-w-0 flex-1 truncate text-ink-3">{metaOf<AhuMeta>(d).area}</span>
            <span className="num shrink-0 text-ink-2">{fmt(tags.num(`${d.id}.rat`), 1)} °C</span>
            <StateChip state={st(d)} />
          </ListRow>
        ))}
      </Section>
      <Section title="Workspaces"><WsLaunch group="hvac" /></Section>
      <Section title="HVAC events" grow><EventsPaged filter={(e) => e.system === "hvac"} /></Section>
    </ContextShell>
  );
}

/** the AHU that supplies a room, in one row */
function ServedBy({ ahu }: { ahu: DeviceDef }) {
  const m = metaOf<AhuMeta>(ahu);
  const fl = ahuFlags(ahu);
  return (
    <Tile className="flex flex-none items-center gap-2 text-xs">
      <Fan className="shrink-0 text-ink-3 ic" />
      <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start text-left" onClick={() => select(ahu)}>
        <span className="block min-w-0">
          <span className="block truncate font-normal">Supplied by <b>{ahu.tag}</b> · {m.area}</span>
          <span className="num block truncate font-normal text-ink-3">SA {fmt(tags.num(`${ahu.id}.sat`), 1)} °C · RA {fmt(tags.num(`${ahu.id}.rat`), 1)} °C · set {fmt(tags.num(`${ahu.id}.sp`), 1)}{fl.length ? ` · ${fl.join(", ")}` : ""}</span>
        </span>
      </Button>
      <StateChip state={st(ahu)} />
      <IconButton icon={Box} size="sm" label={`Open ${ahu.tag} in 3D`} onClick={() => openAhu3d(ahu)} />
    </Tile>
  );
}

function EfRow({ d }: { d: DeviceDef }) {
  const s = st(d);
  return (
    <ListRow onClick={() => select(d)}>
      <span className="w-[max(3.4rem,48px)] shrink-0 font-medium">{d.tag}</span>
      <span className="min-w-0 flex-1 truncate text-ink-3">{metaOf<EfMeta>(d).area}</span>
      <StateChip state={s} />
    </ListRow>
  );
}

export function HvacRoom({ id }: { id: string }) {
  const r = ROOMS.get(id);
  const reg = useLive((s) => s.registry);
  useTagVersion(800);
  const devs = reg?.devicesByRoom.get(id) ?? [];
  const split = devs.find((d) => d.kind === "split");
  const cav = devs.find((d) => d.kind === "cav");
  const env = devs.find((d) => d.kind === "env");
  const ahuDef = ahuServing(id);
  const ahu = ahuDef ? reg?.deviceById.get(ahuDef.id) : undefined;
  const efs = hvacOf(reg, "ef").filter((d) => metaOf<EfMeta>(d).serves?.includes(id));
  if (!r || (!split && !ahu && !cav && !efs.length && !env)) return <RoomOverview id={id} />;
  // the room's temperature: its own clinical sensor, its split AC or CAV box, or else its AHU's return air (the zone)
  const band = env ? CLINICAL_BANDS[clinicalBand(id) ?? "patient"] : undefined;
  const src = env ? { id: `${env.id}.temp`, label: "Room · clinical sensor" } : split ? { id: `${split.id}.rt`, label: "Room · split AC" } : cav ? { id: `${cav.id}.rt`, label: "Room · CAV box" } : ahu ? { id: `${ahu.id}.rat`, label: `Zone return air · ${ahu.tag}` } : undefined;
  const rt = src ? tags.num(src.id, NaN) : NaN;
  const sp = split ? tags.num(`${split.id}.sp`, 24) : cav ? tags.num(`${cav.id}.sp`, 23) : ahu ? tags.num(`${ahu.id}.sp`, 24) : NaN;
  const tone = band ? (rt > band.temp[1] ? "var(--p2-text)" : rt < band.temp[0] ? "var(--p3-text)" : undefined) : Math.abs(rt - sp) > 3 ? "var(--p2-text)" : undefined;
  return (
    <ContextShell micro={`HVAC · zone ${r.room.zone}`} title={r.room.name} sub={roomSub(id)}>
      {src && (
        <div className="flex flex-none items-end justify-between">
          <div>
            <div className="micro">{src.label}</div>
            <div className={cx("big num text-display-xl", textClass(tone))}>{Number.isNaN(rt) ? "--" : rt.toFixed(1)}<span className="text-lg text-ink-3">°C</span></div>
          </div>
          {!Number.isNaN(sp) && <div className="text-right text-xs text-ink-3">set {sp.toFixed(1)} °C{band ? <><br />band {band.temp[0]}–{band.temp[1]} °C</> : null}</div>}
        </div>
      )}
      <ClinicalStrip room={id} />
      {ahu && <ServedBy ahu={ahu} />}
      {split && <SplitControls ids={[split.id]} />}
      {cav && (
        <Tile className="flex flex-none items-center justify-between gap-2 text-xs">
          <Button variant="ghost" size="sm" className="min-w-0 justify-start text-left" onClick={() => select(cav)}>
            <span className="block min-w-0">
              <span className="block truncate font-medium">{cav.tag} · supply {fmt(tags.num(`${cav.id}.flow`), 0)} %</span>
              <span className="block truncate font-normal text-ink-3">reheat {fmt(tags.num(`${cav.id}.reheat`), 0)} % · from {reg?.deviceById.get(metaOf<CavMeta>(cav).ahu)?.tag ?? "AHU"}</span>
            </span>
          </Button>
          <Stepper label="Set point" decimals={1} unit="°C" step={0.5} size="sm" point={[`${cav.id}.sp`]} min={20} max={26} />
        </Tile>
      )}
      {efs.length > 0 && <Section title={`Exhaust · ${efs.length}`}>{efs.map((d) => <EfRow key={d.id} d={d} />)}</Section>}
      {src && <Section title="Temperature · 6 h"><Sparkline point={src.id} hours={6} height={38} /></Section>}
      <Section title="Alarms" grow><AlarmMiniList filter={(a) => (a.room === id && a.system === "hvac") || (ahu ? a.device === ahu.id : false)} max={2} /></Section>
    </ContextShell>
  );
}

// ---------------------------------------------------------------- device faceplates
function AhuFace({ d }: { d: DeviceDef }) {
  const m = metaOf<AhuMeta>(d);
  const reg = useLive((s) => s.registry);
  const s = useStr(`${d.id}.status`);
  useTagVersion(1000);
  const flow = tags.str(`${d.id}.flow`), cool = tags.str(`${d.id}.cool`);
  return (
    <ContextShell micro={`Air handling unit · ${m.cfm?.toLocaleString()} CFM · DX${m.heater ? " + heater" : ""}`} title={d.tag} sub={m.area} right={<StateChip state={s} />}>
      <div className="flex flex-none items-center gap-2">
        <div className="flex flex-1 items-center justify-between rounded-sm border border-line p-2">
          <span className="text-xs">Start / stop <span className="text-ink-3">(supervisor)</span></span>
          <Switch point={`${d.id}.on`} />
        </div>
        <Button icon={Box} hint="Open the AHU in 3D" onClick={() => openAhu3d(d)}>
          3D
        </Button>
      </div>
      {s === "fire-stop" && <Notice tone="p2">Stopped by the fire interlock: every AHU and exhaust fan stops on a fire alarm. It restarts after the fire panel is reset.</Notice>}
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Supply air" sub={`${fmt(tags.num(`${d.id}.sah`), 0)} % RH`}>{fmt(tags.num(`${d.id}.sat`), 1)}<span className="text-xs text-ink-3">°C</span></Stat>
        <Stat label="Return air" sub={`${fmt(tags.num(`${d.id}.rah`), 0)} % RH`}>{fmt(tags.num(`${d.id}.rat`), 1)}<span className="text-xs text-ink-3">°C</span></Stat>
        <Stat label="Fan" sub={`${fmt(tags.num(`${d.id}.pr`), 0)} Pa`}>{fmt(tags.num(`${d.id}.fan`), 0)}<span className="text-xs text-ink-3">%</span></Stat>
      </div>
      <div className="flex flex-none items-center justify-between">
        <span className="micro">Return air set point</span>
        <Stepper label="Set point" decimals={1} unit="°C" step={0.5} size="sm" point={[`${d.id}.sp`]} min={18} max={28} />
      </div>
      <Section title="Filters · pressure drop">
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-2xs">
          <span className="micro">G4</span><AnalogBar value={tags.num(`${d.id}.g4`)} max={200} alm={150} unit="Pa" decimals={0} />
          <span className="micro">F9</span><AnalogBar value={tags.num(`${d.id}.f9`)} max={320} alm={250} unit="Pa" decimals={0} />
        </div>
      </Section>
      <Section title="Air and cooling">
        <Kv label="Airflow · fresh-air damper"><span className={textClass(toneOf(flow))}>{flow}</span> · {fmt(tags.num(`${d.id}.damper`), 0)} %</Kv>
        <Kv label="DX coil"><span className={textClass(toneOf(cool))}>{cool}</span> · {fmt(tags.num(`${d.id}.coil`), 0)} %</Kv>
        {(m.cus ?? []).map((id) => {
          const cu = reg?.deviceById.get(id);
          const cs = tags.str(`${id}.status`);
          return <Kv key={id} label={<LinkButton onClick={() => cu && select(cu)}>{cu?.tag ?? id}{metaOf<CuMeta>(cu).standby ? " (standby)" : ""}</LinkButton>}><span className={textClass(toneOf(cs))}>{cs}</span> · {fmt(tags.num(`${id}.kw`), 1)} kW</Kv>;
        })}
        {m.heater && <Kv label="Electric heater">{fmt(tags.num(`${d.id}.heater`), 0)} % of {m.heaterKw} kW</Kv>}
      </Section>
      <Section title="Supply air · 6 h"><Sparkline point={`${d.id}.sat`} hours={6} height={32} /></Section>
      <Section title="Alarms" grow><AlarmMiniList filter={(a) => a.device === d.id || (m.cus ?? []).includes(a.device)} max={2} /></Section>
    </ContextShell>
  );
}

function CuFace({ d }: { d: DeviceDef }) {
  const m = metaOf<CuMeta>(d);
  const reg = useLive((s) => s.registry);
  const s = useStr(`${d.id}.status`);
  useTagVersion(1000);
  const ahu = reg?.deviceById.get(m.ahu);
  return (
    <ContextShell micro={`Condensing unit · air-cooled · ${m.coolKw} kW${m.standby ? " · standby" : ""}`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<StateChip state={s} />}>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Compressor">{fmt(tags.num(`${d.id}.cap`), 0)}<span className="text-xs text-ink-3">%</span></Stat>
        <Stat label="Power">{fmt(tags.num(`${d.id}.kw`), 1)}<span className="text-xs text-ink-3"> kW</span></Stat>
        <Stat label="Air on coil">{fmt(tags.num(`${d.id}.ambient`), 1)}<span className="text-xs text-ink-3">°C</span></Stat>
      </div>
      {ahu && <ServedBy ahu={ahu} />}
      <Section title="Power · 6 h"><Sparkline point={`${d.id}.kw`} hours={6} height={36} /></Section>
      <Section title="Unit">
        <Kv label="Serves">{ahu?.tag ?? m.ahu} DX coil{m.standby ? " (takes over when the duty unit fails)" : ""}</Kv>
        <Kv label="Compressor hours">{fmt(tags.num(`${d.id}.hours`), 0)} h</Kv>
      </Section>
      <Section title="Alarms" grow><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

function SplitFace({ d }: { d: DeviceDef }) {
  const m = metaOf<SplitMeta>(d);
  const s = useStr(`${d.id}.status`);
  const [rt, q] = useTag(`${d.id}.rt`);
  const err = useStr(`${d.id}.err`);
  return (
    <ContextShell micro={`Split AC · wall-mounted · ${m.capacity} kW`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <div className="flex flex-none items-end justify-between gap-2">
        <div>
          <div className="micro">{m.area}</div>
          <div className={`big num text-display-lg ${q === "stale" ? "q-stale" : ""}`}>{typeof rt === "number" ? rt.toFixed(1) : "--"}<span className="text-base text-ink-3">°C</span></div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <StateChip state={s} />
          {err && <span className="num text-2xs text-p3-text">{err}</span>}
        </div>
      </div>
      {s === "offline" ? <div className="text-xs text-ink-3">The unit is not responding: controls are unavailable.</div> : <SplitControls ids={[d.id]} />}
      <Section title="Room temperature · 6 h"><Sparkline point={`${d.id}.rt`} hours={6} height={38} /></Section>
      <Section title="Unit">
        <Kv label="Power · energy">{fmt(tags.num(`${d.id}.kw`), 2)} kW · {fmt(tags.num(`${d.id}.kwh`), 0)} kWh</Kv>
        <Kv label="Running hours">{fmt(tags.num(`${d.id}.hours`), 0)} h</Kv>
      </Section>
      <Section title="Alarms" grow><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

function EfFace({ d }: { d: DeviceDef }) {
  const m = metaOf<EfMeta>(d);
  const reg = useLive((s) => s.registry);
  const s = useStr(`${d.id}.status`);
  const flow = useStr(`${d.id}.flow`);
  const inter = m.interlock ? reg?.deviceById.get(m.interlock) : undefined;
  return (
    <ContextShell micro={`Exhaust fan · ${m.type === "axial" ? "wall axial" : "inline centrifugal"} · ${m.cfm} CFM`} title={d.tag} sub={m.area} right={<StateChip state={s} />}>
      <div className="flex flex-none items-center justify-between rounded-sm border border-line p-2">
        <span className="text-xs">Start / stop</span>
        <Switch point={`${d.id}.on`} />
      </div>
      {s === "trip" && <Notice tone="p3">Tripped on overload: reset it at its starter once the cause is found.</Notice>}
      <Section title="Fan">
        <Kv label="Airflow (ΔP switch)"><span className={textClass(toneOf(flow))}>{flow}</span></Kv>
        <Kv label="Extracts from">{(m.serves ?? []).map(roomName).join(", ")}</Kv>
        {inter && <Kv label="Interlock">runs only while {inter.tag} runs</Kv>}
        <Kv label="Running hours">{fmt(tags.num(`${d.id}.hours`), 0)} h</Kv>
      </Section>
      <Section title="Alarms" grow><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

function CavFace({ d }: { d: DeviceDef }) {
  const m = metaOf<CavMeta>(d);
  const reg = useLive((s) => s.registry);
  const s = useStr(`${d.id}.status`);
  useTagVersion(1000);
  const ahu = reg?.deviceById.get(m.ahu);
  return (
    <ContextShell micro={`CAV box with reheat · ${m.cfm} CFM`} title={d.tag} sub={m.area} right={<StateChip state={s} />}>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Supply">{fmt(tags.num(`${d.id}.flow`), 0)}<span className="text-xs text-ink-3">%</span></Stat>
        <Stat label="Reheat">{fmt(tags.num(`${d.id}.reheat`), 0)}<span className="text-xs text-ink-3">%</span></Stat>
        <Stat label="Room">{fmt(tags.num(`${d.id}.rt`), 1)}<span className="text-xs text-ink-3">°C</span></Stat>
      </div>
      <div className="flex flex-none items-center justify-between">
        <span className="micro">Room set point</span>
        <Stepper label="Set point" decimals={1} unit="°C" step={0.5} size="sm" point={[`${d.id}.sp`]} min={20} max={26} />
      </div>
      {ahu && <ServedBy ahu={ahu} />}
      <Section title="Supply airflow · 6 h"><Sparkline point={`${d.id}.flow`} hours={6} height={36} /></Section>
      <Section title="Alarms" grow><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

export function HvacDevice({ d }: { d: DeviceDef }) {
  if (d.kind === "ahu") return <AhuFace d={d} />;
  if (d.kind === "cu") return <CuFace d={d} />;
  if (d.kind === "split") return <SplitFace d={d} />;
  if (d.kind === "ef") return <EfFace d={d} />;
  if (d.kind === "cav") return <CavFace d={d} />;
  return <ClinicalDevice d={d} />;
}

// ---------------------------------------------------------------- Equipment view
type KindF = "all" | "ahu" | "cu" | "split" | "ef" | "cav";
type StatF = "all" | "on" | "off" | "abnormal";
const KIND_LABEL: Record<Exclude<KindF, "all">, string> = { ahu: "AHUs", cu: "Condensing units", split: "Split ACs", ef: "Exhaust fans", cav: "CAV boxes" };
const KINDS = Object.keys(KIND_LABEL) as Exclude<KindF, "all">[];
const isOn = (d: DeviceDef) => ["run", "standby", "ok"].includes(st(d));

function EquipTile({ d, sel, onToggle }: { d: DeviceDef; sel: boolean; onToggle?: () => void }) {
  useTagVersion(1000);
  const s = st(d);
  const c = toneOf(s) ?? (abnormal(d) ? "var(--p3)" : undefined);
  const on = isOn(d);
  let big: ReactNode = "--", sub: ReactNode = "", foot: ReactNode = null;
  if (d.kind === "ahu") { big = `${fmt(tags.num(`${d.id}.sat`), 1)}°`; sub = `RA ${fmt(tags.num(`${d.id}.rat`), 1)}° · fan ${fmt(tags.num(`${d.id}.fan`), 0)} %`; foot = ahuFlags(d).join(", ") || metaOf<AhuMeta>(d).area; }
  else if (d.kind === "cu") { big = `${fmt(tags.num(`${d.id}.cap`), 0)}%`; sub = `${fmt(tags.num(`${d.id}.kw`), 1)} kW`; foot = `for ${metaOf<CuMeta>(d).ahu.split(".").pop()?.replace("AHU", "AHU-")}${metaOf<CuMeta>(d).standby ? " (standby)" : ""}`; }
  else if (d.kind === "split") { big = `${fmt(tags.num(`${d.id}.rt`), 1)}°`; sub = `set ${fmt(tags.num(`${d.id}.sp`), 1)}`; foot = <span className="flex min-w-0 items-center gap-1.5">{on && MODE_ICON[tags.str(`${d.id}.mode`)]}<span className="truncate">{metaOf<SplitMeta>(d).area}</span></span>; }
  else if (d.kind === "ef") { big = s === "run" ? "RUN" : s.toUpperCase(); sub = `${metaOf<EfMeta>(d).cfm} CFM`; foot = metaOf<EfMeta>(d).area; }
  else if (d.kind === "cav") { big = `${fmt(tags.num(`${d.id}.flow`), 0)}%`; sub = `reheat ${fmt(tags.num(`${d.id}.reheat`), 0)} %`; foot = metaOf<CavMeta>(d).area; }
  return (
    <Tile role="button" tabIndex={0} aria-pressed={onToggle ? sel : undefined} onKeyDown={(e) => (e.key === " " || e.key === "Enter") && (onToggle ?? (() => select(d)))()} onClick={onToggle ?? (() => select(d))} tone={toneOfColor(c) as TileTone | undefined} tint checked={sel} className="relative flex min-w-0 flex-col justify-between overflow-hidden">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-2xs font-semibold">{d.tag}</span>
        <span className="flex shrink-0 items-center">
          {d.kind === "ahu" && <IconButton icon={Box} size="xs" label={`Open ${d.tag} in 3D`} onClick={(e) => { e.stopPropagation(); openAhu3d(d); }} />}
          <IconButton icon={Crosshair} size="xs" label={`Locate ${d.tag} in 3D`} onClick={(e) => { e.stopPropagation(); select(d); }} />
        </span>
      </div>
      <div className="flex items-end justify-between gap-1">
        <span className={`big num truncate text-display-sm ${on ? "" : "text-ink-3"}`}>{big}</span>
        <span className="num truncate text-2xs text-ink-3">{sub}</span>
      </div>
      <div className="flex items-center justify-between gap-1 text-ink-3">
        <span className="min-w-0 truncate text-2xs">{foot}</span>
        <StateChip state={s} />
      </div>
    </Tile>
  );
}

function GroupRail({ ids, clear }: { ids: string[]; clear: () => void }) {
  const reg = useLive((s) => s.registry);
  const canOp = useCan("operate");
  const splits = ids.filter((id) => reg?.deviceById.get(id)?.kind === "split");
  const fans = ids.filter((id) => reg?.deviceById.get(id)?.kind === "ef");
  return (
    <RailCard title={`Group control · ${ids.length}`} right={ids.length ? <Button variant="ghost" size="sm" onClick={clear}>Clear</Button> : undefined}>
      {!ids.length && <EmptyState variant="text">Select split ACs or exhaust fans to control them together. AHUs are started and stopped one at a time, from their own page.</EmptyState>}
      {splits.length > 0 && <><div className="micro">Split ACs · {splits.length}</div><SplitControls ids={splits} /></>}
      {fans.length > 0 && (
        <>
          <div className="micro mt-2">Exhaust fans · {fans.length}</div>
          <div className="flex gap-1.5">
            <Button icon={Power} disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => hvacGroup(fans, "on", true, `${fans.length} exhaust fans ON`)}>Start</Button>
            <Button disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => hvacGroup(fans, "on", false, `${fans.length} exhaust fans OFF`)}>Stop</Button>
          </div>
        </>
      )}
    </RailCard>
  );
}

export function HvacSmartView() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const [kind, setKind] = useState<KindF>("all");
  const [sf, setSf] = useState<StatF>("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const all = KINDS.flatMap((k) => hvacOf(reg, k));
  const match = (d: DeviceDef, f: StatF) => f === "all" || (f === "abnormal" ? abnormal(d) : f === "on" ? isOn(d) : !isOn(d) && !abnormal(d));
  const byKind = all.filter((d) => kind === "all" || d.kind === kind);
  const items = byKind.filter((d) => match(d, sf));
  const g = useGridPaged(items, 9.6, 6.4, 0.5);
  const groupable = (d: DeviceDef) => d.kind === "split" || d.kind === "ef";
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <WsLayout rail={<GroupRail ids={[...sel]} clear={() => setSel(new Set())} />}>
      <div className="flex flex-none flex-wrap items-center gap-3">
        <FilterChips<KindF> value={kind} onChange={setKind} options={[{ value: "all", label: "All", count: all.length }, ...KINDS.map((k) => ({ value: k, label: KIND_LABEL[k], count: hvacOf(reg, k).length }))]} />
        <span className="h-5 w-px bg-line" />
        <FilterChips<StatF> value={sf} onChange={setSf} options={[{ value: "all", label: "Any state" }, { value: "on", label: "Running", count: byKind.filter((d) => match(d, "on")).length }, { value: "off", label: "Off", count: byKind.filter((d) => match(d, "off")).length }, { value: "abnormal", label: "Abnormal", count: byKind.filter((d) => match(d, "abnormal")).length }]} />
        <div className="flex-1" />
        <Button onClick={() => setSel(new Set(items.filter(groupable).filter((d) => st(d) !== "offline").map((d) => d.id)))}>Select split ACs & fans</Button>
      </div>
      <div ref={g.ref} className="min-h-0 flex-1" style={g.style}>
        {g.ready && g.slice.map((d) => <EquipTile key={d.id} d={d} sel={sel.has(d.id)} onToggle={groupable(d) ? () => toggle(d.id) : undefined} />)}
      </div>
      <div className="flex flex-none items-center justify-between">
        <span className="micro">{items.length} units · {sel.size} selected</span>
        <PageDots page={g.page} pages={g.pages} onPage={g.setPage} />
      </div>
    </WsLayout>
  );
}

// ---------------------------------------------------------------- insights
function FindingRail({ f }: { f?: Finding }) {
  const canOp = useCan("operate");
  const canAck = useCan("ack");
  const canAdmin = useCan("admin");
  const reg = useLive((s) => s.registry);
  const [raised, setRaised] = useState<{ key: string; text: string; ok: boolean } | null>(null);
  useTagVersion(1000);
  if (!f) return <RailCard title="Finding"><EmptyState variant="text">Select a finding to see what it means and the suggested action.</EmptyState></RailCard>;
  const d = reg?.deviceById.get(f.device);
  const info = IDA_TYPES.find((t) => t.type === f.type)?.info;
  return (
    <RailCard title="Finding" right={<PriorityMark priority={f.priority as 1 | 2 | 3 | 4} px={14} />}>
      <div className="text-sm font-medium">{f.type}</div>
      <div className="text-xs text-ink-2">{f.detail}</div>
      {info && <div className="text-2xs text-ink-3">{info}</div>}
      {d && (
        <>
          <div className="mt-1 border-t border-line pt-2">
            <Kv label={d.tag}>{d.kind === "ahu" ? metaOf<AhuMeta>(d).area : roomName(d.room)}</Kv>
            <Kv label={d.kind === "ahu" ? "Return air · set point" : "Room · set point"}>{fmt(tags.num(`${d.id}.${d.kind === "ahu" ? "rat" : "rt"}`), 1)} · {fmt(tags.num(`${d.id}.sp`), 1)} °C</Kv>
            <Kv label="Status">{st(d)}</Kv>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button icon={Crosshair} onClick={() => select(d)}>Locate</Button>
            {d.kind === "ahu" && <Button icon={Box} onClick={() => openAhu3d(d)}>3D</Button>}
            {f.type === "Abnormal set temperature" && <Button disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => writePoint(`${d.id}.sp`, d.kind === "ahu" ? 23 : 24, `${d.tag} set point → ${d.kind === "ahu" ? 23 : 24} °C`)}>Set {d.kind === "ahu" ? 23 : 24} °C</Button>}
            {f.type === "Abnormal running" && d.kind === "split" && <Button disabled={!canAdmin} reason="Administrator only" onClick={() => deviceAction(undefined, "clearFault", { system: "hvac", device: d.id }, `${d.tag} · clear fault`)}>Clear fault</Button>}
            <Button icon={ClipboardList} disabled={!canAck} reason="Your role cannot raise work orders" hint="Send it to the HVAC team (one open order per finding)" onClick={() => {
              const key = `${f.device}|${f.type}`;
              raiseWo({ title: `${f.type}: ${d.tag}`, priority: Math.min(4, Math.max(1, f.priority)) as 1 | 2 | 3 | 4, device: d.id, source: "insight", ref: key, note: f.detail })
                .then((r) => setRaised({ key, ok: true, text: r.existing ? `Already raised as ${r.wo.id}` : `${r.wo.id} raised for the ${r.wo.team} team` }), (e: Error) => setRaised({ key, ok: false, text: e.message }));
            }}>Work order</Button>
          </div>
          {raised?.key === `${f.device}|${f.type}` && <div className={cx("text-xs", raised.ok ? undefined : "text-p1-text")} role="status">{raised.text}</div>}
        </>
      )}
    </RailCard>
  );
}

export function HvacIdaWorkspace() {
  const { data, loading } = useApi<Finding[]>("/api/hvac/ida", 10_000);
  const [type, setType] = useState<string>("all");
  const [sel, setSel] = useState<string | null>(null);
  const list = useMemo(() => (data ?? []).map((f, i) => ({ ...f, key: `${f.device}|${f.type}|${i}` })), [data]);
  const rows = list.filter((f) => type === "all" || f.type === type).sort((a, b) => a.priority - b.priority || a.tag.localeCompare(b.tag));
  const cols: Column<(typeof rows)[number]>[] = [
    { key: "p", label: "", width: "2rem", render: (f) => <PriorityMark priority={f.priority as 1 | 2 | 3 | 4} px={13} /> },
    { key: "type", label: "Finding", width: "minmax(0,1.2fr)", render: (f) => f.type },
    { key: "tag", label: "Unit", width: "6rem", render: (f) => <span className="font-medium">{f.tag}</span> },
    { key: "room", label: "Serves", width: "minmax(0,1fr)", render: (f) => f.room },
    { key: "detail", label: "Detail", width: "minmax(0,1.4fr)", render: (f) => <span className="text-ink-2">{f.detail}</span> },
  ];
  return (
    <WsLayout rail={<FindingRail f={rows.find((r) => r.key === sel)} />}>
      <div className="flex flex-none flex-wrap items-center gap-2">
        <FilterChips<string> value={type} onChange={setType} options={[{ value: "all", label: "All findings", count: list.length }, ...IDA_TYPES.map((t) => ({ value: t.type, label: t.type, count: list.filter((f) => f.type === t.type).length }))]} />
      </div>
      <DataTable label="Fault findings" rows={rows} columns={cols} rowKey={(f) => f.key} selected={sel} onSelect={(f) => setSel(f.key)} empty={loading && !data ? "Analysing…" : "No abnormal patterns: every unit is behaving normally"} />
    </WsLayout>
  );
}

// ---------------------------------------------------------------- energy & running hours
interface Series { t: number[]; series: Record<string, (number | null)[]> }

function HvacLoadChart() {
  const tick = useTick(60_000);
  const theme = useView((s) => s.theme);
  const path = useMemo(() => {
    const to = simNow(), from = to - 24 * 3600_000;
    return `/api/history?points=${ACP.map((a) => `${a.id}.kw`).join(",")}&from=${from}&to=${to}&step=900000`;
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data } = useApi<Series>(path);
  const option = useMemo(() => {
    const th = chartTheme();
    if (!data) return {};
    const lbl = (t: number) => { const d = new Date(t + 5 * 3600_000); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
    return {
      textStyle: th.textStyle, grid: { ...th.grid, top: 30 }, tooltip: th.tooltip,
      legend: { top: 0, right: 0, textStyle: { color: th.textStyle.color, fontSize: 11 }, itemWidth: 10, itemHeight: 8 },
      xAxis: { type: "category", data: data.t.map(lbl), ...th.axis, axisLabel: { ...th.axis.axisLabel, interval: 11 } },
      yAxis: { type: "value", name: "kW", nameTextStyle: { color: th.axis.axisLabel.color, fontSize: 11 }, ...th.axis },
      series: ACP.map((a, i) => ({ name: a.label.split(" · ")[0], type: "line", stack: "hvac", smooth: true, symbol: "none", lineStyle: { width: 1, color: th.series[i] }, areaStyle: { opacity: 0.18, color: th.series[i] }, data: data.series[`${a.id}.kw`] ?? [] })),
    };
  }, [data, theme]);
  return <EChart option={option} />;
}

export function HvacEnergyWorkspace() {
  const reg = useLive((s) => s.registry);
  useTagVersion(2000);
  const [by, setBy] = useState<"kwh" | "hours">("kwh");
  const [sel, setSel] = useState<string | null>(null);
  const list = [...hvacOf(reg, "ahu"), ...hvacOf(reg, "cu"), ...hvacOf(reg, "split"), ...hvacOf(reg, "ef")];
  const hasKwh = (d: DeviceDef) => d.kind === "ahu" || d.kind === "split";
  const rows = list.filter((d) => by === "hours" || hasKwh(d)).sort((a, b) => tags.num(`${b.id}.${by}`) - tags.num(`${a.id}.${by}`));
  const totalKw = ACP.reduce((a, m) => a + tags.num(`${m.id}.kw`), 0);
  const totalKwh = list.filter(hasKwh).reduce((a, d) => a + tags.num(`${d.id}.kwh`), 0);
  const kindLabel: Record<string, string> = { ahu: "AHU", cu: "Condensing", split: "Split AC", ef: "Exhaust fan" };
  const cols: Column<DeviceDef>[] = [
    { key: "rank", label: "#", width: "2.2rem", className: "num text-ink-3", render: (d) => rows.indexOf(d) + 1 },
    { key: "tag", label: "Unit", width: "6rem", render: (d) => <span className="font-medium">{d.tag}</span> },
    { key: "kind", label: "Type", width: "6.5rem", className: "text-ink-3", render: (d) => kindLabel[d.kind] ?? d.kind },
    { key: "room", label: "Serves", width: "minmax(0,1fr)", render: (d) => (d.kind === "ahu" ? metaOf<AhuMeta>(d).area : d.kind === "ef" ? metaOf<EfMeta>(d).area : d.kind === "split" ? metaOf<SplitMeta>(d).area : reg?.deviceById.get(metaOf<CuMeta>(d).ahu)?.tag ?? "") },
    { key: "kwh", label: "Energy", width: "6rem", className: "num text-right", render: (d) => (hasKwh(d) ? `${fmt(tags.num(`${d.id}.kwh`), 0)} kWh` : "—") },
    { key: "h", label: "Run hours", width: "6rem", className: "num text-right", render: (d) => `${fmt(tags.num(`${d.id}.hours`), 0)} h` },
    { key: "st", label: "Status", width: "5.5rem", render: (d) => <StateChip state={st(d)} /> },
  ];
  const d = sel ? reg?.deviceById.get(sel) : undefined;
  return (
    <WsLayout rail={
      <RailCard title="Unit">
        {d ? (
          <>
            <div className="big text-display-sm">{d.tag}</div>
            <div className="text-xs text-ink-3">{kindLabel[d.kind]}</div>
            {hasKwh(d) && <Kv label="Energy (lifetime)">{fmt(tags.num(`${d.id}.kwh`), 0)} kWh</Kv>}
            <Kv label="Running hours">{fmt(tags.num(`${d.id}.hours`), 0)} h</Kv>
            {d.kind !== "ef" && <Kv label="Power now">{fmt(tags.num(`${d.id}.kw`), 2)} kW</Kv>}
            {d.kind !== "ef" && <Sparkline point={`${d.id}.kw`} hours={24} height={40} />}
            <Button icon={Crosshair} onClick={() => select(d)}>Locate</Button>
          </>
        ) : <EmptyState variant="text">Select a unit in the ranking</EmptyState>}
      </RailCard>
    }>
      <div className="grid flex-none grid-cols-4 gap-3">
        <div className="panel p-3"><Stat label="HVAC on the AC panels">{fmt(totalKw, 1)} <span className="text-xs text-ink-3">kW</span></Stat></div>
        {ACP.map((a) => <div key={a.id} className="panel p-3"><Stat label={a.label.split(" · ")[0]} sub={a.label.split(" · ")[1]}>{fmt(tags.num(`${a.id}.kw`), 1)} <span className="text-xs text-ink-3">kW · {fmt(tags.num(`${a.id}.load`), 0)}%</span></Stat></div>)}
      </div>
      <div className="panel flex min-h-0 grow-10 basis-0 flex-col p-3">
        <div className="micro flex-none">HVAC load · last 24 h · stacked by AC panel</div>
        <div className="min-h-0 flex-1"><HvacLoadChart /></div>
      </div>
      <div className="panel flex min-h-0 grow-13 basis-0 flex-col p-3">
        <div className="mb-1 flex flex-none flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="micro">Units ranked · {fmt(totalKwh / 1000, 1)} MWh metered (AHU fans and heater, split ACs)</span>
          <SegmentedControl label="Rank units" value={by} onChange={setBy} options={[{ value: "kwh", label: "By energy" }, { value: "hours", label: "By running hours" }]} />
        </div>
        <DataTable label="HVAC unit energy and running hours" rows={rows} columns={cols} rowKey={(x) => x.id} selected={sel} onSelect={(x) => setSel(x.id)} />
      </div>
    </WsLayout>
  );
}
