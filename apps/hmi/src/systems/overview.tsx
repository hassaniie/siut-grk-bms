"use client";
import { floorTemp, hvacRunning, readTemp, roomTemp, roomTempSource } from "@/data/hvac";
import { ChevronRight, Droplets, Fan, Flame, Lightbulb, Megaphone, Zap, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import type { DeviceDef, FloorId, Priority, SystemId } from "@bms/shared";
import { CONTRACT_DEMAND_KW, ZONE_BY_ID } from "@bms/shared";
import { countAlarms, useAlarmList } from "@/data/alarms";
import { BEDS, BUILDING, FLOOR_LABEL, FLOORS, ROOMS, roomsOn, TOTAL_AREA } from "@/data/building";
import { simNow, useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { cap, clock, fmt } from "@/lib/format";
import { useView, type SystemView } from "@/state/view";
import { PointRows } from "./controls";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, roomSub, Section } from "./shared";
import { ClinicalStrip } from "./clinical";
import { roomSubDb } from "@/scene/overlay";
import { AlarmRow, Bar, Button, Card, cx, EmptyState, ListRow, PageDots, PriorityMark as UiPriorityMark, Stat, textClass, Tile, usePaged } from "@/ui";

// ---------------------------------------------------------------- right panel
export function OverviewCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <Card title="Systems" className="min-h-0 grow-29 basis-0">
        <SystemTiles />
      </Card>
      <ActiveAlarmsCard className="min-h-0 grow-16 basis-0" />
      <TodayCard className="min-h-min grow-20 basis-0" />
    </div>
  );
}

const TILE: { id: SystemView; label: string; icon: LucideIcon }[] = [
  { id: "fire", label: "Fire alarm", icon: Flame },
  { id: "hvac", label: "HVAC", icon: Fan },
  { id: "lighting", label: "Lighting", icon: Lightbulb },
  { id: "energy", label: "Energy", icon: Zap },
  { id: "pa", label: "Public address", icon: Megaphone },
  { id: "water", label: "Water", icon: Droplets },
];

export function systemSummary(id: SystemView, reg: NonNullable<ReturnType<typeof useLive.getState>["registry"]>): { status: string; tone?: string; value: string } {
  const devs = (k: string) => reg.devices.filter((d) => d.kind === k);
  switch (id) {
    case "fire": {
      const s = tags.str("GF.SEC.FA.FACP.status") || "normal";
      return { status: s === "fire" ? "FIRE" : s.toUpperCase(), tone: s === "fire" ? "var(--p1)" : s === "fault" ? "var(--p3)" : undefined, value: `${tags.num("GF.SEC.FA.FACP.alarmCount")} in alarm · ${tags.num("GF.SEC.FA.FACP.faultCount")} faults` };
    }
    case "hvac": {
      const { on, total } = hvacRunning(reg);
      const t = devs("ahu").map((d) => tags.num(`${d.id}.rat`, NaN)).filter((v) => !Number.isNaN(v));
      const stopped = devs("ahu").filter((d) => tags.str(`${d.id}.status`) !== "run").length;
      return { status: `${on}/${total} ON`, tone: stopped ? "var(--p3)" : undefined, value: t.length ? `${fmt(t.reduce((a, b) => a + b, 0) / t.length, 1)} °C return air${stopped ? ` · ${stopped} AHU stopped` : ""}` : "—" };
    }
    case "lighting": {
      const g = devs("lt-group");
      const kw = g.reduce((a, d) => a + tags.num(`${d.id}.kw`), 0) + devs("lt-ext").reduce((a, d) => a + tags.num(`${d.id}.kw`), 0);
      return { status: `${g.filter((d) => tags.bool(`${d.id}.on`)).length} LIT`, value: `${fmt(kw, 1)} kW lighting load` };
    }
    case "energy": {
      const live = tags.bool("RF.LV.EN.BUSLV.live");
      const gen = tags.str("RF.LV.EN.ACBI2.state") === "closed";
      const kw = tags.num("RF.LV.EN.EMI1.kw") + tags.num("RF.LV.EN.EMI2.kw");
      return { status: !live ? "NO SUPPLY" : gen ? "ON GENERATOR" : "GRID", tone: !live ? "var(--p1)" : gen ? "var(--p2)" : undefined, value: `${fmt(kw, 0)} kW · PV ${fmt(tags.num("RF.LV.EN.INV1.kw") + tags.num("RF.LV.EN.INV2.kw"), 0)} kW` };
    }
    case "pa": {
      const z = devs("pa-zone");
      const act = z.filter((d) => ["live", "message", "alert"].includes(tags.str(`${d.id}.state`)));
      return { status: act.length ? `${act.length} ZONES ACTIVE` : "IDLE", tone: act.some((d) => tags.str(`${d.id}.state`) === "alert") ? "var(--p2)" : act.length ? "var(--accent)" : undefined, value: tags.str("GF.SEC.PA.SYS.message") || "No announcement" };
    }
    case "water": {
      const oh = tags.num("RF.BMW.WT.OHWT.level");
      return { status: `OHWT ${fmt(oh, 0)}%`, tone: oh < 20 ? "var(--p2)" : undefined, value: `UG ${fmt((tags.num("SITE.WH1.WT.UGT1.level") + tags.num("SITE.WH2.WT.UGT2.level")) / 2, 0)}% · ${fmt(tags.num("RF.BMW.WT.FM01.flow"), 0)} L/min` };
    }
    default:
      return { status: "", value: "" };
  }
}

function SystemTiles() {
  const reg = useLive((s) => s.registry);
  const list = useAlarmList();
  useTagVersion(800);
  if (!reg) return null;
  return (
    <div className="grid h-full grid-cols-2 grid-rows-3 gap-2">
      {TILE.map((t) => {
        const s = systemSummary(t.id, reg);
        const c = countAlarms(list.filter((a) => a.system === (t.id as SystemId)));
        const p = ([1, 2, 3, 4] as Priority[]).find((x) => c.byP[x] > 0);
        return (
          <Tile key={t.id} onClick={() => useView.getState().setSystem(t.id)} className="group flex min-h-0 flex-col justify-between overflow-hidden py-1.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-ink-2"><t.icon className="ic" aria-hidden /><span className="micro">{t.label}</span></span>
              {p && <span className="flex items-center gap-1"><UiPriorityMark priority={p} size="sm" state={c.unackByP[p] > 0 ? "unack" : "acked"} /><span className="num text-2xs">{c.total}</span></span>}
            </div>
            <div className="min-w-0">
              <div className={cx("num truncate text-lg font-medium tracking-wide", textClass(s.tone))}>{s.status}</div>
              <div className="truncate text-2xs text-ink-3">{s.value}</div>
            </div>
          </Tile>
        );
      })}
    </div>
  );
}

function ActiveAlarmsCard({ className }: { className?: string }) {
  const list = useAlarmList();
  const reg = useLive((s) => s.registry);
  const pg = usePaged(list, 2.5, 1.6);
  return (
    <Card title={`Active alarms · ${list.length}`} className={className} onExpand={() => useView.getState().setTool("alarms")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!list.length ? <EmptyState variant="text">All systems normal</EmptyState> : pg.slice.map((a) => {
          const d = reg?.deviceById.get(a.device);
          return <AlarmRow key={a.id} alarm={a} stacked className="h-10" place={`${d?.tag ?? a.device} · ${a.room ? ROOMS.get(a.room)?.room.name : FLOOR_LABEL[a.floor]}`} now={simNow()} onOpen={d ? () => useView.getState().selectDevice(d.id, d.floor, d.room) : undefined} />;
        })}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

function TodayCard({ className }: { className?: string }) {
  useTagVersion(1000);
  const demand = tags.num("RF.LV.EN.EMI1.kw") + tags.num("RF.LV.EN.EMI2.kw");
  const pv = tags.num("RF.LV.EN.INV1.kw") + tags.num("RF.LV.EN.INV2.kw");
  const pvDay = tags.num("RF.LV.EN.INV1.kwhDay") + tags.num("RF.LV.EN.INV2.kwhDay");
  const mdi = tags.num("RF.LV.EN.EMI1.mdi");
  return (
    <Card className={className} title="Today" fit>
      <div className="grid h-full grid-cols-2 content-between gap-x-4 gap-y-2">
        <Stat label="Building demand" sub={<Bar height={6} value={demand} max={CONTRACT_DEMAND_KW} warn={CONTRACT_DEMAND_KW * 0.85} />}>{fmt(demand, 0)} <span className="text-xs text-ink-3">kW</span></Stat>
        <Stat label="MDI this month" sub={tags.str("RF.LV.EN.EMI1.mdiAt") || "—"}>{fmt(mdi, 0)} <span className="text-xs text-ink-3">kW</span></Stat>
        <Stat label="Solar now / today" sub={`${fmt(pvDay, 0)} kWh generated`}>{fmt(pv, 1)} <span className="text-xs text-ink-3">kW</span></Stat>
        <Stat label="Water used today" sub={`${fmt(tags.num("RF.BMW.WT.FM01.flow"), 0)} L/min now`}>{fmt(tags.num("RF.BMW.WT.FM01.today") / 1000, 1)} <span className="text-xs text-ink-3">m³</span></Stat>
        <Stat label="Outdoor" sub={`AQI ${fmt(tags.num("RF.ROOF.ST.WX01.aqi"), 0)} · wind ${fmt(tags.num("RF.ROOF.ST.WX01.wind"), 1)} m/s`}>{fmt(tags.num("RF.ROOF.ST.WX01.temp"), 1)} <span className="text-xs text-ink-3">°C · {fmt(tags.num("RF.ROOF.ST.WX01.rh"), 0)}%</span></Stat>
        <Stat label="Dialysis water" sub={`RO ${cap(tags.str("FF.RO.WT.RO01.status"))}`}>{fmt(tags.num("FF.RO.WT.RO01.cond"), 1)} <span className="text-xs text-ink-3">µS/cm</span></Stat>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- left panel
export function OverviewHome() {
  const ce = useLive((s) => s.ce);
  const events = useLive((s) => s.events);
  const run = ce[0];
  return (
    <ContextShell back={false} micro="Gujjar Khan · Punjab" title={<>SIUT Trust<br />Hospital</>} sub={`3 levels · ${TOTAL_AREA.toLocaleString()} ft² · ${BEDS} beds (dialysis & isolation)`}>
      <Section title="Floors">
        <FloorList />
      </Section>
      <Section title="Automation">
        {run ? (
          <Tile className="w-full" onClick={() => { useView.getState().setSystem(run.rule === "CE-02" ? "energy" : run.rule === "CE-03" ? "water" : "fire"); if (run.rule === "CE-01") useView.getState().openWorkspace("fire.ce"); }}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">{run.title}</span>
              <span className={cx(`chip ${run.active ? "pulse" : ""}`, run.active ? "text-p2-text" : undefined)}>{run.active ? "ACTIVE" : "COMPLETE"}</span>
            </div>
            <div className="mt-1 truncate text-2xs text-ink-3">{run.trigger}</div>
            <div className="mt-2"><Bar height={6} value={run.steps.filter((s) => s.status === "done").length} max={run.steps.length} color="var(--ink)" /></div>
          </Tile>
        ) : <div className="text-xs text-ink-3">No cause &amp; effect sequences have run.</div>}
      </Section>
      <Section title="Recent events" grow>
        <EventsMini events={events} />
      </Section>
    </ContextShell>
  );
}

function EventsMini({ events }: { events: ReturnType<typeof useLive.getState>["events"] }) {
  const pg = usePaged(events, 2.25, 1.6);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((e) => (
          <ListRow key={e.id} className="text-2xs">
            <span className="num w-12 shrink-0 text-ink-3">{clock(e.t, false)}</span>
            <span className="micro w-[max(4.5rem,72px)] shrink-0 truncate text-2xs">{e.system ?? e.kind}</span>
            <span className="min-w-0 flex-1 truncate">{e.text}</span>
          </ListRow>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

function FloorList() {
  const alarms = useLive((s) => s.alarms);
  const reg = useLive((s) => s.registry);
  useTagVersion(1500);
  const rows: FloorId[] = ["RF", "FF", "GF", "SITE"];
  return (
    <div className="space-y-1">
      {rows.map((f) => {
        const al = Object.values(alarms).filter((a) => a.floor === f && a.state !== "SHELVED");
        const p = ([1, 2, 3, 4] as Priority[]).find((x) => al.some((a) => a.priority === x));
        const t = floorTemp(reg, f);
        return (
          <Tile key={f} onClick={() => useView.getState().selectFloor(f)} className="flex w-full items-center gap-3">
            <span className="big num w-9 text-lg">{f}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs">{FLOOR_LABEL[f]}</span>
              <span className="block truncate text-2xs text-ink-3">{f === "SITE" ? "Support block · gensets · WAPDA" : `${FLOORS[f].area.toLocaleString()} ft² · ${FLOORS[f].rooms.length} spaces`}</span>
            </span>
            {!Number.isNaN(t) && <span className="num text-xs text-ink-2">{t.toFixed(1)}°</span>}
            {p ? <span className="flex items-center gap-1"><UiPriorityMark priority={p} size="sm" /><span className="num text-2xs">{al.length}</span></span> : <span className="w-6" />}
            <ChevronRight className="text-ink-3 ic" />
          </Tile>
        );
      })}
    </div>
  );
}

export function FloorContext({ f }: { f: FloorId }) {
  const rooms = useMemo(() => roomsOn(f).filter((r) => r.room.type !== "roof"), [f]);
  const sys = useView((s) => s.system);
  const alarms = useLive((s) => s.alarms);
  const pg = usePaged(rooms, 2.3, 1.6);
  useTagVersion(1200);
  const reg = useLive((s) => s.registry);
  const devs = (reg?.devices ?? []).filter((d) => d.floor === f);
  const hv = hvacRunning(reg, f);
  const grp = devs.filter((d) => d.kind === "lt-group");
  const det = devs.filter((d) => ["smoke", "heat", "mcp"].includes(d.kind));
  return (
    <ContextShell micro={f === "SITE" ? "Site" : `Level ${f}`} title={FLOOR_LABEL[f]} sub={f === "SITE" ? "Support block, generator pad, WAPDA switch room" : `${FLOORS[f].area.toLocaleString()} ft² · ${FLOORS[f].elevation} ft FFL · ${FLOORS[f].height} ft floor-to-floor`}>
      <div className="grid flex-none grid-cols-3 gap-3">
        <Stat label="HVAC units on">{hv.on}<span className="text-xs text-ink-3">/{hv.total}</span></Stat>
        <Stat label="Lit groups">{grp.filter((d) => tags.bool(`${d.id}.on`)).length}<span className="text-xs text-ink-3">/{grp.length}</span></Stat>
        <Stat label="Fire devices">{det.length}<span className="text-xs text-ink-3"> · {det.filter((d) => tags.str(`${d.id}.state`) !== "normal").length} abn.</span></Stat>
      </div>
      <Section title="Alarms on this level">
        <AlarmMiniList filter={(a) => a.floor === f} max={3} />
      </Section>
      <Section title={`Spaces · ${rooms.length}`} grow>
        <div ref={pg.ref} className="min-h-0 flex-1">
          {pg.slice.map((r) => {
            const al = Object.values(alarms).filter((a) => a.room === r.id && a.state !== "SHELVED");
            const p = ([1, 2, 3, 4] as Priority[]).find((x) => al.some((a) => a.priority === x));
            const t = roomTemp(reg, r.id);
            return (
              <ListRow key={r.id} onClick={() => useView.getState().selectRoom(r.id, r.floor)} onPointerEnter={() => useView.getState().setHover(null)}>
                <span className="min-w-0 flex-1 truncate">{r.room.name}</span>
                <span className="micro text-2xs">{r.room.type}</span>
                {sys !== "fire" && !Number.isNaN(t) && <span className="num w-10 text-right text-ink-2">{t.toFixed(1)}°</span>}
                <span className="w-4">{p && <UiPriorityMark priority={p} size="sm" />}</span>
              </ListRow>
            );
          })}
        </div>
        <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
      </Section>
    </ContextShell>
  );
}

export function RoomOverview({ id }: { id: string }) {
  const r = ROOMS.get(id);
  const reg = useLive((s) => s.registry);
  useTagVersion(800);
  if (!r || !reg) return null;
  const devs = reg.devicesByRoom.get(id) ?? [];
  const by = (k: string) => devs.filter((d) => d.kind === k);
  const tsrc = roomTempSource(reg, id);
  const rt = readTemp(tsrc);
  const tFrom = tsrc ? (tsrc.from === "sensor" ? "room sensor" : tsrc.from === "split" ? "split AC" : tsrc.from === "cav" ? "CAV box" : `${reg.deviceById.get(tsrc.device)?.tag} return air`) : "";
  const grp = by("lt-group")[0];
  const db = roomSubDb(id);
  const pa = reg.devices.find((d) => d.kind === "pa-zone" && d.zone === r.room.zone);
  const counts = devs.reduce<Record<string, number>>((m, d) => ((m[d.system] = (m[d.system] ?? 0) + 1), m), {});
  const go = (s: SystemView) => useView.getState().setSystem(s);
  return (
    <ContextShell micro={`${ZONE_BY_ID[r.room.zone]?.name ?? r.room.zone}`} title={r.room.name} sub={roomSub(id)}>
      <Section title="Alarms">
        <AlarmMiniList filter={(a) => a.room === id} max={3} />
      </Section>
      <ClinicalStrip room={id} />
      <div className="grid flex-none grid-cols-2 gap-3">
        {!Number.isNaN(rt) && <Tile onClick={() => go("hvac")}><Stat label={tsrc?.from === "ahu" ? "Zone temperature" : "Room temperature"} sub={tFrom}>{fmt(rt, 1)} <span className="text-xs text-ink-3">°C</span></Stat></Tile>}
        {grp && <Tile onClick={() => go("lighting")}><Stat label="Lighting" sub={`${tags.bool(`${grp.id}.occupied`) ? "Occupied" : "Vacant"} · ${fmt(tags.num(`${grp.id}.lux`), 0)} lx`}>{fmt(tags.num(`${grp.id}.level`), 0)} <span className="text-xs text-ink-3">% · {tags.str(`${grp.id}.mode`)}</span></Stat></Tile>}
        {db && <Tile onClick={() => go("energy")}><Stat label="Supplied by" sub={`${fmt(tags.num(`${db}.kw`), 1)} kW · ${fmt(tags.num(`${db}.load`), 0)} % load`}>{reg.deviceById.get(db)?.tag}</Stat></Tile>}
        {pa && <Tile onClick={() => go("pa")}><Stat label="PA zone" sub={tags.str(`${pa.id}.now`) || "Idle"}>{pa.tag}</Stat></Tile>}
      </div>
      <Section title="Devices in this space" grow>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(counts).map(([s, n]) => (
            <Button key={s} size="sm" onClick={() => go(s as SystemView)}>{cap(s)} · {n}</Button>
          ))}
          {!devs.length && <span className="text-xs text-ink-3">No field devices</span>}
        </div>
      </Section>
    </ContextShell>
  );
}

export function GenericDevice({ d }: { d: DeviceDef }) {
  return (
    <ContextShell micro={d.kind} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <PointRows deviceId={d.id} />
    </ContextShell>
  );
}
export { BUILDING };
