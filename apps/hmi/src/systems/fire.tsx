"use client";
// Fire alarm: FACP faceplate, detection zones, device list, cause & effect.
import { BellOff, BellRing, Check, CircleDashed, RotateCcw, ShieldCheck, ShieldOff, X, Zap } from "lucide-react";
import { useMemo, useState } from "react";
import type { CERun, DeviceDef, FloorId, Registry } from "@bms/shared";
import { ADJACENT_ZONES, PA_ZONES, ZONES, ZONE_BY_ID } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { deviceAction, useCan } from "@/data/commands";
import { useAlarmCounts } from "@/data/alarms";
import { useLive } from "@/data/live";
import { CommandNotice } from "@/shell/Feedback";
import { tags, useBool, useNum, useStr, useTag, useTagVersion } from "@/data/tags";
import { clock, dateTime, fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { AlarmCard, EventsPaged, openWs, RailCard, StepDots, toneOf, WsLaunch, WsLayout } from "./kit";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, roomSub, Section } from "./shared";
import { AnalogBar, Button, Card, type Column, cx, DataTable, EmptyState, FilterChips, Kv, Led, ListRow, PageDots, Sparkline, Stat, StateChip, StateChip as UiStateChip, textClass, Tile, toneOfColor, Tooltip, usePaged } from "@/ui";

const FACP = "GF.SEC.FA.FACP";
const fp = (k: string) => `${FACP}.${k}`;
const DET = new Set(["smoke", "heat", "mcp"]);
const FIELD = new Set(["smoke", "heat", "mcp", "sounder"]);
export const FIRE_KIND: Record<string, string> = { smoke: "Smoke detector", heat: "Heat detector", mcp: "Manual call point", sounder: "Sounder / flasher", facp: "Fire alarm panel", "fa-zone": "Fire zone", "fa-controller": "Loop controller" };
const SHORT_KIND: Record<string, string> = { smoke: "Smoke", heat: "Heat", mcp: "MCP", sounder: "Sounder" };
const THRESH: Record<string, { pre: number; alm: number; max: number; unit: string; decimals: number }> = {
  smoke: { pre: 2.5, alm: 4, max: 7, unit: "%/m", decimals: 2 },
  heat: { pre: 50, alm: 57, max: 80, unit: "°C", decimals: 1 },
};
type Meta = { loop?: number; address?: number; controller?: string; ip?: string; zones?: string[]; loops?: number; model?: string };
const meta = (d: DeviceDef) => (d.meta ?? {}) as Meta;
const SEVERITY: Record<string, number> = { alarm: 0, sounding: 1, prealarm: 2, fault: 3, disabled: 4, normal: 5 };

/** state string for any fire field device (sounders map to sounding / fault / normal) */
export function fireState(d: DeviceDef): string {
  if (d.kind === "sounder") return tags.bool(`${d.id}.fault`) ? "fault" : tags.bool(`${d.id}.on`) ? "sounding" : "normal";
  return tags.str(`${d.id}.state`) || "normal";
}
const fireField = (reg: Registry) => (reg.devicesBySystem.get("fire") ?? []).filter((d) => FIELD.has(d.kind));
const shortZone = (name: string) => name.split("—")[1]?.trim() ?? name;

function zoneStats(field: DeviceDef[], zone: string) {
  const s = { alarm: 0, pre: 0, fault: 0, dis: 0, smoke: 0, heat: 0, mcp: 0, snd: 0, sndOn: 0, det: 0, state: "normal" };
  for (const d of field) {
    if (d.zone !== zone) continue;
    if (d.kind === "sounder") { s.snd++; if (tags.bool(`${d.id}.on`)) s.sndOn++; if (tags.bool(`${d.id}.fault`)) s.fault++; continue; }
    s.det++;
    if (d.kind === "smoke") s.smoke++; else if (d.kind === "heat") s.heat++; else s.mcp++;
    const st = fireState(d);
    if (st === "alarm") s.alarm++; else if (st === "prealarm") s.pre++; else if (st === "fault") s.fault++; else if (st === "disabled") s.dis++;
  }
  s.state = s.alarm ? "alarm" : s.pre ? "prealarm" : s.fault ? "fault" : s.dis ? "disabled" : "normal";
  return s;
}

export function selectZone(zone: string) {
  const z = ZONE_BY_ID[zone];
  const v = useView.getState();
  if (z) v.selectFloor(z.floor as FloorId);
  v.setSelection({ kind: "zone", id: zone });
}

// ---------------------------------------------------------------- panel controls
const act = {
  ack: () => deviceAction(FACP, "ack", {}, "Fire panel · acknowledge"),
  silence: () => deviceAction(FACP, "silence", {}, "Fire panel · silence sounders"),
  resound: () => deviceAction(FACP, "resound", {}, "Fire panel · re-sound"),
  reset: () => deviceAction(FACP, "reset", {}, "Fire panel · RESET", {
    sbo: true,
    confirmText: "Reset FACP-01.\nLatched alarms clear only if no detector is still sensing. AHUs, exhaust fans and split ACs are restored, escape lighting is released and All Clear is broadcast.",
    precheck: () => {
      const s = sensingDetectors();
      if (!s.length) return null;
      const list = s.slice(0, 3).join(", ") + (s.length > 3 ? ", …" : "");
      return `${s.length} detector${s.length > 1 ? "s are" : " is"} still sensing (${list}). The panel will refuse the reset until ${s.length > 1 ? "they clear" : "it clears"}.`;
    },
  }),
};
/** detectors at or above their alarm threshold, not disabled: the panel refuses a reset while any remain (the gateway rule) */
function sensingDetectors(): string[] {
  const reg = useLive.getState().registry;
  const out: string[] = [];
  for (const d of reg?.devicesBySystem.get("fire") ?? []) {
    const th = THRESH[d.kind];
    if (!th || tags.str(`${d.id}.state`) === "disabled") continue;
    if (tags.num(`${d.id}.value`) >= th.alm) out.push(d.tag ?? d.id);
  }
  return out;
}

function PanelStatus({ className = "text-display" }: { className?: string }) {
  const s = useStr(fp("status")) || "normal";
  const acked = useBool(fp("acked"));
  const c = s === "fire" ? "var(--p1)" : s === "fault" ? "var(--p3)" : undefined;
  return <div className={cx(`big num tracking-wide ${className} ${s === "fire" && !acked ? "blink" : ""}`, textClass(c))}>{s.toUpperCase()}</div>;
}
function PanelCounts() {
  const a = useNum(fp("alarmCount")), f = useNum(fp("faultCount")), d = useNum(fp("disabledCount"));
  return (
    <div className="num text-xs text-ink-2">
      <span className={a ? "text-p1-text" : undefined}>{a} in alarm</span> · <span className={f ? "text-p3-text" : undefined}>{f} {f === 1 ? "fault" : "faults"}</span> · {d} disabled
    </div>
  );
}
function FirstAlarm() {
  const s = useStr(fp("firstAlarm"));
  return <div className="mt-1 truncate text-2xs text-ink-3">{s ? <>First alarm <span className="text-ink">{s}</span></> : "No fire alarm since last reset"}</div>;
}
function PanelLeds({ cols = 3 }: { cols?: number }) {
  useTagVersion(400);
  const fire = tags.bool(fp("fire"));
  return (
    <div className={cx("grid gap-x-3 gap-y-1.5", cols === 2 ? "grid-cols-2" : "grid-cols-3")}>
      <Led on={fire} color="var(--p1)" label="Fire" blink={!tags.bool(fp("acked"))} />
      <Led on={tags.bool(fp("fault"))} color="var(--p3)" label="Fault" />
      <Led on={tags.bool(fp("disabled"))} color="var(--ink-2)" label="Disabled" />
      <Led on={tags.bool(fp("sounders"))} color="var(--p1)" label="Sounders" blink />
      <Led on={tags.bool(fp("silenced"))} color="var(--p2)" label="Silenced" />
      <Led on={tags.str(fp("comms")) === "offline"} color="var(--fault)" label="Comms fail" />
    </div>
  );
}
function PanelKeys({ big }: { big?: boolean }) {
  const canAck = useCan("ack"), canSup = useCan("supervise");
  const unack = useAlarmCounts("fire").unack;
  const fire = useBool(fp("fire")), silenced = useBool(fp("silenced")), buzzer = useBool(fp("buzzer"));
  const size = big ? "lg" : "md";
  const noAck = !canAck ? "Your role cannot acknowledge or silence" : undefined;
  return (
    <div>
    {/* each key keeps its whole label: in a narrow panel the row wraps instead */}
    <div className="flex flex-wrap gap-1.5">
      <Button size={size} className="flex-1 min-w-max" icon={Check} disabled={!canAck} reason={noAck} hint="Acknowledge every fire alarm on the panel (mutes the panel buzzer)" onClick={act.ack}>
        Ack panel{unack > 0 && <span className="num"> ({unack})</span>}
        {buzzer && <span className="blink ml-1 inline-block h-1.5 w-1.5 rounded-full bg-p2" />}
      </Button>
      {silenced ? (
        <Button size={size} className="flex-1 min-w-max" icon={BellRing} disabled={!canAck} reason={noAck} onClick={act.resound}>
          Resound
        </Button>
      ) : (
        <Button size={size} className="flex-1 min-w-max" icon={BellOff} disabled={!canAck || !fire} reason={noAck} onClick={act.silence}>
          Silence
        </Button>
      )}
      <Button size={size} variant="danger" className="flex-1 min-w-max" icon={RotateCcw} disabled={!canSup} reason="Reset needs a supervisor" hint="Reset (select-before-operate)" onClick={act.reset}>
        Reset
      </Button>
    </div>
    <CommandNotice target={FACP} />
    </div>
  );
}

// ---------------------------------------------------------------- zones
function ZoneGrid({ compact, selected, onSelect }: { compact?: boolean; selected?: string; onSelect?: (z: string) => void }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(700);
  const field = reg ? fireField(reg) : [];
  return (
    <div className={cx("grid gap-1.5", compact ? "grid-cols-2" : "h-full grid-cols-4 grid-rows-2")}>
      {ZONES.map((z) => {
        const st = zoneStats(field, z.id);
        const c = toneOf(st.state);
        const tone = toneOfColor(c) as "p1" | "p2" | "p3" | "p4" | "fault" | undefined;
        const pick = () => (onSelect ? onSelect(z.id) : selectZone(z.id));
        const sel = selected === z.id;
        if (compact)
          return (
            <Tile key={z.id} onClick={pick} tone={tone} tint className="flex h-12 min-w-0 items-center gap-2">
              <span className="w-10 shrink-0 text-xs font-semibold">{z.id}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-2xs text-ink-3">{shortZone(z.name)}</span>
                <span className={cx("num block truncate text-2xs", textClass(c))}>{st.alarm ? `${st.alarm} in alarm` : st.pre ? `${st.pre} pre-alarm` : st.fault ? `${st.fault} fault` : st.dis ? `${st.dis} disabled` : `${st.det} devices`}</span>
              </span>
              {st.state === "alarm" && <span className="blink h-2 w-2 shrink-0 rounded-full bg-p1" />}
            </Tile>
          );
        return (
          <Tile key={z.id} onClick={pick} tone={tone} tint selected={sel} className="@container flex min-h-0 min-w-0 flex-col justify-between gap-1 overflow-hidden">
            <div className="flex items-start justify-between gap-1">
              <span className="big num text-display-sm">{z.id}</span>
              <StateChip state={st.state} blink={st.state === "alarm"} />
            </div>
            <div className="truncate text-xs text-ink-2">{shortZone(z.name)}</div>
            <div className="grid grid-cols-4 gap-1 border-t border-line pt-1.5 text-center">
              {[["Smoke", "Smk", st.smoke], ["Heat", "Heat", st.heat], ["MCP", "MCP", st.mcp], ["Snd", "Snd", `${st.sndOn ? st.sndOn + "/" : ""}${st.snd}`]].map(([l, short, v]) => (
                <span key={String(l)} className="min-w-0">
                  <span className="micro block text-2xs @max-3xs:tracking-normal">
                    <span className="@max-3xs:hidden">{l}</span>
                    <span className="hidden @max-3xs:inline">{short}</span>
                  </span>
                  <span className="num text-xs">{v}</span>
                </span>
              ))}
            </div>
            <div className="num flex flex-wrap gap-x-2 text-2xs text-ink-3">
              <span className={st.alarm ? "text-p1-text" : undefined}>{st.alarm} alm</span>
              <span className={st.pre ? "text-p2-text" : undefined}>{st.pre} pre</span>
              <span className={st.fault ? "text-p3-text" : undefined}>{st.fault} flt</span>
              <span>{st.dis} dis</span>
            </div>
          </Tile>
        );
      })}
    </div>
  );
}

function CeCard() {
  const ce = useLive((s) => s.ce);
  const run = ce.find((r) => r.rule === "CE-01");
  return (
    <Card title="Cause & effect · CE-01" fit onExpand={openWs("fire.ce")}>
      {run ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs">{run.trigger}</span>
            <span className={cx(`chip ${run.active ? "pulse" : ""}`, run.active ? "text-p2-text" : undefined)}>{run.active ? "ACTIVE" : "RESTORED"}</span>
          </div>
          <StepDots steps={run.steps} />
        </>
      ) : <div className="text-xs text-ink-3">No fire sequence since start-up · 7 effects armed</div>}
    </Card>
  );
}

// ---------------------------------------------------------------- right panel
export function FireCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <Card title="Fire alarm panel · FACP-01" fit onExpand={openWs("fire.panel")}>
        <PanelStatus />
        <PanelCounts />
        <FirstAlarm />
        <div className="mt-2.5"><PanelLeds /></div>
        <div className="mt-3"><PanelKeys /></div>
      </Card>
      <Card title="Detection zones" fit onExpand={openWs("fire.panel")}>
        <ZoneGrid compact />
      </Card>
      <AlarmCard title="Fire alarms" className="drawer-last min-h-0 flex-1" filter={(a) => a.system === "fire"} empty="No fire alarms" />
      <CeCard />
    </div>
  );
}

// ---------------------------------------------------------------- left panel
export function FireHome() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const field = reg ? fireField(reg) : [];
  const ctrl = (reg?.devicesBySystem.get("fire") ?? []).filter((d) => d.kind === "fa-controller");
  const n = (k: string) => field.filter((d) => d.kind === k).length;
  const abn = field.filter((d) => fireState(d) !== "normal").length;
  return (
    <ContextShell back={false} micro="BACnet/IP via PLC" title="Fire Alarm" sub={`FACP-01 · 4 loops · ${field.length} field devices · ${abn} abnormal`}>
      <div className="grid flex-none grid-cols-4 gap-2">
        <Stat label="Smoke">{n("smoke")}</Stat>
        <Stat label="Heat">{n("heat")}</Stat>
        <Stat label="MCP">{n("mcp")}</Stat>
        <Stat label="Sounders">{n("sounder")}</Stat>
      </div>
      <Section title="Loop controllers">
        {ctrl.map((c) => (
          <ListRow key={c.id} onClick={() => useView.getState().selectDevice(c.id, c.floor, c.room)}>
            <span className="w-[max(3.5rem,52px)] shrink-0 whitespace-nowrap font-medium">{c.tag}</span>
            <span className="num min-w-0 flex-1 truncate text-ink-3">{tags.str(`${c.id}.ip`)} · {(meta(c).zones ?? []).join(" ")}</span>
            <span className="num text-ink-3">{tags.num(`${c.id}.devices`)}</span>
            <StateChip state={tags.str(`${c.id}.status`)} />
          </ListRow>
        ))}
      </Section>
      <Section title="Workspaces"><WsLaunch group="fire" /></Section>
      <Section title="Fire events" grow><EventsPaged filter={(e) => e.system === "fire"} /></Section>
    </ContextShell>
  );
}

/** compact paged device rows (room / zone lists) */
function DeviceRows({ devs }: { devs: DeviceDef[] }) {
  const pg = usePaged(devs, 2.25, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!devs.length ? <EmptyState variant="text">No fire devices</EmptyState> : pg.slice.map((d) => <DeviceRow key={d.id} d={d} />)}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}
function DeviceRow({ d }: { d: DeviceDef }) {
  const [v] = useTag(THRESH[d.kind] ? `${d.id}.value` : null);
  const st = fireState(d);
  const th = THRESH[d.kind];
  return (
    <ListRow onClick={() => useView.getState().selectDevice(d.id, d.floor, d.room)}>
      <span className="w-21 shrink-0 truncate whitespace-nowrap font-medium">{d.tag}</span>
      <span className="min-w-0 flex-1 truncate text-ink-3">{SHORT_KIND[d.kind]} · {ROOMS.get(d.room ?? "")?.room.name ?? ""}</span>
      {th && <span className="num w-9 shrink-0 text-right text-ink-2">{typeof v === "number" ? v.toFixed(th.decimals === 2 ? 2 : 0) : "--"}</span>}
      <StateChip state={st} />
    </ListRow>
  );
}

export function FireRoom({ id }: { id: string }) {
  const r = ROOMS.get(id);
  const reg = useLive((s) => s.registry);
  useTagVersion(700);
  if (!r) return null;
  const devs = (reg?.devicesByRoom.get(id) ?? []).filter((d) => FIELD.has(d.kind)).sort((a, b) => SEVERITY[fireState(a)] - SEVERITY[fireState(b)]);
  return (
    <ContextShell micro={`Fire · zone ${r.room.zone}`} title={r.room.name} sub={roomSub(id)}>
      <Section title="Fire alarms"><AlarmMiniList filter={(a) => a.room === id && a.system === "fire"} max={3} /></Section>
      <Section title={`Field devices · ${devs.length}`} grow><DeviceRows devs={devs} /></Section>
    </ContextShell>
  );
}

export function FireZone({ zone }: { zone: string }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(700);
  const z = ZONE_BY_ID[zone];
  const field = reg ? fireField(reg) : [];
  const st = zoneStats(field, zone);
  const devs = field.filter((d) => d.zone === zone).sort((a, b) => SEVERITY[fireState(a)] - SEVERITY[fireState(b)] || a.tag.localeCompare(b.tag));
  return (
    <ContextShell micro={`Detection zone · ${z?.floor ?? ""}`} title={zone} sub={z?.name} right={<StateChip state={st.state} blink={st.state === "alarm"} />}>
      <div className="grid flex-none grid-cols-4 gap-2">
        <Stat label="Alarm"><span className={st.alarm ? "text-p1-text" : undefined}>{st.alarm}</span></Stat>
        <Stat label="Pre-alarm"><span className={st.pre ? "text-p2-text" : undefined}>{st.pre}</span></Stat>
        <Stat label="Fault"><span className={st.fault ? "text-p3-text" : undefined}>{st.fault}</span></Stat>
        <Stat label="Disabled">{st.dis}</Stat>
      </div>
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.zone === zone && a.system === "fire"} max={3} /></Section>
      <Section title={`Devices · ${devs.length}`} grow><DeviceRows devs={devs} /></Section>
    </ContextShell>
  );
}

// ---------------------------------------------------------------- device faceplates
function DetectorCommands({ d }: { d: DeviceDef }) {
  const canSup = useCan("supervise");
  const st = useStr(`${d.id}.state`);
  const room = ROOMS.get(d.room ?? "")?.room.name ?? "";
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button icon={Zap} disabled={!canSup || st === "disabled" || d.kind === "mcp"} reason={!canSup ? "Supervisor only" : undefined} hint="Inject a test pulse (pre-alarm level)" onClick={() => deviceAction(d.id, "test", { device: d.id }, `${d.tag} · walk test`)}>
        Test
      </Button>
      {st === "disabled" ? (
        <Button icon={ShieldCheck} disabled={!canSup} reason="Supervisor only" onClick={() => deviceAction(d.id, "enable", { device: d.id }, `${d.tag} · enable`)}>
          Enable
        </Button>
      ) : (
        <Button icon={ShieldOff} disabled={!canSup} reason="Supervisor only" onClick={() => deviceAction(d.id, "disable", { device: d.id }, `${d.tag} · disable`, { sbo: true, confirmText: `Disable ${d.tag} (${FIRE_KIND[d.kind]}) in ${room}.\nA disabled device cannot raise a fire alarm. Record the reason in the fire log.` })}>
          Disable
        </Button>
      )}
      {!canSup && <span className="self-center text-2xs text-ink-3">Supervisor only</span>}
    </div>
  );
}

function DetectorFace({ d }: { d: DeviceDef }) {
  const st = useStr(`${d.id}.state`) || "normal";
  const [v] = useTag(THRESH[d.kind] ? `${d.id}.value` : null);
  const th = THRESH[d.kind];
  const m = meta(d);
  const ctrl = useLive((s) => (m.controller ? s.registry?.deviceById.get(m.controller) : undefined));
  return (
    <ContextShell micro={`${FIRE_KIND[d.kind]} · zone ${d.zone}`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <div className="flex flex-none items-center gap-2"><UiStateChip state={st} size="lg" blink={st === "alarm"} /><span className="text-xs text-ink-3">{st === "normal" ? "Quiescent" : st === "prealarm" ? "Rising — investigate" : st === "alarm" ? "Latched until panel reset" : st === "fault" ? "Device fault — service required" : "Isolated from the panel"}</span></div>
      {th && <div className="flex-none"><AnalogBar value={typeof v === "number" ? v : NaN} max={th.max} pre={th.pre} alm={th.alm} unit={th.unit} decimals={th.decimals} /></div>}
      {th && <Section title="Analog value · last 6 h"><Sparkline point={`${d.id}.value`} hours={6} height={44} /></Section>}
      <Section title="Commands"><DetectorCommands d={d} /></Section>
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
      <Section title="Addressing">
        <Kv label="Loop · address">{m.loop ?? "-"} · {m.address ?? "-"}</Kv>
        <Kv label="Controller">{ctrl ? `${ctrl.tag} · ${tags.str(`${ctrl.id}.ip`)}` : "-"}</Kv>
        <Kv label="BACnet object">{`${th ? "analog-input" : "multi-state-input"}`}</Kv>
      </Section>
    </ContextShell>
  );
}

function SounderFace({ d }: { d: DeviceDef }) {
  const on = useBool(`${d.id}.on`), fault = useBool(`${d.id}.fault`);
  return (
    <ContextShell micro={`Sounder / flasher · zone ${d.zone}`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <div className="flex flex-none gap-4">
        <Led on={on} color="var(--p1)" label={on ? "Sounding" : "Quiet"} blink px={14} />
        <Led on={fault} color="var(--p3)" label={fault ? "Circuit fault" : "Circuit OK"} px={14} />
      </div>
      <div className="text-xs text-ink-3">Sounders follow the panel: they operate on any fire alarm and stop when silenced.</div>
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

function PanelFace({ d }: { d: DeviceDef }) {
  const m = meta(d);
  return (
    <ContextShell micro={m.model ?? "Fire alarm panel"} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <div className="flex-none"><PanelStatus /><PanelCounts /><FirstAlarm /></div>
      <div className="flex-none"><PanelLeds cols={2} /></div>
      <div className="flex-none"><PanelKeys /></div>
      <Section title="Panel">
        <Kv label="IP address">{m.ip}</Kv>
        <Kv label="Loops">{m.loops}</Kv>
        <Kv label="Communication">{tags.str(fp("comms"))}</Kv>
      </Section>
      <Button variant="primary" className="flex-none" onClick={openWs("fire.panel")}>
        Open panel workspace
      </Button>
    </ContextShell>
  );
}

function ControllerFace({ d }: { d: DeviceDef }) {
  useTagVersion(1000);
  const reg = useLive((s) => s.registry);
  const devs = (reg ? fireField(reg) : []).filter((x) => meta(x).controller === d.id).sort((a, b) => SEVERITY[fireState(a)] - SEVERITY[fireState(b)]);
  return (
    <ContextShell micro="Loop controller" title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<StateChip state={tags.str(`${d.id}.status`)} />}>
      <Section title="Controller">
        <Kv label="IP address">{tags.str(`${d.id}.ip`)}</Kv>
        <Kv label="Zones">{(meta(d).zones ?? []).join(", ")}</Kv>
        <Kv label="Loop devices">{tags.num(`${d.id}.devices`)}</Kv>
      </Section>
      <Section title="Devices on this controller" grow><DeviceRows devs={devs} /></Section>
    </ContextShell>
  );
}

export function FireDevice({ d }: { d: DeviceDef }) {
  if (DET.has(d.kind)) return <DetectorFace d={d} />;
  if (d.kind === "sounder") return <SounderFace d={d} />;
  if (d.kind === "facp") return <PanelFace d={d} />;
  if (d.kind === "fa-zone") return <FireZone zone={d.zone ?? ""} />;
  return <ControllerFace d={d} />;
}

// ---------------------------------------------------------------- workspaces
function firstAbnormalZone(): string {
  const reg = useLive.getState().registry;
  if (!reg) return "GF-W";
  const field = fireField(reg);
  return ZONES.find((z) => zoneStats(field, z.id).state !== "normal")?.id ?? "GF-W";
}

function ZoneInspector({ zone }: { zone: string }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(800);
  const field = reg ? fireField(reg) : [];
  const st = zoneStats(field, zone);
  const devs = field.filter((d) => d.zone === zone).sort((a, b) => SEVERITY[fireState(a)] - SEVERITY[fireState(b)] || a.tag.localeCompare(b.tag));
  return (
    <RailCard title={`Zone ${zone}`} right={<StateChip state={st.state} />}>
      <div className="truncate text-xs text-ink-2">{ZONE_BY_ID[zone]?.name}</div>
      <Button className="w-full" onClick={() => selectZone(zone)}>
        Show zone in 3D
      </Button>
      <DeviceRows devs={devs} />
    </RailCard>
  );
}

export function FirePanelWorkspace() {
  const [zone, setZone] = useState<string>(firstAbnormalZone);
  return (
    <WsLayout rail={<ZoneInspector zone={zone} />}>
      <div className="panel flex flex-none gap-4 p-4">
        <div className="min-w-0 flex-1">
          <div className="micro">FACP-01 · addressable 4-loop panel · BACnet/IP</div>
          <PanelStatus className="mt-1 text-display-lg" />
          <PanelCounts />
          <FirstAlarm />
        </div>
        <div className="flex min-w-60 shrink basis-84 flex-col justify-between gap-3">
          <PanelLeds />
          <PanelKeys big />
        </div>
      </div>
      <div className="min-h-0 grow-3 basis-0">
        <ZoneGrid selected={zone} onSelect={setZone} />
      </div>
      <div className="panel flex min-h-0 grow-2 basis-0 flex-col p-3">
        <div className="micro mb-1 flex-none">Panel event log</div>
        <EventsPaged filter={(e) => e.system === "fire"} />
      </div>
    </WsLayout>
  );
}

type StateFilter = "all" | "abnormal" | "alarm" | "prealarm" | "fault" | "disabled";
type KindFilter = "all" | "smoke" | "heat" | "mcp" | "sounder";

function DeviceInspector({ id }: { id: string | null }) {
  const d = useLive((s) => (id ? s.registry?.deviceById.get(id) : undefined));
  const [v] = useTag(d && THRESH[d.kind] ? `${d.id}.value` : null);
  useTagVersion(600);
  if (!d) return <RailCard title="Device"><EmptyState variant="text">Select a device in the table</EmptyState></RailCard>;
  const th = THRESH[d.kind];
  const st = fireState(d);
  return (
    <RailCard title={FIRE_KIND[d.kind]} right={<StateChip state={st} />}>
      <div className="big text-display-sm">{d.tag}</div>
      <div className="truncate text-xs text-ink-3">{ROOMS.get(d.room ?? "")?.room.name} · zone {d.zone} · loop {meta(d).loop} / {meta(d).address}</div>
      {th && <AnalogBar value={typeof v === "number" ? v : NaN} max={th.max} pre={th.pre} alm={th.alm} unit={th.unit} decimals={th.decimals} />}
      {th && <Sparkline point={`${d.id}.value`} hours={6} height={40} />}
      {DET.has(d.kind) && <DetectorCommands d={d} />}
      <Button onClick={() => useView.getState().selectDevice(d.id, d.floor, d.room)}>Locate in 3D</Button>
    </RailCard>
  );
}

export function FireDevicesWorkspace() {
  const reg = useLive((s) => s.registry);
  useTagVersion(900);
  const [sf, setSf] = useState<StateFilter>("abnormal");
  const [kf, setKf] = useState<KindFilter>("all");
  const [sel, setSel] = useState<string | null>(null);
  const field = reg ? fireField(reg) : [];
  const states = field.map((d) => [d, fireState(d)] as const);
  const count = (f: StateFilter) => states.filter(([, s]) => f === "all" || (f === "abnormal" ? s !== "normal" : s === f)).length;
  const rows = states
    .filter(([d, s]) => (kf === "all" || d.kind === kf) && (sf === "all" || (sf === "abnormal" ? s !== "normal" : s === sf)))
    .sort(([a, sa], [b, sb]) => SEVERITY[sa] - SEVERITY[sb] || a.tag.localeCompare(b.tag))
    .map(([d]) => d);
  const cols: Column<DeviceDef>[] = [
    { key: "tag", label: "Tag", width: "6.5rem", render: (d) => <span className="font-medium">{d.tag}</span> },
    { key: "kind", label: "Type", width: "5.5rem", render: (d) => SHORT_KIND[d.kind] },
    { key: "room", label: "Location", width: "minmax(0,1fr)", render: (d) => ROOMS.get(d.room ?? "")?.room.name ?? "" },
    { key: "zone", label: "Zone", width: "4rem", render: (d) => d.zone },
    { key: "addr", label: "Loop/addr", width: "5rem", className: "num", render: (d) => `${meta(d).loop ?? "-"} / ${meta(d).address ?? "-"}` },
    { key: "val", label: "Value", width: "5rem", className: "num text-right", render: (d) => { const th = THRESH[d.kind]; return th ? `${fmt(tags.num(`${d.id}.value`), th.decimals === 2 ? 2 : 0)} ${th.unit}` : "" } },
    { key: "st", label: "State", width: "6.5rem", render: (d) => <StateChip state={fireState(d)} /> },
  ];
  return (
    <WsLayout rail={<DeviceInspector id={sel} />}>
      <div className="flex flex-none flex-wrap items-center gap-3">
        <FilterChips<StateFilter> value={sf} onChange={setSf} options={[
          { value: "abnormal", label: "Abnormal", count: count("abnormal") }, { value: "alarm", label: "Alarm", count: count("alarm") }, { value: "prealarm", label: "Pre-alarm", count: count("prealarm") },
          { value: "fault", label: "Fault", count: count("fault") }, { value: "disabled", label: "Disabled", count: count("disabled") }, { value: "all", label: "All", count: field.length },
        ]} />
        <span className="h-5 w-px bg-line" />
        <FilterChips<KindFilter> value={kf} onChange={setKf} options={[{ value: "all", label: "All types" }, { value: "smoke", label: "Smoke" }, { value: "heat", label: "Heat" }, { value: "mcp", label: "MCP" }, { value: "sounder", label: "Sounders" }]} />
      </div>
      <DataTable label="Fire devices" rows={rows} columns={cols} rowKey={(d) => d.id} selected={sel} onSelect={(d) => setSel(d.id)} empty={sf === "abnormal" ? "All fire devices are normal" : "No devices match"} />
    </WsLayout>
  );
}

// ---- cause & effect matrix
interface Effect { key: string; label: string; title: string; step: number; cell: (zone: string, reg: Registry) => string | null }
const EFFECTS: Effect[] = [
  // the fire interlock stops every AHU and exhaust fan whatever the zone; the zone's split ACs switch off
  { key: "ahu", label: "AHUs stop", title: "Stop all AHUs (fire interlock)", step: 0, cell: (_z, reg) => { const n = (reg.devicesBySystem.get("hvac") ?? []).filter((d) => d.kind === "ahu").length; return n ? `all ${n}` : null; } },
  { key: "ef", label: "Fans stop", title: "Stop all exhaust fans (fire interlock)", step: 0, cell: (_z, reg) => { const n = (reg.devicesBySystem.get("hvac") ?? []).filter((d) => d.kind === "ef").length; return n ? `all ${n}` : null; } },
  { key: "split", label: "Split ACs off", title: "Switch off split ACs in the zone", step: 1, cell: (z, reg) => { const n = (reg.devicesBySystem.get("hvac") ?? []).filter((d) => d.kind === "split" && d.zone === z).length; return n ? String(n) : null; } },
  { key: "evac", label: "PA evac", title: "Code Red evacuation message to the zone", step: 2, cell: (z) => PA_ZONES.find((p) => p.zone === z)?.id.replace("PA-", "") ?? null },
  { key: "stby", label: "PA standby", title: "Code Red standby message to adjacent zones", step: 3, cell: (z) => { const a = (ADJACENT_ZONES[z] ?? []).map((x) => PA_ZONES.find((p) => p.zone === x)?.id.replace("PA-", "")).filter(Boolean); return a.length ? a.join(" ") : null; } },
  { key: "light", label: "Escape light", title: "Escape lighting to 100 % on the fire floor", step: 4, cell: (z) => (ZONE_BY_ID[z]?.floor !== "SITE" ? ZONE_BY_ID[z]?.floor ?? null : null) },
  { key: "lift", label: "Lift recall", title: "Recall lifts to ground floor", step: 5, cell: () => "●" },
  { key: "door", label: "Doors", title: "Release access-controlled doors on escape routes", step: 6, cell: () => "●" },
];

function CeMatrix({ runs }: { runs: CERun[] }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(800);
  if (!reg) return null;
  const field = fireField(reg);
  const tpl = `minmax(9rem,1.4fr) repeat(${EFFECTS.length}, minmax(0,1fr))`;
  return (
    <div className="panel flex min-h-0 flex-col p-2">
      <div className="mb-0.5 flex items-center justify-between"><span className="micro">CE-01 matrix · cause (zone in fire alarm) → effect</span><span className="micro">● armed · filled = executed</span></div>
      {/* a table for assistive technology too: each header carries its full description, each cell what it does */}
      <div role="table" aria-label="CE-01 cause and effect: zone in fire alarm to effects" className="flex min-h-0 flex-1 flex-col">
      <div role="row" className="trow head micro text-2xs" style={{ gridTemplateColumns: tpl }}>
        <div role="columnheader" className="px-1.5">Cause</div>
        {EFFECTS.map((e) => (
          <Tooltip key={e.key} content={e.title}>
            <div role="columnheader" className="truncate px-1 text-center"><span aria-hidden>{e.label}</span><span className="sr-only">{e.title}</span></div>
          </Tooltip>
        ))}
      </div>
      <div role="rowgroup" className="grid min-h-0 flex-1 grid-rows-8">
        {ZONES.map((z) => {
          const st = zoneStats(field, z.id);
          const run = runs.find((r) => r.rule === "CE-01" && r.zone === z.id && r.active);
          const hot = st.state === "alarm";
          return (
            <div key={z.id} role="row" className={cx("grid items-center border-b border-line text-xs", hot && "bg-p1-soft")} style={{ gridTemplateColumns: tpl }}>
              <div role="rowheader" className="grid min-w-0">
              <Button variant="ghost" size="sm" className="min-w-0 justify-start" onClick={() => selectZone(z.id)}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className={cx("w-[max(2.5rem,38px)] shrink-0 font-semibold", hot ? "text-p1-text" : undefined)}>{z.id}</span>
                  <span className="truncate text-2xs text-ink-3">{shortZone(z.name)}</span>
                </span>
              </Button>
              </div>
              {EFFECTS.map((e) => {
                const v = e.cell(z.id, reg);
                const done = run?.steps[e.step]?.status === "done";
                return (
                  <div key={e.key} role="cell" aria-label={v ? `${e.title}: ${v === "●" ? "yes" : v}, ${done ? "executed" : "armed"}` : `${e.title}: none`} className="flex justify-center px-0.5">
                    {v && (
                      <Tooltip content={e.title}>
                        <span className={cx("num grid h-6 min-w-6 max-w-full place-items-center truncate whitespace-nowrap rounded-xs border px-1 text-2xs", done ? "border-ink bg-ink text-ink-inv" : "border-line-2 text-ink-2")}>{v}</span>
                      </Tooltip>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      </div>
    </div>
  );
}

export function RunSteps({ run }: { run?: CERun }) {
  if (!run) return <RailCard title="Sequence"><EmptyState variant="text">Select a run to see its steps</EmptyState></RailCard>;
  return (
    <RailCard title={run.rule} right={<span className={cx(`chip ${run.active ? "pulse" : ""}`, run.active ? "text-p2-text" : undefined)}>{run.active ? "ACTIVE" : "COMPLETE"}</span>}>
      <div className="text-sm font-medium">{run.title}</div>
      <div className="text-2xs text-ink-3">{run.trigger} · {dateTime(run.startedAt)}</div>
      <div className="min-h-0 flex-1 space-y-1 overflow-hidden">
        {run.steps.map((s) => (
          <div key={s.id} className="flex items-start gap-2 text-xs">
            <span className={cx("mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full text-ink-inv", s.status === "done" ? "bg-ink" : "border border-line-2")}>
              {s.status === "done" ? <Check className="ic ic-xs" /> : s.status === "failed" ? <X className="text-p1-text ic ic-xs" /> : <CircleDashed className="text-ink-3 ic ic-xs" />}
            </span>
            <Tooltip content={s.label}>
              <span className="line-clamp-2 min-w-0 flex-1 leading-snug">{s.label}<span className="micro ml-1 text-2xs">{s.system}</span></span>
            </Tooltip>
            <span className="num shrink-0 text-2xs text-ink-3">{s.t ? clock(s.t) : ""}</span>
          </div>
        ))}
      </div>
    </RailCard>
  );
}

export function FireCeWorkspace() {
  const runs = useLive((s) => s.ce);
  const [sel, setSel] = useState<string | null>(null);
  const run = runs.find((r) => r.id === sel) ?? runs[0];
  const cols = useMemo<Column<CERun>[]>(() => [
    { key: "t", label: "Started", width: "7.5rem", className: "num", render: (r) => dateTime(r.startedAt) },
    { key: "rule", label: "Rule", width: "4.5rem", render: (r) => r.rule },
    { key: "trig", label: "Trigger", width: "minmax(0,1fr)", render: (r) => r.trigger },
    { key: "prog", label: "Steps", width: "4.5rem", className: "num", render: (r) => `${r.steps.filter((s) => s.status === "done").length}/${r.steps.length}` },
    { key: "st", label: "Status", width: "6rem", render: (r) => <span className={cx(`chip ${r.active ? "pulse" : ""}`, r.active ? "text-p2-text" : undefined)}>{r.active ? "ACTIVE" : "COMPLETE"}</span> },
  ], []);
  return (
    <WsLayout rail={<RunSteps run={run} />}>
      <div className="min-h-0 grow-8 basis-0"><CeMatrix runs={runs} /></div>
      <div className="panel flex min-h-0 grow-5 basis-0 flex-col p-3">
        <div className="micro mb-1 flex-none">Automation runs · CE-01 fire · CE-02 standby power · CE-03 water</div>
        <DataTable label="Cause and effect runs" rows={runs} columns={cols} rowKey={(r) => r.id} selected={run?.id} onSelect={(r) => setSel(r.id)} empty="No cause & effect sequence has run yet — try a fire scenario in Settings" />
      </div>
    </WsLayout>
  );
}
