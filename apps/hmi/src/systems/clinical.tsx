"use client";
// Clinical room conditions (F10): temperature and humidity of the patient, isolation and imaging rooms against
// their bands, and the pressure of the two airborne-isolation rooms. Every value is drawn against its band (an
// ISA-101 analog indicator), so a drift shows before it alarms; colour appears only outside the band.
import { DoorClosed, DoorOpen } from "lucide-react";
import type { ReactNode } from "react";
import type { DeviceDef, Registry } from "@bms/shared";
import { ahuServing, CLINICAL_BANDS, clinicalBand, type ClinicalBand } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { openWs, RailCard, useGridPaged, WsLayout } from "./kit";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, Section } from "./shared";
import { BandBar as UiBandBar, Card, cx, EmptyState, Kv, LinkButton, ListRow, PageDots, PriorityMark as UiPriorityMark, Sparkline, Stat, textClass, Tile, TONE_FILL, toneOfColor, Tooltip, usePaged } from "@/ui";

const CODES = new Set(["HV-121", "HV-122", "HV-131", "HV-132", "HV-133", "HV-134"]);
const P2 = "var(--p2)", P3 = "var(--p3)";

export interface RoomCond {
  room: string;
  name: string;
  floor: string;
  band: ClinicalBand;
  sensor: DeviceDef;
  monitor?: DeviceDef;
  temp: number;
  rh: number;
  pa?: number;
  door?: boolean;
  fan?: string;
  /** colour of each value outside its band (undefined: in band) */
  tTone?: string;
  hTone?: string;
  pTone?: string;
  /** the most urgent deviation: 2 (too warm, pressure lost, fan fault), 3 (too cold, humidity), 0 in band */
  worst: 0 | 2 | 3;
  issues: string[];
}

/** a clinical room's conditions against its band, read from its sensor (and pressure monitor) */
export function roomCond(reg: Registry, sensor: DeviceDef): RoomCond {
  const room = sensor.room ?? "";
  const band = clinicalBand(room) ?? "patient";
  const b = CLINICAL_BANDS[band];
  const monitor = reg.devicesByRoom.get(room)?.find((d) => d.kind === "dp");
  const temp = tags.num(`${sensor.id}.temp`), rh = tags.num(`${sensor.id}.rh`);
  const issues: string[] = [];
  let worst: 0 | 2 | 3 = 0;
  const hit = (p: 2 | 3, text: string) => {
    issues.push(text);
    worst = worst === 0 || p < worst ? p : worst;
  };
  let tTone: string | undefined, hTone: string | undefined, pTone: string | undefined;
  if (temp > b.temp[1]) { tTone = P2; hit(2, "Too warm"); }
  else if (temp < b.temp[0]) { tTone = P3; hit(3, "Too cold"); }
  if (rh > b.rh[1]) { hTone = P3; hit(3, "Too humid"); }
  else if (rh < b.rh[0]) { hTone = P3; hit(3, "Too dry"); }
  let pa: number | undefined, door: boolean | undefined, fan: string | undefined;
  if (monitor) {
    pa = tags.num(`${monitor.id}.pa`);
    door = tags.bool(`${monitor.id}.door`);
    fan = tags.str(`${monitor.id}.fan`);
    if (fan === "fault") hit(2, "Exhaust fan fault");
    else if (fan === "off") hit(2, "Exhaust fan off");
    // an open door lifts the pressure for a few seconds: that is expected, a closed room that is not negative is not
    if (pa > (b.pressurePa ?? -2.5) && !door) { pTone = P2; hit(2, "Not negative"); }
  }
  return { room, name: ROOMS.get(room)?.room.name ?? room, floor: sensor.floor, band, sensor, monitor, temp, rh, pa, door, fan, tTone, hTone, pTone, worst, issues };
}

/** every clinical room, the most urgent first, then isolation, then by floor */
export function clinicalRooms(reg: Registry): RoomCond[] {
  const rank = (r: RoomCond) => (r.worst === 0 ? 9 : r.worst);
  return (reg.devicesBySystem.get("hvac") ?? [])
    .filter((d) => d.kind === "env")
    .map((d) => roomCond(reg, d))
    .sort((a, b) => rank(a) - rank(b) || Number(b.band === "isolation") - Number(a.band === "isolation") || a.floor.localeCompare(b.floor) || a.name.localeCompare(b.name));
}

const select = (d: DeviceDef) => useView.getState().selectDevice(d.id, d.floor, d.room);
const val = (v: number | undefined, dec: number) => (v === undefined || !Number.isFinite(v) ? "--" : fmt(v, dec));

/** a value against its normal band (ISA-101 analog indicator): band shaded, marker at the value, colour only outside */
export function BandBar({ label, value, band, scale, unit, decimals = 1, tone, big = false, bandText }: { label: ReactNode; value: number | undefined; band: [number, number]; scale: [number, number]; unit: string; decimals?: number; tone?: string; big?: boolean; bandText?: string }) {
  const ok = value !== undefined && Number.isFinite(value);
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="micro truncate">{label}</span>
        <span className="num shrink-0 text-2xs text-ink-3">{bandText ?? `band ${band[0]}–${band[1]} ${unit}`}</span>
      </div>
      <div className={cx(`big num leading-tight ${big ? "text-display" : "text-lg"}`, textClass(tone))}>
        {ok ? fmt(value, decimals) : "--"}<span className="ml-1 text-xs text-ink-3">{unit}</span>
      </div>
      <UiBandBar className="mt-1" value={ok ? value : NaN} band={band} min={scale[0]} max={scale[1]} tone={toneOfColor(tone) as "p2" | "p3" | undefined} label={`${ok ? fmt(value, decimals) : "no value"} ${unit}, band ${band[0]} to ${band[1]}`} />
    </div>
  );
}

function Issue({ tone, children }: { tone?: string; children: ReactNode }) {
  const t = toneOfColor(tone);
  return <span className={cx("chip", t && `tone-${t}`)}>{children}</span>;
}

function FanChip({ fan, prefix = false }: { fan?: string; prefix?: boolean }) {
  const tone = fan === "fault" || fan === "off" ? P2 : undefined;
  return <Issue tone={tone}>{prefix ? "FAN " : ""}{(fan || "—").toUpperCase()}</Issue>;
}

// ---------------------------------------------------------------- right-panel card
/** one room on one line: the isolation rooms add their pressure (and an open door or a stopped fan) */
function CondRow({ r }: { r: RoomCond }) {
  const iso = r.band === "isolation";
  const extra = iso ? (r.fan !== "run" ? `fan ${r.fan}` : r.door ? "door open" : "") : "";
  return (
    <Tooltip content={`${r.name}: ${CLINICAL_BANDS[r.band].label.toLowerCase()} band${r.issues.length ? ` · ${r.issues.join(", ").toLowerCase()}` : ""}`}>
      <ListRow onClick={() => select(r.monitor && r.pTone ? r.monitor : r.sensor)}>
        <span className="flex w-3.5 shrink-0 justify-center">{r.worst ? <UiPriorityMark priority={r.worst} size="sm" /> : null}</span>
        <span className="min-w-0 flex-1 truncate">{r.name}{extra && <span className="text-2xs text-ink-3"> · {extra}</span>}</span>
        {iso && <span className={cx("num shrink-0 text-right", textClass(r.pTone))}>{val(r.pa, 1)} Pa</span>}
        <span className={cx("num w-12 shrink-0 text-right", textClass(r.tTone))}>{val(r.temp, 1)}°</span>
        <span className={cx("num w-9 shrink-0 text-right", textClass(r.hTone))}>{val(r.rh, 0)}%</span>
      </ListRow>
    </Tooltip>
  );
}

export function ClinicalCard({ className }: { className?: string }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const list = reg ? clinicalRooms(reg) : [];
  const out = list.filter((r) => r.worst).length;
  const pg = usePaged(list, 1.9, 0);
  return (
    <Card title={`Clinical areas · ${list.length} rooms`} className={className} minRows={1} actions={<span className="micro">{out ? `${out} out of band` : "all in band"}</span>} onExpand={openWs("hvac.clinical")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!list.length ? <EmptyState variant="text">No clinical room sensors</EmptyState> : pg.slice.map((r) => <CondRow key={r.room} r={r} />)}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

// ---------------------------------------------------------------- workspace
function RoomTile({ r }: { r: RoomCond }) {
  const b = CLINICAL_BANDS[r.band];
  const iso = r.band === "isolation";
  return (
    <Tile onClick={() => select(r.sensor)} tone={r.worst === 2 ? "p2" : r.worst === 3 ? "p3" : undefined} className="flex min-h-0 min-w-0 flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{r.name}</span>
          <span className="block truncate text-2xs text-ink-3">{r.floor} · {b.label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {iso && (r.door ? <DoorOpen aria-label="Door open" className="text-ink-2 ic" /> : <DoorClosed aria-label="Door shut" className="text-ink-3 ic" />)}
          {iso && <FanChip fan={r.fan} prefix />}
          {r.worst ? <UiPriorityMark priority={r.worst} size="sm" /> : null}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <BandBar label="Temp" value={r.temp} band={b.temp} scale={[14, 32]} unit="°C" tone={r.tTone} bandText={`${b.temp[0]}–${b.temp[1]}`} />
        <BandBar label="RH" value={r.rh} band={b.rh} scale={[0, 100]} unit="%" decimals={0} tone={r.hTone} bandText={`${b.rh[0]}–${b.rh[1]}`} />
      </div>
      <div className="mt-auto">{iso ? <PressureLine r={r} /> : <Sparkline point={`${r.sensor.id}.temp`} hours={6} height={20} />}</div>
    </Tile>
  );
}

/** an isolation room's pressure on one line: value, band marker, limit */
function PressureLine({ r }: { r: RoomCond }) {
  const limit = CLINICAL_BANDS.isolation.pressurePa ?? -2.5;
  const pct = (v: number) => `${Math.max(0, Math.min(1, (v + 20) / 25)) * 100}%`;
  const ok = r.pa !== undefined && Number.isFinite(r.pa);
  return (
    <div className="flex items-center gap-2">
      <span className="micro shrink-0">Pa</span>
      <span className={cx("num w-12 shrink-0 text-right text-sm", textClass(r.pTone))}>{val(r.pa, 1)}</span>
      <span className="relative h-1.5 min-w-0 flex-1 rounded-full bg-line" role="img" aria-label={`${ok ? fmt(r.pa!, 1) : "no value"} Pa, alarm above ${limit} Pa`}>
        <span className="absolute inset-y-0 left-0 rounded-full bg-line-2" style={{ width: pct(limit) }} />
        {ok && <span className={cx("absolute -top-1 h-3.5 w-1 -translate-x-1/2 rounded-xs", (() => { const t = toneOfColor(r.pTone); return t ? TONE_FILL[t] : "bg-ink"; })())} style={{ left: pct(r.pa!) }} />}
      </span>
      <span className="num shrink-0 text-2xs text-ink-3">≤ {limit}</span>
    </div>
  );
}

function ClinicalRail({ list }: { list: RoomCond[] }) {
  const count = (k: ClinicalBand) => list.filter((r) => r.band === k).length;
  return (
    <RailCard title="Bands" right={<span className="micro">{list.filter((r) => !r.worst).length}/{list.length} in band</span>}>
      {(Object.keys(CLINICAL_BANDS) as ClinicalBand[]).map((k) => {
        const b = CLINICAL_BANDS[k];
        return (
          <div key={k} className="border-b border-line pb-1.5 text-xs">
            <div className="flex items-baseline justify-between"><span className="font-semibold">{b.label}</span><span className="num text-ink-3">{count(k)} rooms</span></div>
            <div className="num text-2xs text-ink-3">{b.temp[0]}–{b.temp[1]} °C · {b.rh[0]}–{b.rh[1]} % RH{b.pressurePa !== undefined ? ` · ≤ ${b.pressurePa} Pa to corridor` : ""}</div>
          </div>
        );
      })}
      <div className="micro mt-1">Alarms</div>
      <AlarmMiniList filter={(a) => CODES.has(a.code ?? "")} max={3} />
      <div className="mt-auto line-clamp-3 text-2xs text-ink-3">Too warm and lost isolation pressure are P2; too cold and humidity are P3. Temperature alarms wait 5 minutes and humidity 10, so a door or a short swing does not alarm. Bands follow typical hospital design values; SIUT&apos;s infection-control and biomedical teams confirm them before go-live.</div>
    </RailCard>
  );
}

export function ClinicalWorkspace() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const list = reg ? clinicalRooms(reg) : [];
  const g = useGridPaged(list, 15, 9.25);
  const out = list.filter((r) => r.worst);
  return (
    <WsLayout rail={<ClinicalRail list={list} />}>
      <div className="flex flex-none flex-wrap items-center gap-2 text-xs">
        <span className="micro">Room conditions against band</span>
        <span className="text-ink-3">{out.length ? `${out.length} room${out.length > 1 ? "s" : ""} out of band: ${out.map((r) => r.name).join(", ")}` : "Every clinical room is within its band"}</span>
      </div>
      <div ref={g.ref} className="min-h-0 flex-1">
        {g.ready && <div style={g.style}>{g.slice.map((r) => <RoomTile key={r.room} r={r} />)}</div>}
      </div>
      <PageDots page={g.page} pages={g.pages} onPage={g.setPage} />
    </WsLayout>
  );
}

// ---------------------------------------------------------------- faceplates
function EnvFace({ d }: { d: DeviceDef }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  if (!reg) return null;
  const r = roomCond(reg, d);
  const b = CLINICAL_BANDS[r.band];
  // the AHU that supplies the room (and an isolation room's CAV box)
  const ahuDef = ahuServing(r.room);
  const ahu = ahuDef ? reg.deviceById.get(ahuDef.id) : undefined;
  const cav = (reg.devicesByRoom.get(r.room) ?? []).find((x) => x.kind === "cav");
  return (
    <ContextShell micro={`Room conditions sensor · ${b.label}`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <div className="grid flex-none grid-cols-1 gap-2.5">
        <BandBar big label="Temperature" value={r.temp} band={b.temp} scale={[14, 32]} unit="°C" tone={r.tTone} />
        <BandBar big label="Humidity" value={r.rh} band={b.rh} scale={[0, 100]} unit="%" decimals={0} tone={r.hTone} />
      </div>
      {r.issues.length > 0 && <div className="flex flex-none flex-wrap gap-1.5">{r.issues.map((i) => <Issue key={i} tone={r.worst === 2 ? P2 : P3}>{i}</Issue>)}</div>}
      <Section title="Temperature · 6 h"><Sparkline point={`${d.id}.temp`} hours={6} height={34} /></Section>
      <Section title="Humidity · 6 h"><Sparkline point={`${d.id}.rh`} hours={6} height={34} /></Section>
      <Section title="Room">
        {ahu && (
          <Kv label="Supplied by">
            <LinkButton onClick={() => select(ahu)}>{ahu.tag} · {tags.str(`${ahu.id}.status`)} · SA {val(tags.num(`${ahu.id}.sat`), 1)} °C</LinkButton>
          </Kv>
        )}
        {cav && <Kv label="CAV box"><LinkButton onClick={() => select(cav)}>{cav.tag} · {val(tags.num(`${cav.id}.flow`), 0)} % · reheat {val(tags.num(`${cav.id}.reheat`), 0)} %</LinkButton></Kv>}
        {r.monitor && <Kv label="Pressure to corridor"><LinkButton className={textClass(r.pTone)} onClick={() => select(r.monitor!)}>{val(r.pa, 1)} Pa</LinkButton></Kv>}
        <Kv label="Network">Modbus RTU · BMS controller</Kv>
      </Section>
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id || a.device === r.monitor?.id} max={2} /></Section>
    </ContextShell>
  );
}

function DpFace({ d }: { d: DeviceDef }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(500);
  const sensor = reg?.devicesByRoom.get(d.room ?? "")?.find((x) => x.kind === "env");
  if (!reg || !sensor) return null;
  const r = roomCond(reg, sensor);
  const limit = CLINICAL_BANDS.isolation.pressurePa ?? -2.5;
  const state = r.pTone ? "Lost" : r.door && (r.pa ?? -9) > limit ? "Door open" : "Held";
  return (
    <ContextShell micro="Isolation room pressure monitor" title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <div className="flex flex-none items-end justify-between gap-2">
        <BandBar big label="Room pressure to corridor" value={r.pa} band={[-20, limit]} scale={[-20, 5]} unit="Pa" tone={r.pTone} bandText={`alarm above ${limit} Pa`} />
      </div>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Isolation">{r.pTone ? <span className="text-p2-text">{state}</span> : state}</Stat>
        <Stat label="Door">{r.door ? "Open" : "Shut"}</Stat>
        <Stat label="Fan"><FanChip fan={r.fan} /></Stat>
      </div>
      <Section title="Pressure · 1 h"><Sparkline point={`${d.id}.pa`} hours={1} height={40} /></Section>
      <Section title="Room">
        <Kv label="Temperature · humidity"><LinkButton onClick={() => select(sensor)}><span className={textClass(r.tTone)}>{val(r.temp, 1)} °C</span> · <span className={textClass(r.hTone)}>{val(r.rh, 0)} %</span></LinkButton></Kv>
        <Kv label="Target">−8 Pa · alarm &gt; {limit} for 30 s</Kv>
        <Kv label="Network">Modbus RTU · BMS controller</Kv>
      </Section>
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

/** faceplate for a clinical sensor, or null when the device is not one */
export function ClinicalDevice({ d }: { d: DeviceDef }) {
  if (d.kind === "env") return <EnvFace d={d} />;
  if (d.kind === "dp") return <DpFace d={d} />;
  return null;
}

/** the clinical conditions of one room, for its HVAC and overview context (null when the room has no sensor) */
export function ClinicalStrip({ room }: { room: string }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const sensor = reg?.devicesByRoom.get(room)?.find((d) => d.kind === "env");
  if (!reg || !sensor) return null;
  const r = roomCond(reg, sensor);
  const b = CLINICAL_BANDS[r.band];
  const iso = r.band === "isolation";
  return (
    <Section title={`Clinical conditions · ${b.label.toLowerCase()}`} right={<LinkButton className="micro" onClick={() => select(sensor)}>{sensor.tag}</LinkButton>}>
      <div className="grid grid-cols-2 gap-3">
        <BandBar label="Temp" value={r.temp} band={b.temp} scale={[14, 32]} unit="°C" tone={r.tTone} bandText={`${b.temp[0]}–${b.temp[1]}`} />
        <BandBar label="Humidity" value={r.rh} band={b.rh} scale={[0, 100]} unit="%" decimals={0} tone={r.hTone} bandText={`${b.rh[0]}–${b.rh[1]}`} />
      </div>
      {iso && <div className="mt-2"><PressureLine r={r} /></div>}
    </Section>
  );
}
