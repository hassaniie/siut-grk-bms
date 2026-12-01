"use client";
// Public address: zones, message library, live paging with microphone VU, broadcast log.
import { Mic, MicOff, Radio, Siren, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import type { DeviceDef, Registry } from "@bms/shared";
import { PA_MESSAGES, PA_ZONES, type PaMessage } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { deviceAction, toast, useCan } from "@/data/commands";
import { simNow, useLive } from "@/data/live";
import { tags, useBool, useStr, useTagVersion } from "@/data/tags";
import { ago, clock, fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { EventsPaged, openWs, RailCard, toneOf, useApi, WsLaunch, WsLayout } from "./kit";
import { RoomOverview } from "./overview";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, roomSub, Section } from "./shared";
import { Button, Card, cx, EmptyState, Kv, Led, ListRow, PageDots, SegmentedControl, Slider, Stat, StateChip, Switch, textClass, Tile, toneOfColor, usePaged } from "@/ui";

const SYS = "GF.SEC.PA.SYS";
const zonesOf = (reg: Registry | null) => (reg?.devicesBySystem.get("pa") ?? []).filter((d) => d.kind === "pa-zone");
const speakersOf = (reg: Registry | null) => (reg?.devicesBySystem.get("pa") ?? []).filter((d) => d.kind === "speaker");
const zoneLabel = (d: DeviceDef) => (d.meta as { label?: string })?.label ?? d.tag;
const ACTIVE = new Set(["live", "message", "alert"]);
const KIND_LBL: Record<string, string> = { emergency: "Emergency codes", alert: "Alerts", routine: "Routine" };

/** console draft (preselected zones / message) so cards and rooms can open the console ready to go */
export const usePaDraft = create<{ zones: string[]; message: string | null }>(() => ({ zones: [], message: null }));
export function openConsole(zones: string[], message: string | null = null) {
  usePaDraft.setState({ zones, message });
  useView.getState().openWorkspace("pa.console");
}

export function paBroadcast(zones: string[], msg: PaMessage, repeat: number) {
  const where = zones.includes("all") ? "all zones" : zones.join(", ");
  return deviceAction(undefined, "broadcast", { system: "pa", zones, message: msg.id, repeat }, `PA "${msg.title}" → ${where}`, msg.kind === "emergency" ? { sbo: true, confirmText: `Broadcast "${msg.title}" ×${repeat} to ${where}.\n\n${msg.text.replace("{zone}", "the selected area")}` } : {});
}
const paStop = (zones: string[]) => deviceAction(undefined, "stop", { system: "pa", zones }, `PA stop → ${zones.includes("all") ? "all zones" : zones.join(", ")}`);

// ---------------------------------------------------------------- right panel
function SystemCard() {
  const status = useStr(`${SYS}.status`);
  const src = useStr(`${SYS}.source`);
  const msg = useStr(`${SYS}.message`);
  return (
    <Card title="PA system · 9 channels" fit onExpand={openWs("pa.console")}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className={cx("num truncate text-lg font-medium tracking-wide", msg ? "text-accent-text" : undefined)}>{msg ? "ON AIR" : "IDLE"}</div>
          <div className="truncate text-2xs text-ink-3">{msg || "No announcement in progress"}</div>
        </div>
        <div className="flex flex-col items-end gap-1"><StateChip state={status} />{src !== "none" && <span className="micro">{src}</span>}</div>
      </div>
      <div className="mt-2 flex items-center gap-2"><span className="micro w-16 shrink-0">Master</span><div className="min-w-0 flex-1"><Slider unit="%" point={`${SYS}.volume`} /></div></div>
    </Card>
  );
}

function ZonesCard({ className }: { className?: string }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(700);
  const zones = zonesOf(reg);
  const pg = usePaged(zones, 2.45, 0);
  return (
    <Card title="Zones" className={className} minRows={2} onExpand={openWs("pa.console")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((d) => {
          const st = tags.str(`${d.id}.state`);
          const muted = tags.bool(`${d.id}.mute`);
          return (
            <ListRow key={d.id} className="h-10" onClick={() => useView.getState().selectDevice(d.id, d.floor, d.room)}>
              <span className="w-12 shrink-0 font-semibold">{d.tag.replace("PA-", "")}</span>
              <span className="min-w-0 flex-1"><span className="block truncate">{zoneLabel(d).split("—")[1]?.trim() ?? zoneLabel(d)}</span><span className="block truncate text-2xs text-ink-3">{tags.str(`${d.id}.now`) || `${fmt(tags.num(`${d.id}.volume`), 0)} % volume`}</span></span>
              {muted && <VolumeX className="text-ink-3 ic" />}
              {st !== "idle" && <StateChip state={st} />}
            </ListRow>
          );
        })}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

function QuickCard() {
  const canOp = useCan("operate");
  const quick = ["code-red", "code-blue", "code-pink", "code-black", "all-clear", "pa-test"].map((id) => PA_MESSAGES.find((m) => m.id === id)!);
  return (
    <Card title="Quick announcements" fit>
      <div className="grid grid-cols-2 gap-1.5">
        {quick.map((m) => (
          <Button className={cx("justify-start text-2xs", m.kind === "emergency" && "border-p2-line")} key={m.id} disabled={!canOp} onClick={() => openConsole([], m.id)} reason="Your role cannot operate the plant">{m.kind === "emergency" ? <Siren className="ic text-p2-text" /> : <Radio className="ic" />}<span className="truncate">{m.title.split(" — ")[0]}</span></Button>
        ))}
      </div>
      <div className="mt-1.5 text-2xs text-ink-3">Opens the console with the message ready — choose zones, then broadcast.</div>
    </Card>
  );
}

export function PaCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <SystemCard />
      <ZonesCard className="min-h-0 flex-1" />
      <QuickCard />
    </div>
  );
}

// ---------------------------------------------------------------- left panel
interface Broadcast { t: number; zones: string[]; title: string; kind: string; by: string; source: string }

function LogRows({ rows, rowRem = 2.3 }: { rows: Broadcast[]; rowRem?: number }) {
  const pg = usePaged(rows, rowRem, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {!rows.length ? <EmptyState variant="text">No broadcasts yet</EmptyState> : pg.slice.map((b, i) => (
          <div key={`${b.t}-${i}`} className="flex items-center gap-2 border-b border-line text-2xs" style={{ height: `${rowRem}rem` }}>
            <span className="num w-11 shrink-0 text-ink-3">{clock(b.t, false)}</span>
            <span className="min-w-0 flex-1"><span className={cx("block truncate", b.kind === "alert" && "text-p2-text")}>{b.title}</span><span className="block truncate text-2xs text-ink-3">{b.zones.map((z) => z.replace("PA-", "")).join(" ")} · {b.by}</span></span>
            <span className="micro text-2xs">{b.source}</span>
          </div>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

export function PaHome() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const zones = zonesOf(reg);
  const spk = speakersOf(reg);
  const faults = spk.filter((d) => tags.bool(`${d.id}.fault`));
  const active = zones.filter((d) => ACTIVE.has(tags.str(`${d.id}.state`)));
  const { data } = useApi<Broadcast[]>("/api/pa/log", 8000);
  return (
    <ContextShell back={false} micro="Vendor API · IP amplifiers" title="Public Address" sub={`${zones.length} zones · ${spk.length} speakers · master ${fmt(tags.num(`${SYS}.volume`), 0)} %`}>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="On air">{active.length}<span className="text-xs text-ink-3">/{zones.length}</span></Stat>
        <Stat label="Speakers">{spk.length}</Stat>
        <Stat label="Line faults"><span className={faults.length ? "text-p4-text" : undefined}>{faults.length}</span></Stat>
      </div>
      <Section title="Now broadcasting">
        {active.length ? active.map((d) => (
          <div key={d.id} className="flex items-center gap-2 border-b border-line py-1 text-xs">
            <span className="w-12 font-semibold">{d.tag.replace("PA-", "")}</span>
            <span className="min-w-0 flex-1 truncate">{tags.str(`${d.id}.now`)}</span>
            <StateChip state={tags.str(`${d.id}.state`)} />
          </div>
        )) : <div className="text-xs text-ink-3">All zones idle</div>}
        {active.length > 0 && <Button icon={Square} className="mt-1.5 w-full" onClick={() => paStop(active.map((d) => d.tag))}>Stop all broadcasts</Button>}
      </Section>
      <Section title="Workspaces"><WsLaunch group="pa" /></Section>
      <Section title="Broadcast log" grow><LogRows rows={data ?? []} /></Section>
    </ContextShell>
  );
}

function ZoneControl({ d }: { d: DeviceDef }) {
  const st = useStr(`${d.id}.state`);
  const now = useStr(`${d.id}.now`);
  const canOp = useCan("operate");
  return (
    <>
      <div className="flex flex-none items-center justify-between gap-2">
        <div className="min-w-0">
          <div className={cx("num truncate text-lg font-medium", textClass(toneOf(st)))}>{st === "idle" ? "IDLE" : now || st.toUpperCase()}</div>
          <div className="text-2xs text-ink-3">{(d.meta as { amp?: string; watts?: number })?.amp} · {(d.meta as { watts?: number })?.watts} W amplifier</div>
        </div>
        <StateChip state={st} />
      </div>
      <div className="flex flex-none items-center gap-2"><Volume2 className="text-ink-3 ic" /><div className="min-w-0 flex-1"><Slider unit="%" point={`${d.id}.volume`} /></div></div>
      <div className="flex flex-none items-center justify-between text-xs"><span className="text-ink-3">Mute zone</span><Switch point={`${d.id}.mute`} /></div>
      <div className="flex flex-none gap-1.5">
        <Button variant="primary" className="flex-1" disabled={!canOp} onClick={() => openConsole([d.tag])} reason="Your role cannot operate the plant">Page this zone</Button>
        {ACTIVE.has(st) && <Button icon={Square} disabled={!canOp} onClick={() => paStop([d.tag])} reason="Your role cannot operate the plant">Stop</Button>}
      </div>
    </>
  );
}

export function PaRoom({ id }: { id: string }) {
  const r = ROOMS.get(id);
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const zone = zonesOf(reg).find((d) => d.zone === r?.room.zone);
  if (!r || !zone) return <RoomOverview id={id} />;
  const spk = (reg?.devicesByRoom.get(id) ?? []).filter((d) => d.kind === "speaker");
  return (
    <ContextShell micro={`PA · ${zone.tag}`} title={r.room.name} sub={roomSub(id)}>
      <ZoneControl d={zone} />
      <Section title={`Speakers in this space · ${spk.length}`}>
        {spk.map((s) => <Kv key={s.id} label={s.tag}>{tags.bool(`${s.id}.fault`) ? <span className="text-p4-text">line fault</span> : "OK"}</Kv>)}
        {!spk.length && <div className="text-xs text-ink-3">No speakers in this space</div>}
      </Section>
    </ContextShell>
  );
}

export function PaDevice({ d }: { d: DeviceDef }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  if (d.kind === "pa-zone") {
    const spk = speakersOf(reg).filter((s) => s.zone === d.zone);
    const faults = spk.filter((s) => tags.bool(`${s.id}.fault`));
    return (
      <ContextShell micro={`PA zone · ${d.zone}`} title={d.tag} sub={zoneLabel(d)}>
        <ZoneControl d={d} />
        <Section title="Speakers"><Kv label="Speakers on this zone">{spk.length}</Kv><Kv label="Line faults"><span className={faults.length ? "text-p4-text" : undefined}>{faults.length ? faults.map((f) => f.tag).join(", ") : "none"}</span></Kv></Section>
        <Section title="Alarms"><AlarmMiniList filter={(a) => a.system === "pa" && (a.device === d.id || a.zone === d.zone)} max={3} /></Section>
      </ContextShell>
    );
  }
  if (d.kind === "speaker") {
    const fault = tags.bool(`${d.id}.fault`);
    return (
      <ContextShell micro={`Ceiling speaker · ${(d.meta as { watts?: number })?.watts ?? 6} W`} title={d.tag} sub={<DeviceHeaderSub d={d} />}>
        <Led on={fault} color="var(--p4)" label={fault ? "Line fault (open circuit)" : "Line OK"} px={14} />
        <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
      </ContextShell>
    );
  }
  return (
    <ContextShell micro="PA system controller" title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<StateChip state={tags.str(`${d.id}.status`)} />}>
      <Section title="System"><Kv label="Active source">{tags.str(`${d.id}.source`)}</Kv><Kv label="Now playing">{tags.str(`${d.id}.message`) || "—"}</Kv><Kv label="IP address">{(d.meta as { ip?: string })?.ip}</Kv></Section>
      <Section title="Master volume"><Slider unit="%" point={`${d.id}.volume`} /></Section>
    </ContextShell>
  );
}

// ---------------------------------------------------------------- console
function useMicLevel(active: boolean) {
  const [level, setLevel] = useState(0);
  const [mode, setMode] = useState<"mic" | "sim" | null>(null);
  const raf = useRef(0);
  useEffect(() => {
    if (!active) { setLevel(0); setMode(null); return; }
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let sim: ReturnType<typeof setInterval> | null = null;
    let alive = true;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!alive) { stream.getTracks().forEach((t) => t.stop()); return; }
        ctx = new AudioContext();
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.fftSize);
        setMode("mic");
        const loop = () => {
          an.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
          setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
          raf.current = requestAnimationFrame(loop);
        };
        loop();
      } catch {
        setMode("sim");
        sim = setInterval(() => setLevel((l) => Math.max(0.05, Math.min(1, l * 0.6 + Math.random() * 0.55))), 90);
      }
    })();
    return () => {
      alive = false;
      cancelAnimationFrame(raf.current);
      if (sim) clearInterval(sim);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    };
  }, [active]);
  return { level, mode };
}

function Vu({ level }: { level: number }) {
  const bars = 24;
  return (
    <div className="flex h-6 items-end gap-0.5">
      {Array.from({ length: bars }, (_, i) => {
        const on = level * bars > i;
        const fill = i > bars * 0.85 ? "bg-p1" : i > bars * 0.65 ? "bg-p2" : "bg-ink";
        return <span key={i} className={cx("flex-1 rounded-xs transition-opacity duration-fast", on ? fill : "bg-line-2 opacity-disabled")} style={{ height: `${35 + (i / bars) * 65}%` }} />;
      })}
    </div>
  );
}

export function PaConsoleWorkspace() {
  const reg = useLive((s) => s.registry);
  useTagVersion(600);
  const draft = usePaDraft();
  const canOp = useCan("operate");
  const [zones, setZones] = useState<Set<string>>(() => new Set(draft.zones));
  const [msgId, setMsgId] = useState<string>(draft.message ?? "dialysis-shift");
  const [repeat, setRepeat] = useState("1");
  const [live, setLive] = useState(false);
  const { level, mode } = useMicLevel(live);
  useEffect(() => { if (draft.zones.length || draft.message) { if (draft.zones.length) setZones(new Set(draft.zones)); if (draft.message) setMsgId(draft.message); usePaDraft.setState({ zones: [], message: null }); } }, [draft.zones, draft.message]);
  const { data: log } = useApi<Broadcast[]>("/api/pa/log", 4000);
  const zoneDevs = zonesOf(reg);
  const msg = PA_MESSAGES.find((m) => m.id === msgId) ?? PA_MESSAGES[0];
  const sel = [...zones];
  const toggle = (t: string) => setZones((s) => { const n = new Set(s); if (n.has(t)) n.delete(t); else n.add(t); return n; });
  const all = sel.length === zoneDevs.length;
  const msgs = PA_MESSAGES;
  const pg = usePaged(msgs, 2.6, 0);
  const goLive = async () => {
    if (!sel.length) { toast("Select at least one zone", "info"); return; }
    if (live) { setLive(false); void paStop(sel); return; }
    const r = await deviceAction(undefined, "broadcast", { system: "pa", zones: sel, live: true }, `Live page → ${sel.join(", ")}`);
    if (r?.status === "confirmed") setLive(true);
  };
  // end a live page if the operator leaves the console while on air
  const onAir = useRef<string[] | null>(null);
  useEffect(() => { onAir.current = live ? sel : null; });
  useEffect(() => () => { if (onAir.current?.length) void paStop(onAir.current); }, []);
  return (
    <WsLayout rail={<RailCard title="Broadcast log" right={<span className="micro">{log?.length ?? 0}</span>}><LogRows rows={log ?? []} rowRem={2.4} /></RailCard>}>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
        {/* zones */}
        <div className="panel flex min-h-0 flex-col gap-2 p-3">
          <div className="flex flex-none items-center justify-between">
            <span className="micro">1 · Zones</span>
            <Button size="sm" onClick={() => setZones(all ? new Set() : new Set(zoneDevs.map((d) => d.tag)))}>{all ? "Clear" : "All zones"}</Button>
          </div>
          <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-3 gap-1.5">
            {zoneDevs.map((d) => {
              const st = tags.str(`${d.id}.state`);
              const on = zones.has(d.tag);
              const c = toneOf(st);
              return (
                <Tile key={d.id} onClick={() => toggle(d.tag)} checked={on} tone={toneOfColor(c) as "p1" | "p2" | "p3" | "p4" | "fault" | undefined} tint className="flex min-h-0 min-w-0 flex-col justify-between overflow-hidden">
                  <div className="flex items-center justify-between gap-1"><span className="big num text-display-sm">{d.tag.replace("PA-", "")}</span>{st !== "idle" && <StateChip state={st} />}</div>
                  <div className="line-clamp-2 text-2xs leading-tight text-ink-2">{zoneLabel(d).split("—")[1]?.trim() ?? zoneLabel(d)}</div>
                  <div className="num flex items-center gap-1 text-2xs text-ink-3">{tags.bool(`${d.id}.mute`) ? <VolumeX className="ic ic-xs" /> : <Volume2 className="ic ic-xs" />}{fmt(tags.num(`${d.id}.volume`), 0)}%</div>
                </Tile>
              );
            })}
          </div>
        </div>
        {/* messages */}
        <div className="panel flex min-h-0 flex-col gap-2 p-3">
          <span className="micro flex-none">2 · Message</span>
          <div ref={pg.ref} className="min-h-0 flex-1">
            {pg.slice.map((m) => (
              <ListRow key={m.id} className="h-10 px-1" selected={m.id === msgId} onClick={() => setMsgId(m.id)}>
                {m.kind === "emergency" ? <Siren className="ic text-p2-text" /> : <Radio className="text-ink-3 ic" />}
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{m.title}</span><span className="block truncate text-2xs text-ink-3">{KIND_LBL[m.kind]} · {m.seconds} s</span></span>
              </ListRow>
            ))}
          </div>
          <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
        </div>
      </div>
      {/* broadcast bar */}
      <div className="panel flex flex-none gap-3 p-3">
        <div className="min-w-0 grow-14 basis-0">
          <div className="micro">3 · Broadcast</div>
          <div className="mt-1 truncate text-sm font-medium">{msg.title} <span className="text-ink-3">→ {sel.length ? (all ? "all zones" : sel.map((z) => z.replace("PA-", "")).join(" ")) : "no zones selected"}</span></div>
          <div className="line-clamp-2 text-2xs text-ink-3">“{msg.text.replace("{zone}", "the selected area")}”</div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="micro">Repeat</span>
            <SegmentedControl label="Repeat" value={repeat} onChange={setRepeat} options={["1", "2", "3", "4"].map((v) => ({ value: v, label: `×${v}` }))} />
            <Button variant="primary" className="min-w-40" disabled={!canOp || !sel.length || live} onClick={() => paBroadcast(sel, msg, Number(repeat))} reason={!canOp ? "Your role cannot operate the plant" : undefined}>Broadcast</Button>
            <Button icon={Square} disabled={!canOp || !sel.length} onClick={() => paStop(sel)} reason={!canOp ? "Your role cannot operate the plant" : undefined}>Stop</Button>
          </div>
        </div>
        <div className="flex min-w-0 grow-10 basis-0 flex-col justify-between gap-2 border-l border-line pl-3">
          <div className="flex items-center justify-between">
            <span className="micro">Live page</span>
            <span className="micro">{live ? (mode === "mic" ? "microphone" : mode === "sim" ? "no microphone — simulated" : "…") : "off"}</span>
          </div>
          <Vu level={live ? level : 0} />
          <Button pressed={live} icon={live ? MicOff : Mic} disabled={!canOp} reason="Your role cannot operate the plant" onClick={goLive}>{live ? "End live page" : "Start live page"}</Button>
        </div>
      </div>
    </WsLayout>
  );
}
