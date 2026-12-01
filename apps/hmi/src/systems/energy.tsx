"use client";
// Energy: live single-line diagram, supply & feeders, gensets & solar, consumption.
import { Crosshair, Play, Square } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { DeviceDef, Registry } from "@bms/shared";
import { CONTRACT_DEMAND_KW, GENSET_FUEL, MDI_TARGET_KW, SLD_NODES, SUB_DBS, TARIFF_PKR_PER_KWH, type SldNode } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { writePoint } from "@/data/commands";
import { simNow, useLive } from "@/data/live";
import { tags, useStr, useTagVersion } from "@/data/tags";
import { dateTime, fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { chartTheme, EChart } from "@/ui/EChart";
import { RunSteps } from "./fire";
import { DiagramFrame, DText } from "./diagram";
import { openWs, RailCard, useApi, useTick, WsLaunch, WsLayout } from "./kit";
import { roomSubDb } from "@/scene/overlay";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, roomSub, Section } from "./shared";
import { AnalogBar, Bar, Button, Card, cx, EmptyState, Gauge, Kv, Led, ListRow, PageDots, rootPx, SegmentedControl, Sparkline, Stat, StateChip, StateChip as UiStateChip, textClass, Tile, Tooltip, usePaged, usePoint, useSize, useWritable } from "@/ui";

// ---------------------------------------------------------------- ids & helpers
const ID = {
  grid: "SITE.WAPDA.EN.GRID", vcb: "SITE.WAPDA.EN.VCB01", tx: "SITE.TX.EN.TX01",
  acbI1: "RF.LV.EN.ACBI1", acbI2: "RF.LV.EN.ACBI2", acbG1: "SITE.GEN.EN.ACBG1", acbG2: "SITE.GEN.EN.ACBG2",
  gen1: "SITE.GEN.EN.GEN1", gen2: "SITE.GEN.EN.GEN2", busG: "SITE.GEN.EN.BUSG", busLV: "RF.LV.EN.BUSLV",
  inv1: "RF.LV.EN.INV1", inv2: "RF.LV.EN.INV2", pvCb: "RF.LV.EN.MCCBPV", pfi: "RF.LV.EN.PFI",
  emI1: "RF.LV.EN.EMI1", emI2: "RF.LV.EN.EMI2", emPV: "RF.LV.EN.EMPV",
  upsGF: "GF.UPS.EN.UPS1", upsFF: "FF.IT.EN.UPS2",
};
const NODE: Record<string, SldNode> = Object.fromEntries(SLD_NODES.map((n) => [n.id, n]));
const FEEDERS = SLD_NODES.filter((n) => /\.F\d\d$/.test(n.id));
const BLENDED_TARIFF = (TARIFF_PKR_PER_KWH.peak * 5 + TARIFF_PKR_PER_KWH.offPeak * 19) / 24;
const n = (id: string, k: string) => tags.num(`${id}.${k}`);
const s = (id: string, k: string) => tags.str(`${id}.${k}`);
const GEN_LIVE = new Set(["running", "on-load", "cooldown"]);
/** meter measuring a breaker (SLD branch or sub-board CB) */
const meterOf = (id: string) => NODE[id]?.meter ?? (id.endsWith("CB") ? id.slice(0, -2) : undefined);
const kwNow = () => n(ID.emI1, "kw") + n(ID.emI2, "kw");
const pvNow = () => n(ID.inv1, "kw") + n(ID.inv2, "kw");
const select = (reg: Registry | null, id: string) => { const d = reg?.deviceById.get(id); if (d) useView.getState().selectDevice(d.id, d.floor, d.room); };

/** supply situation derived from breaker states (mirrors the ATS sequence CE-02) */
export function supplyState(): { label: string; tone?: string; detail: string } {
  const live = tags.bool(`${ID.busLV}.live`);
  const gridOk = s(ID.grid, "status") === "available";
  const i1 = s(ID.acbI1, "state") === "closed", i2 = s(ID.acbI2, "state") === "closed";
  const gens = [ID.gen1, ID.gen2].map((g) => s(g, "status"));
  if (!live && gens.some((g) => g === "cranking" || g === "running")) return { label: "TRANSFERRING", tone: "var(--p2-text)", detail: "Gensets starting · ATS in progress" };
  if (!live) return { label: "NO SUPPLY", tone: "var(--p1-text)", detail: gridOk ? "LV bus dead" : "WAPDA outage" };
  if (i2) return { label: "ON GENERATOR", tone: "var(--p2-text)", detail: `${gens.filter((g) => g === "on-load").length} genset(s) on load${gridOk ? " · WAPDA back, retransfer pending" : " · WAPDA outage"}` };
  if (i1) return { label: "GRID", detail: `WAPDA ${fmt(n(ID.grid, "kv"), 2)} kV · TX ${fmt(n(ID.tx, "load"), 0)} % loaded` };
  return { label: "UNKNOWN", detail: "" };
}

// ---------------------------------------------------------------- controls
function BreakerControls({ id }: { id: string }) {
  const p = usePoint(`${id}.state`);
  const ok = useWritable(p);
  const st = useStr(`${id}.state`);
  const tag = useLive((x) => x.registry?.deviceById.get(id)?.tag ?? id);
  if (!p?.writable) return <div className="text-2xs text-ink-3">Status only — operated at the MV panel</div>;
  return (
    <div className="flex gap-1.5">
      <Button className="flex-1" disabled={!ok || st === "closed"} onClick={() => writePoint(`${id}.state`, "closed", `${tag} · CLOSE`)}>Close</Button>
      <Button variant="danger" className="flex-1" disabled={!ok || st !== "closed"} onClick={() => writePoint(`${id}.state`, "open", `${tag} · OPEN`)}>Open</Button>
      {!ok && <span className="self-center text-2xs text-ink-3">Supervisor</span>}
    </div>
  );
}

function GenControls({ id }: { id: string }) {
  const p = usePoint(`${id}.run`);
  const ok = useWritable(p);
  const st = useStr(`${id}.status`);
  const tag = useLive((x) => x.registry?.deviceById.get(id)?.tag ?? id);
  const running = GEN_LIVE.has(st) || st === "cranking";
  return (
    <div className="flex gap-1.5">
      <Button icon={Play} className="flex-1" disabled={!ok || running} onClick={() => writePoint(`${id}.run`, true, `${tag} · START`)}>Start</Button>
      <Button variant="danger" icon={Square} className="flex-1" disabled={!ok || !running || st === "cooldown"} onClick={() => writePoint(`${id}.run`, false, `${tag} · STOP`)}>Stop</Button>
    </div>
  );
}

// ---------------------------------------------------------------- meter & faceplates
function PhaseTable({ id }: { id: string }) {
  return (
    <div className="grid grid-cols-4 gap-x-2 text-xs">
      <span className="micro" /><span className="micro text-right">L1</span><span className="micro text-right">L2</span><span className="micro text-right">L3</span>
      <span className="text-ink-3">V (L-N)</span>{["va", "vb", "vc"].map((k) => <span key={k} className="num text-right">{fmt(n(id, k), 1)}</span>)}
      <span className="text-ink-3">A</span>{["ia", "ib", "ic"].map((k) => <span key={k} className="num text-right">{fmt(n(id, k), 1)}</span>)}
    </div>
  );
}

function MeterBlock({ id, spark = true }: { id: string; spark?: boolean }) {
  useTagVersion(800);
  const load = n(id, "load");
  return (
    <>
      <div className="flex flex-none items-end justify-between gap-2">
        <div>
          <div className="micro">Active power</div>
          <div className="big num text-display-lg">{fmt(n(id, "kw"), 1)}<span className="ml-1 text-base text-ink-3">kW</span></div>
        </div>
        <div className="w-28 text-right">
          <div className={cx("num text-xs", load >= 100 ? "text-p1-text" : load >= 90 ? "text-p2-text" : undefined)}>{fmt(load, 0)} % load</div>
          <Bar height={6} value={load} max={120} warn={90} alarm={100} />
        </div>
      </div>
      <div className="flex-none"><PhaseTable id={id} /></div>
      {spark && <Section title="Power · 6 h"><Sparkline point={`${id}.kw`} hours={6} height={36} /></Section>}
      <Section title="Meter">
        <Kv label="Reactive · PF">{fmt(n(id, "kvar"), 1)} kVAr · {fmt(n(id, "pf"), 3)}</Kv>
        <Kv label="V (L-L) · Hz">{fmt(n(id, "vll"), 0)} V · {fmt(n(id, "hz"), 2)} Hz</Kv>
        <Kv label="Demand (15 min)">{fmt(n(id, "demand"), 1)} kW</Kv>
        <Kv label="MDI this month">{fmt(n(id, "mdi"), 1)} kW <span className="text-ink-3">{s(id, "mdiAt")}</span></Kv>
        <Kv label="Energy import">{fmt(n(id, "kwh"), 0)} kWh</Kv>
      </Section>
    </>
  );
}

function MeterFace({ d }: { d: DeviceDef }) {
  const sub = SUB_DBS.find((x) => x.id === d.id);
  return (
    <ContextShell micro={sub ? `Sub-board · ${sub.rating} A · ${sub.desc}` : `Energy meter · Modbus RTU`} title={sub?.label ?? d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <MeterBlock id={d.id} />
      {sub && <Section title={`Incoming breaker · ${sub.label}`}><div className="mb-1.5 flex items-center justify-between text-xs"><span className="text-ink-3">State</span><StateChip state={s(`${d.id}CB`, "state")} /></div><BreakerControls id={`${d.id}CB`} /></Section>}
    </ContextShell>
  );
}

function BreakerFace({ d }: { d: DeviceDef }) {
  useTagVersion(700);
  const st = s(d.id, "state");
  const node = NODE[d.id];
  const meter = meterOf(d.id);
  const rating = Number((d.meta as { rating?: number })?.rating ?? node?.rating ?? 0);
  return (
    <ContextShell micro={`${d.kind.toUpperCase()} · ${rating} A${node?.sub ? ` · ${node.sub}` : ""}`} title={node?.label ?? d.tag} sub={<DeviceHeaderSub d={d} />} right={<StateChip state={st} className="h-[max(24px,1.75rem)] px-2.5 text-xs" />}>
      <Section title="Operate (select-before-operate)">
        <BreakerControls id={d.id} />
        {(d.id === ID.acbI1 || d.id === ID.acbI2) && (
          <div className="mt-2 flex items-center justify-between text-xs"><span className="text-ink-3">Transfer control</span><SegmentedControl point={`${d.id}.mode`} /></div>
        )}
        {(d.id === ID.acbI1 || d.id === ID.acbI2) && <div className="mt-1.5 text-2xs text-ink-3">ACB-I1 and ACB-I2 are electrically interlocked — only one incomer can be closed.</div>}
      </Section>
      {meter ? <MeterBlock id={meter} /> : <div className="text-xs text-ink-3">No meter on this branch.</div>}
    </ContextShell>
  );
}

function GensetPanel({ id, compact }: { id: string; compact?: boolean }) {
  useTagVersion(500);
  const st = s(id, "status");
  const kw = n(id, "kw");
  // three gauges across: their rem size, or less where the panel is narrow (a portrait tablet)
  const [gauges, gsz] = useSize<HTMLDivElement>();
  const full = Math.round((compact ? 6.4 : 7.6) * rootPx());
  const gs = gsz.w > 0 ? Math.min(full, Math.floor(gsz.w / 3) - 4) : full;
  return (
    <div className="flex min-h-0 flex-col gap-3 comfortable:gap-2">
      {/* one line where it fits: in a narrow panel the two labels go to screen readers only, and a row that still
          doesn't fit wraps, so the priority control is never clipped */}
      <div className="@container flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <StateChip state={st} className="h-[max(24px,1.75rem)] px-2.5 text-xs" />
        <Led on={tags.bool(`${id}.sync`)} label={<span className="@max-sm:sr-only">Synchronised</span>} />
        <div className="flex-1" />
        <span className="flex items-center gap-2"><span className="micro @max-sm:sr-only">Priority</span><SegmentedControl point={`${id}.priority`} /></span>
      </div>
      <GenControls id={id} />
      <div ref={gauges} className="flex items-start justify-around">
        <Gauge value={kw} max={400} unit="kW" label={`${fmt(n(id, "kva"), 0)} kVA`} size={gs} warn={340} alarm={380} />
        <Gauge value={n(id, "engT")} max={120} unit="°C engine" size={gs} warn={92} alarm={98} />
        <Gauge value={n(id, "oilP")} max={6} unit="bar oil" size={gs} decimals={1} />
      </div>
      <div>
        <div className="flex justify-between text-xs"><span className="text-ink-3">Fuel ({GENSET_FUEL.tankL} L tank)</span><span className="num">{fmt(n(id, "fuelL"), 0)} L · {fmt(n(id, "fuel"), 0)} %</span></div>
        <Bar value={n(id, "fuel")} max={100} height={8} />
        {(() => {
          // F8: hours of running left, at its own load when running, at its share of the building if WAPDA failed now
          const running = ["running", "on-load", "cooldown"].includes(st);
          const h = n(id, "autonomy");
          return <div className="mt-0.5 flex justify-between text-xs"><span className="text-ink-3">{running ? "Lasts at this load" : "Would last if WAPDA failed now"}</span><span className={cx("num", h < 4 ? "text-p3-text" : undefined)}>{h >= 48 ? `${fmt(h / 24, 1)} days` : `${fmt(h, 1)} h`}</span></div>;
        })()}
      </div>
      <div className={`grid gap-x-4 ${compact ? "grid-cols-1" : "grid-cols-2"}`}>
        <Kv label="Output">{fmt(n(id, "v"), 0)} V · {fmt(n(id, "amps"), 0)} A · {fmt(n(id, "hz"), 2)} Hz</Kv>
        <Kv label="Battery">{fmt(n(id, "battV"), 1)} V</Kv>
        <Kv label="Coolant · bearing">{fmt(n(id, "coolT"), 0)} · {fmt(n(id, "bearT"), 0)} °C</Kv>
        <Kv label="Running hours">{fmt(n(id, "hours"), 1)} h</Kv>
        <Kv label="Service due in"><span className={n(id, "service") < 25 ? "text-p4-text" : undefined}>{fmt(n(id, "service"), 0)} h</span></Kv>
      </div>
    </div>
  );
}

function GensetFace({ d }: { d: DeviceDef }) {
  return (
    <ContextShell micro="Diesel generator · 500 kVA prime" title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      <GensetPanel id={d.id} compact />
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

function SimpleFace({ d, micro, children }: { d: DeviceDef; micro: string; children: ReactNode }) {
  return (
    <ContextShell micro={micro} title={NODE[d.id]?.label ?? d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
      {children}
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
    </ContextShell>
  );
}

export function EnergyDevice({ d }: { d: DeviceDef }) {
  useTagVersion(800);
  const id = d.id;
  switch (d.kind) {
    case "meter": return <MeterFace d={d} />;
    case "acb": case "mccb": case "vcb": return <BreakerFace d={d} />;
    case "genset": return <GensetFace d={d} />;
    case "transformer":
      return (
        <SimpleFace d={d} micro="Transformer · 1000 kVA · 11/0.4 kV · ONAN">
          <AnalogBar value={n(id, "load")} max={120} pre={90} alm={100} unit="% load" decimals={1} />
          <Section title="Loading · 6 h"><Sparkline point={`${id}.load`} hours={6} height={36} /></Section>
          <Section title="Transformer"><Kv label="Apparent power">{fmt(n(id, "kva"), 0)} kVA</Kv><Kv label="Oil temperature">{fmt(n(id, "oilT"), 1)} °C</Kv><Kv label="Winding temperature">{fmt(n(id, "windT"), 1)} °C</Kv></Section>
        </SimpleFace>
      );
    case "grid":
      return (
        <SimpleFace d={d} micro="WAPDA 11 kV incoming">
          <div className="flex items-center gap-3"><UiStateChip state={s(id, "status")} size="lg" /><span className="big num text-display">{fmt(n(id, "kv"), 2)}<span className="text-sm text-ink-3"> kV</span></span></div>
          <Section title="Supply"><Kv label="Frequency">{fmt(n(id, "hz"), 2)} Hz</Kv><Kv label="Contract demand">{CONTRACT_DEMAND_KW} kW</Kv></Section>
          <Section title="Voltage · 24 h"><Sparkline point={`${id}.kv`} hours={24} height={36} /></Section>
        </SimpleFace>
      );
    case "busbar":
      return (
        <SimpleFace d={d} micro={NODE[id]?.sub ?? "Busbar"}>
          <Led on={tags.bool(`${id}.live`)} label={tags.bool(`${id}.live`) ? "Energised" : "Dead"} px={14} />
          <Section title="Bus"><Kv label="Voltage (L-L)">{fmt(n(id, "v"), 0)} V</Kv><Kv label="Frequency">{fmt(n(id, "hz"), 2)} Hz</Kv></Section>
          <Section title="Voltage · 6 h"><Sparkline point={`${id}.v`} hours={6} height={36} /></Section>
        </SimpleFace>
      );
    case "inverter":
      return (
        <SimpleFace d={d} micro="Solar inverter · SolaX 60 kW">
          <div className="flex items-center justify-between"><span className="big num text-display-lg">{fmt(n(id, "kw"), 1)}<span className="text-base text-ink-3"> kW</span></span><StateChip state={s(id, "status")} /></div>
          <Section title="Output · 24 h"><Sparkline point={`${id}.kw`} hours={24} height={36} /></Section>
          <Section title="Inverter"><Kv label="Today">{fmt(n(id, "kwhDay"), 1)} kWh</Kv><Kv label="This month">{fmt(n(id, "kwhMonth"), 0)} kWh</Kv><Kv label="Lifetime">{fmt(n(id, "kwhTotal"), 2)} MWh</Kv><Kv label="DC voltage">{fmt(n(id, "dcV"), 0)} V</Kv><Kv label="Grid · temperature">{s(id, "grid")} · {fmt(n(id, "temp"), 0)} °C</Kv></Section>
        </SimpleFace>
      );
    case "pfi":
      return (
        <SimpleFace d={d} micro="Power-factor improvement · 10 × 50 kVAr">
          <div className="flex gap-1">{Array.from({ length: 10 }, (_, i) => <span key={i} className={cx("h-6 flex-1 rounded-xs border border-line-2", i < n(id, "steps") && "bg-ink")} />)}</div>
          <Section title="Bank"><Kv label="Steps in">{n(id, "steps")} / 10</Kv><Kv label="Compensation">{fmt(n(id, "kvar"), 0)} kVAr</Kv><Kv label="Main incomer PF">{fmt(n(ID.emI1, "pf") || n(ID.emI2, "pf"), 3)}</Kv></Section>
          <div className="flex items-center justify-between text-xs"><span className="text-ink-3">Control</span><SegmentedControl point={`${id}.mode`} /></div>
        </SimpleFace>
      );
    case "ups":
      return (
        <SimpleFace d={d} micro="UPS · 15 kVA · critical loads">
          <StateChip state={s(id, "status")} className="h-[max(24px,1.75rem)] px-2.5 text-xs" />
          <Section title="UPS"><Kv label="Load">{fmt(n(id, "load"), 0)} %</Kv><Kv label="Battery">{fmt(n(id, "batt"), 0)} %</Kv><Kv label="Runtime">{fmt(n(id, "runtime"), 0)} min</Kv></Section>
        </SimpleFace>
      );
    default:
      return <SimpleFace d={d} micro={d.kind}><div /></SimpleFace>;
  }
}

// ---------------------------------------------------------------- right panel
function SupplyCard() {
  useTagVersion(700);
  const sup = supplyState();
  const kw = kwNow();
  const pf = s(ID.acbI2, "state") === "closed" ? n(ID.emI2, "pf") : n(ID.emI1, "pf");
  return (
    <Card title="Supply" fit onExpand={openWs("energy.sld")}>
      <div className="flex items-center gap-3">
        <Gauge value={kw} max={CONTRACT_DEMAND_KW} unit="kW demand" label={`of ${CONTRACT_DEMAND_KW} kW contract`} size={Math.round(8.2 * rootPx())} warn={CONTRACT_DEMAND_KW * 0.85} alarm={CONTRACT_DEMAND_KW} />
        <div className="min-w-0 flex-1">
          <div className={cx("num truncate text-lg font-medium tracking-wide", textClass(sup.tone))}>{sup.label}</div>
          <div className="mb-1 truncate text-2xs text-ink-3">{sup.detail}</div>
          <Kv label="Power factor">{fmt(pf, 3)}</Kv>
          <Kv label="Bus">{fmt(n(ID.busLV, "v"), 0)} V · {fmt(n(ID.busLV, "hz"), 2)} Hz</Kv>
          <Kv label="MDI (month)">{fmt(n(ID.emI1, "mdi"), 0)} kW</Kv>
        </div>
      </div>
    </Card>
  );
}

function SourcesCard() {
  const reg = useLive((x) => x.registry);
  useTagVersion(800);
  const row = (id: string, label: string, value: ReactNode, state?: string) => (
    <ListRow key={id} onClick={() => select(reg, id)}>
      <span className="w-[max(4.6rem,66px)] shrink-0 font-semibold">{label}</span>
      <span className="num min-w-0 flex-1 truncate text-ink-2">{value}</span>
      {state && <StateChip state={state} />}
    </ListRow>
  );
  return (
    <Card title="Sources" fit onExpand={openWs("energy.gensets")}>
      {row(ID.grid, "WAPDA", `${fmt(n(ID.grid, "kv"), 2)} kV`, s(ID.grid, "status"))}
      {row(ID.tx, "TX-01", `${fmt(n(ID.tx, "load"), 0)} % · oil ${fmt(n(ID.tx, "oilT"), 0)} °C`)}
      {[ID.gen1, ID.gen2].map((g) => row(g, g.endsWith("1") ? "GEN-1" : "GEN-2", `${fmt(n(g, "kw"), 0)} kW · fuel ${fmt(n(g, "fuel"), 0)} %`, s(g, "status")))}
      {row(ID.inv1, "Solar PV", `${fmt(pvNow(), 1)} kW · ${fmt(n(ID.inv1, "kwhDay") + n(ID.inv2, "kwhDay"), 0)} kWh today`)}
      {[ID.upsGF, ID.upsFF].map((u) => row(u, u === ID.upsGF ? "UPS-GF" : "UPS-FF", `${fmt(n(u, "load"), 0)} % · batt ${fmt(n(u, "batt"), 0)} %`, s(u, "status")))}
    </Card>
  );
}

function FeedersCard({ className }: { className?: string }) {
  const reg = useLive((x) => x.registry);
  useTagVersion(800);
  const pg = usePaged(FEEDERS, 2.35, 0);
  return (
    <Card title={`LV feeders · ${FEEDERS.length}`} className={className} minRows={2} onExpand={openWs("energy.sld")} bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((f) => {
          const m = f.meter!;
          const load = n(m, "load");
          const st = s(f.id, "state");
          return (
            <ListRow key={f.id} className="h-10" onClick={() => select(reg, f.id)}>
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{f.label}</span><span className="block truncate text-2xs text-ink-3">{f.sub}</span></span>
              {st !== "closed" ? <StateChip state={st} /> : (
                <span className="w-24 shrink-0">
                  <span className="num flex justify-between text-2xs"><span>{fmt(n(m, "kw"), 1)} kW</span><span className={load >= 100 ? "text-p1-text" : load >= 90 ? "text-p2-text" : "text-ink-3"}>{fmt(load, 0)}%</span></span>
                  <Bar value={load} max={120} warn={90} alarm={100} height={4} />
                </span>
              )}
            </ListRow>
          );
        })}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

export function EnergyCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <SupplyCard />
      <SourcesCard />
      <FeedersCard className="min-h-0 flex-1" />
    </div>
  );
}

// ---------------------------------------------------------------- left panel
interface Consumption { buckets: { start: number; label: string }[]; rows: Record<string, number[]>; contractDemand: number }
const sum = (a?: number[]) => (a ?? []).reduce((x, y) => x + y, 0);
const midnight = (t: number) => t - ((t + 5 * 3600_000) % 86400_000);

export function EnergyHome() {
  const reg = useLive((x) => x.registry);
  useTagVersion(1000);
  const tick = useTick(60_000);
  const path = useMemo(() => { const now = simNow(); return `/api/energy/consumption?meters=${ID.emI1},${ID.emI2},${ID.emPV}&from=${midnight(now)}&to=${now}&bucket=day`; }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data } = useApi<Consumption>(path);
  const grid = sum(data?.rows[ID.emI1]), gen = sum(data?.rows[ID.emI2]), pv = sum(data?.rows[ID.emPV]);
  const subs = SUB_DBS;
  const pg = usePaged(subs, 2.2, 0);
  return (
    <ContextShell back={false} micro="Modbus RTU · 32 meters" title="Energy" sub="1000 kVA transformer · 2 × 500 kVA gensets · 120 kWp solar">
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Demand">{fmt(kwNow(), 0)}<span className="text-xs text-ink-3"> kW</span></Stat>
        <Stat label="Solar">{fmt(pvNow(), 1)}<span className="text-xs text-ink-3"> kW</span></Stat>
        <Stat label="Power factor">{fmt(n(ID.emI1, "pf") || n(ID.emI2, "pf"), 2)}</Stat>
      </div>
      <Section title="Today">
        <Kv label="Grid import">{fmt(grid, 0)} kWh</Kv>
        <Kv label="Generator">{fmt(gen, 0)} kWh</Kv>
        <Kv label="Solar generation">{fmt(pv, 0)} kWh · {grid + gen + pv > 0 ? Math.round((pv / (grid + gen + pv)) * 100) : 0}% share</Kv>
        <Kv label="Estimated grid cost">PKR {Math.round(grid * BLENDED_TARIFF).toLocaleString()}</Kv>
        <Kv label={`Demand vs MDI target ${MDI_TARGET_KW} kW`}>
          <span className={n(ID.emI1, "demandUse") >= 95 ? "text-p3-text" : undefined}>{fmt(n(ID.emI1, "demand"), 0)} kW · {fmt(n(ID.emI1, "demandUse"), 0)} %</span>
        </Kv>
        <Kv label="Month MDI">{fmt(n(ID.emI1, "mdi"), 0)} kW{s(ID.emI1, "mdiAt") ? ` · ${s(ID.emI1, "mdiAt")}` : ""}</Kv>
      </Section>
      <Section title="Workspaces"><WsLaunch group="energy" /></Section>
      <Section title={`Sub-distribution boards · ${subs.length}`} grow>
        <div ref={pg.ref} className="min-h-0 flex-1">
          {pg.slice.map((b) => {
            const load = n(b.id, "load");
            const st = s(`${b.id}CB`, "state");
            return (
              <ListRow key={b.id} onClick={() => select(reg, b.id)}>
                <span className="w-26 shrink-0 truncate font-medium">{b.label}</span>
                <span className="min-w-0 flex-1 truncate text-2xs text-ink-3">{b.desc}</span>
                {st !== "closed" ? <StateChip state={st} /> : <span className="num w-[max(5.2rem,80px)] shrink-0 whitespace-nowrap text-right">{fmt(n(b.id, "kw"), 1)} kW <span className={load >= 90 ? "text-p2-text" : "text-ink-3"}>{fmt(load, 0)}%</span></span>}
              </ListRow>
            );
          })}
        </div>
        <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
      </Section>
    </ContextShell>
  );
}

export function EnergyRoom({ id }: { id: string }) {
  const r = ROOMS.get(id);
  const reg = useLive((x) => x.registry);
  useTagVersion(800);
  const db = roomSubDb(id);
  const sub = SUB_DBS.find((x) => x.id === db);
  if (!r) return null;
  if (!db || !sub) {
    return (
      <ContextShell micro="Energy" title={r.room.name} sub={roomSub(id)}>
        <div className="text-xs text-ink-3">No metered sub-board is mapped to this space.</div>
      </ContextShell>
    );
  }
  const feeder = NODE[sub.feeder];
  const chain = [
    { id: s(ID.acbI2, "state") === "closed" ? ID.gen1 : ID.tx, label: s(ID.acbI2, "state") === "closed" ? "Generators" : "TX-01", v: `${fmt(kwNow(), 0)} kW` },
    { id: ID.busLV, label: "LV main bus", v: `${fmt(n(ID.busLV, "v"), 0)} V` },
    { id: sub.feeder, label: feeder.label, v: `${fmt(n(feeder.meter!, "kw"), 1)} kW` },
    { id: db, label: sub.label, v: `${fmt(n(db, "kw"), 1)} kW` },
  ];
  return (
    <ContextShell micro={`Supplied by ${sub.label}`} title={r.room.name} sub={roomSub(id)}>
      <Section title="Supply path">
        <div className="flex items-stretch gap-1">
          {chain.map((c, i) => (
            <Tile key={c.id} onClick={() => select(reg, c.id)} className="relative min-w-0 flex-1 px-1.5 py-1">
              <span className="block truncate text-2xs text-ink-3">{c.label}</span>
              <span className="num block truncate text-2xs">{c.v}</span>
              {i < chain.length - 1 && <span className="absolute -right-1.5 top-1/2 z-overlay -translate-y-1/2 text-ink-3">›</span>}
            </Tile>
          ))}
        </div>
      </Section>
      <MeterBlock id={db} spark={false} />
      <Section title={`Incoming breaker · ${sub.label}`}><BreakerControls id={`${db}CB`} /></Section>
    </ContextShell>
  );
}

// ---------------------------------------------------------------- single-line diagram
/** diagram labels: never under 11 px on screen; `minor` ones give way when the whole diagram is shown small */
const T = DText;

function Wire({ d, live, kw = 0, hot }: { d: string; live: boolean; kw?: number; hot?: string }) {
  return (
    <g pointerEvents="none">
      <path d={d} fill="none" stroke={hot ?? (live ? "var(--ink-2)" : "var(--line-2)")} strokeWidth={live ? 2.4 : 1.4} strokeDasharray={live ? undefined : "4 4"} />
      {live && kw > 0.5 && <path d={d} fill="none" stroke={hot ?? "var(--accent)"} strokeWidth={1.6} className={`flow ${kw < 15 ? "slow" : ""}`} />}
    </g>
  );
}

function BreakerSym({ id, x, y, sel, onSel }: { id: string; x: number; y: number; sel: string; onSel: (id: string) => void }) {
  const st = s(id, "state") || "closed";
  const closed = st === "closed", tripped = st === "tripped";
  return (
    <g className="cursor-pointer" onClick={() => onSel(id)}>
      <rect x={x - 13} y={y - 13} width={26} height={26} fill="transparent" />
      <rect x={x - 8} y={y - 8} width={16} height={16} rx={2} fill={closed ? "var(--ink)" : "var(--panel)"} stroke={tripped ? "var(--p1)" : "var(--ink)"} strokeWidth={1.6} />
      {tripped && <path d={`M${x - 5} ${y - 5} L${x + 5} ${y + 5} M${x + 5} ${y - 5} L${x - 5} ${y + 5}`} stroke="var(--p1)" strokeWidth={2} />}
      {sel === id && <rect x={x - 12} y={y - 12} width={24} height={24} rx={3} fill="none" stroke="var(--accent)" strokeWidth={1.6} />}
    </g>
  );
}

function SldDiagram({ sel, onSel }: { sel: string; onSel: (id: string) => void }) {
  useTagVersion(500);
  const gridOk = s(ID.grid, "status") === "available";
  const vcb = s(ID.vcb, "state") === "closed";
  const tx = gridOk && vcb;
  const i1 = s(ID.acbI1, "state") === "closed", i2 = s(ID.acbI2, "state") === "closed";
  const busLV = tags.bool(`${ID.busLV}.live`);
  const busG = tags.bool(`${ID.busG}.live`);
  const gen = (g: string) => GEN_LIVE.has(s(g, "status"));
  const pv = pvNow();
  const pvIn = s(ID.pvCb, "state") === "closed";
  const kwI1 = n(ID.emI1, "kw"), kwI2 = n(ID.emI2, "kw");
  const pick = (id: string) => () => onSel(id);
  const selRing = (id: string, x: number, y: number, r: number) => sel === id && <circle cx={x} cy={y} r={r + 5} fill="none" stroke="var(--accent)" strokeWidth={1.6} />;
  const genSym = (id: string, x: number, label: string) => {
    const st = s(id, "status");
    const live = gen(id);
    return (
      <g className="cursor-pointer" onClick={pick(id)}>
        <circle cx={x} cy={36} r={18} fill="var(--panel)" stroke={st === "fault" ? "var(--p1)" : live ? "var(--ink)" : "var(--line-2)"} strokeWidth={live ? 2.2 : 1.4} />
        <T x={x} y={41} size={14} anchor="middle" weight={600} color={live ? "var(--ink)" : "var(--ink-3)"}>G</T>
        {selRing(id, x, 36, 18)}
        <T x={x + 26} y={30} size={11} weight={600}>{label}</T>
        <T x={x + 26} y={44} size={10} color={st === "cranking" ? "var(--p2-text)" : "var(--ink-3)"}>{st}</T>
        <T x={x + 26} y={57} size={10} color="var(--ink-2)" mono>{fmt(n(id, "kw"), 0)} kW</T>
      </g>
    );
  };
  return (
    <DiagramFrame w={1000} h={500} label="Live single-line diagram">
      {/* ---- utility side ---- */}
      <Wire d="M70 50 L70 88" live={gridOk} kw={kwI1} />
      <Wire d="M70 104 L70 146" live={tx} kw={kwI1} />
      <Wire d="M70 186 L70 228" live={tx} kw={kwI1} />
      <Wire d="M70 244 L70 300" live={tx && i1} kw={kwI1} />
      <g className="cursor-pointer" onClick={pick(ID.grid)}>
        <circle cx={70} cy={36} r={14} fill="var(--panel)" stroke={gridOk ? "var(--ink)" : "var(--p1)"} strokeWidth={2} />
        <T x={70} y={41} size={14} anchor="middle" color={gridOk ? "var(--ink)" : "var(--p1-text)"}>~</T>
        {selRing(ID.grid, 70, 36, 14)}
        <T x={92} y={32} weight={600}>WAPDA 11 kV</T>
        <T x={92} y={46} size={10} color={gridOk ? "var(--ink-3)" : "var(--p1-text)"} mono>{gridOk ? `${fmt(n(ID.grid, "kv"), 2)} kV · ${fmt(n(ID.grid, "hz"), 2)} Hz` : "OUTAGE"}</T>
      </g>
      <BreakerSym id={ID.vcb} x={70} y={96} sel={sel} onSel={onSel} />
      <T x={88} y={100} size={10} color="var(--ink-3)">RVB VCB 630 A</T>
      <g className="cursor-pointer" onClick={pick(ID.tx)}>
        <circle cx={70} cy={158} r={12} fill="none" stroke={tx ? "var(--ink)" : "var(--line-2)"} strokeWidth={1.8} />
        <circle cx={70} cy={174} r={12} fill="none" stroke={tx ? "var(--ink)" : "var(--line-2)"} strokeWidth={1.8} />
        {selRing(ID.tx, 70, 166, 20)}
        <T x={92} y={160} weight={600}>TX-01 1000 kVA</T>
        <T x={92} y={174} size={10} color="var(--ink-3)" mono>{fmt(n(ID.tx, "load"), 0)}% · oil {fmt(n(ID.tx, "oilT"), 0)}°C</T>
      </g>
      <BreakerSym id={ID.acbI1} x={70} y={236} sel={sel} onSel={onSel} />
      <T x={88} y={232} weight={600}>ACB-I1</T>
      <T x={88} y={246} size={10} color="var(--ink-3)" mono>{fmt(kwI1, 0)} kW · PF {fmt(n(ID.emI1, "pf"), 2)}</T>

      {/* ---- generator side ---- */}
      <Wire d="M300 54 L300 96" live={gen(ID.gen1)} kw={n(ID.gen1, "kw")} />
      <Wire d="M430 54 L430 96" live={gen(ID.gen2)} kw={n(ID.gen2, "kw")} />
      <Wire d="M300 112 L300 160" live={gen(ID.gen1) && s(ID.acbG1, "state") === "closed"} kw={n(ID.gen1, "kw")} />
      <Wire d="M430 112 L430 160" live={gen(ID.gen2) && s(ID.acbG2, "state") === "closed"} kw={n(ID.gen2, "kw")} />
      {genSym(ID.gen1, 300, "GEN-1")}
      {genSym(ID.gen2, 430, "GEN-2")}
      <BreakerSym id={ID.acbG1} x={300} y={104} sel={sel} onSel={onSel} />
      <BreakerSym id={ID.acbG2} x={430} y={104} sel={sel} onSel={onSel} />
      <T x={316} y={108} size={10} color="var(--ink-3)">ACB-G1</T>
      <T x={446} y={108} size={10} color="var(--ink-3)">ACB-G2</T>
      <line x1={280} y1={160} x2={460} y2={160} stroke={busG ? "var(--ink)" : "var(--line-2)"} strokeWidth={busG ? 5 : 3} strokeLinecap="round" className="cursor-pointer" onClick={pick(ID.busG)} />
      <T x={470} y={164} size={10} color="var(--ink-3)">SYNCH BUS {busG ? `${fmt(n(ID.busG, "v"), 0)} V` : "dead"}</T>
      <Wire d="M365 160 L365 228" live={busG} kw={kwI2} />
      <Wire d="M365 244 L365 300" live={busG && i2} kw={kwI2} />
      <BreakerSym id={ID.acbI2} x={365} y={236} sel={sel} onSel={onSel} />
      <T x={383} y={232} weight={600}>ACB-I2</T>
      <T x={383} y={246} size={10} color="var(--ink-3)" mono>{fmt(kwI2, 0)} kW</T>
      {/* electrical interlock between incomers */}
      <path d="M80 236 L353 236" stroke="var(--ink-3)" strokeWidth={1} strokeDasharray="2 4" fill="none" />
      <T x={216} y={229} size={10} anchor="middle" color="var(--ink-3)" minor>ELECTRICAL INTERLOCK</T>

      {/* ---- solar ---- */}
      {[ID.inv1, ID.inv2].map((id, i) => {
        const x = i ? 930 : 840;
        const kw = n(id, "kw");
        return (
          <g key={id}>
            <Wire d={`M${x} 50 L${x} 112 L885 112`} live={kw > 0} kw={kw} />
            <g className="cursor-pointer" onClick={pick(id)}>
              <rect x={x - 16} y={22} width={32} height={26} rx={3} fill="var(--panel)" stroke={s(id, "status") === "fault" ? "var(--p3)" : kw > 0 ? "var(--ink)" : "var(--line-2)"} strokeWidth={1.8} />
              <T x={x} y={39} size={11} anchor="middle">≂</T>
              {sel === id && <rect x={x - 20} y={18} width={40} height={34} rx={4} fill="none" stroke="var(--accent)" strokeWidth={1.6} />}
              <T x={x} y={14} size={10} anchor="middle" weight={600}>{i ? "INV-2" : "INV-1"}</T>
            </g>
            <T x={x} y={64} size={10} anchor="middle" color="var(--ink-3)" mono>{fmt(kw, 1)} kW</T>
          </g>
        );
      })}
      <Wire d="M885 112 L885 142" live={pv > 0} kw={pv} />
      <Wire d="M885 158 L885 300" live={pv > 0 && pvIn && busLV} kw={pv} />
      <BreakerSym id={ID.pvCb} x={885} y={150} sel={sel} onSel={onSel} />
      <T x={903} y={146} size={10} weight={600}>PV IN</T>
      <T x={903} y={159} size={10} color="var(--ink-3)" mono>{fmt(pv, 1)} kW</T>

      {/* ---- LV main bus ---- */}
      <line x1={40} y1={300} x2={975} y2={300} stroke={busLV ? "var(--ink)" : "var(--p1)"} strokeWidth={6} strokeLinecap="round" className="cursor-pointer" onClick={pick(ID.busLV)} />
      <T x={560} y={290} size={10} color={busLV ? "var(--ink-3)" : "var(--p1-text)"}>LV MAIN BUS · {busLV ? `${fmt(n(ID.busLV, "v"), 0)} V · ${fmt(n(ID.busLV, "hz"), 2)} Hz` : "DEAD"}</T>

      {/* ---- outgoing feeders ---- */}
      {FEEDERS.map((f) => {
        const m = f.meter!;
        const st = s(f.id, "state");
        const live = busLV && st === "closed";
        const kw = n(m, "kw");
        const load = n(m, "load");
        const hot = load >= 100 ? "var(--p1)" : load >= 90 ? "var(--p2)" : undefined;
        const hotText = load >= 100 ? "var(--p1-text)" : load >= 90 ? "var(--p2-text)" : undefined;
        // on the diagram a feeder shows what it supplies ("HVAC GF"); its rating is in the inspector
        const [rating, purpose] = (f.sub ?? "").split(" · ");
        return (
          <g key={f.id}>
            <Wire d={`M${f.x} 303 L${f.x} 364`} live={busLV} kw={live ? kw : 0} />
            <Wire d={`M${f.x} 380 L${f.x} 470`} live={live} kw={kw} hot={live ? hot : undefined} />
            <BreakerSym id={f.id} x={f.x} y={372} sel={sel} onSel={onSel} />
            <g className="cursor-pointer" onClick={pick(f.id)}>
              <rect x={f.x - 34} y={386} width={68} height={70} fill="transparent" />
              <T x={f.x} y={398} size={10} anchor="middle" weight={600}>{f.label}</T>
              {purpose ? <T x={f.x} y={410} size={10} anchor="middle" color="var(--ink-3)">{purpose}</T> : <T x={f.x} y={410} size={10} anchor="middle" color="var(--ink-3)" minor>{rating}</T>}
              <T x={f.x} y={426} size={11} anchor="middle" mono color={hotText ?? "var(--ink)"}>{live ? fmt(kw, 1) : "—"}</T>
              <rect x={f.x - 26} y={432} width={52} height={4} rx={2} fill="var(--line)" />
              <rect x={f.x - 26} y={432} width={Math.max(0, Math.min(1, load / 120)) * 52} height={4} rx={2} fill={hot ?? "var(--ink-2)"} />
              <T x={f.x} y={449} size={10} anchor="middle" color={hotText ?? "var(--ink-3)"} mono>{live ? `${fmt(load, 0)}%` : st}</T>
            </g>
          </g>
        );
      })}
      {/* PFI bank */}
      <Wire d="M940 303 L940 362" live={busLV} />
      <g className="cursor-pointer" onClick={pick(ID.pfi)}>
        <rect x={922} y={360} width={36} height={26} fill="transparent" />
        <line x1={928} y1={366} x2={952} y2={366} stroke="var(--ink)" strokeWidth={2} />
        <line x1={928} y1={374} x2={952} y2={374} stroke="var(--ink)" strokeWidth={2} />
        {sel === ID.pfi && <rect x={922} y={358} width={36} height={24} rx={3} fill="none" stroke="var(--accent)" strokeWidth={1.6} />}
        <T x={940} y={398} size={10} anchor="middle" weight={600}>PFI BANK</T>
        <T x={940} y={410} size={10} anchor="middle" color="var(--ink-3)" minor>500 kVAr</T>
        <T x={940} y={426} size={11} anchor="middle" mono>{n(ID.pfi, "steps")}/10</T>
        <T x={940} y={440} size={10} anchor="middle" color="var(--ink-3)" mono minor>{fmt(n(ID.pfi, "kvar"), 0)} kVAr</T>
      </g>
      <T x={40} y={492} size={10} color="var(--ink-3)" minor>■ closed  □ open  ⊠ tripped · animated lines carry power · click any element to inspect or operate</T>
    </DiagramFrame>
  );
}

function SldInspector({ id }: { id: string }) {
  const reg = useLive((x) => x.registry);
  useTagVersion(700);
  const d = reg?.deviceById.get(id);
  const node = NODE[id];
  if (!d) return <RailCard title="Inspector"><EmptyState variant="text">Select an element</EmptyState></RailCard>;
  const isBreaker = ["acb", "mccb", "vcb"].includes(d.kind);
  const meter = meterOf(id);
  const subs = SUB_DBS.filter((x) => x.feeder === id);
  return (
    <RailCard title={d.kind.toUpperCase()} right={isBreaker ? <StateChip state={s(id, "state")} /> : d.kind === "genset" ? <StateChip state={s(id, "status")} /> : undefined}>
      <div className="big text-display-sm">{node?.label ?? d.tag}</div>
      <div className="text-2xs text-ink-3">{node?.sub}</div>
      {isBreaker && <BreakerControls id={id} />}
      {d.kind === "genset" && <GenControls id={id} />}
      {meter && (
        <div>
          <Kv label="Power">{fmt(n(meter, "kw"), 1)} kW</Kv>
          <Kv label="Current (avg)">{fmt((n(meter, "ia") + n(meter, "ib") + n(meter, "ic")) / 3, 0)} A</Kv>
          <Kv label="Loading · PF">{fmt(n(meter, "load"), 0)} % · {fmt(n(meter, "pf"), 2)}</Kv>
          {typeof tags.get(`${meter}.eta`) === "number" && <Kv label="Forecast"><span className="text-p3-text">full load in about {fmt(n(meter, "eta"), 0)} min</span></Kv>}
        </div>
      )}
      {subs.length > 0 && (
        <div className="min-h-0 flex-1 overflow-hidden">
          <div className="micro mb-1">Sub-boards</div>
          {subs.map((b) => (
            <ListRow key={b.id} className="justify-between text-2xs" onClick={() => select(reg, b.id)}>
              <span className="truncate">{b.label}</span>
              <span className="num shrink-0">{fmt(n(b.id, "kw"), 1)} kW</span>
            </ListRow>
          ))}
        </div>
      )}
      <Button icon={Crosshair} className="mt-auto" onClick={() => select(reg, id)}>Details &amp; locate</Button>
    </RailCard>
  );
}

export function EnergySldWorkspace() {
  const [sel, setSel] = useState<string>(ID.acbI1);
  useTagVersion(1000);
  const sup = supplyState();
  return (
    <WsLayout rail={<SldInspector id={sel} />}>
      <div className="flex flex-none flex-wrap items-center gap-x-6 gap-y-1">
        <div><span className="micro">Source</span> <span className={cx("num ml-1 font-medium", textClass(sup.tone))}>{sup.label}</span></div>
        <div className="text-xs text-ink-3">{sup.detail}</div>
        <div className="flex-1" />
        <div className="num text-xs">Demand <span className="text-ink">{fmt(kwNow(), 0)} kW</span> · PV <span className="text-ink">{fmt(pvNow(), 1)} kW</span> · PFI {n(ID.pfi, "steps")}/10</div>
      </div>
      <div className="panel min-h-0 flex-1 p-2"><SldDiagram sel={sel} onSel={setSel} /></div>
    </WsLayout>
  );
}

// ---------------------------------------------------------------- standby & solar
const ATS_STEPS = ["Grid normal", "Supply lost", "Gensets start", "Sync & close", "On generator", "Retransfer"];
function atsIndex(): number {
  const sup = supplyState();
  const gridOk = s(ID.grid, "status") === "available";
  if (sup.label === "GRID") return [ID.gen1, ID.gen2].some((g) => s(g, "status") === "cooldown") ? 5 : 0;
  if (sup.label === "TRANSFERRING") return [ID.gen1, ID.gen2].some((g) => tags.bool(`${g}.sync`)) ? 3 : 2;
  if (sup.label === "ON GENERATOR") return gridOk ? 5 : 4;
  return 1;
}

interface Hist { t: number[]; series: Record<string, (number | null)[]> }
function PvChart() {
  const tick = useTick(60_000);
  const theme = useView((x) => x.theme);
  const path = useMemo(() => { const to = simNow(), from = to - 24 * 3600_000; return `/api/history?points=${ID.emI1}.kw,${ID.emI2}.kw,${ID.emPV}.kw&from=${from}&to=${to}&step=900000`; }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data } = useApi<Hist>(path);
  const option = useMemo(() => {
    if (!data) return {};
    const th = chartTheme();
    const lbl = (t: number) => { const d = new Date(t + 5 * 3600_000); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
    const pv = (data.series[`${ID.emPV}.kw`] ?? []).map((v) => (v == null ? null : Math.abs(v)));
    const load = data.t.map((_, i) => { const a = data.series[`${ID.emI1}.kw`]?.[i], b = data.series[`${ID.emI2}.kw`]?.[i]; return a == null && b == null ? null : (a ?? 0) + (b ?? 0) + (pv[i] ?? 0); });
    return {
      textStyle: th.textStyle, grid: { ...th.grid, top: 28 }, tooltip: th.tooltip,
      legend: { top: 0, right: 0, textStyle: { color: th.textStyle.color, fontSize: 11 }, itemWidth: 10, itemHeight: 8 },
      xAxis: { type: "category", data: data.t.map(lbl), ...th.axis, axisLabel: { ...th.axis.axisLabel, interval: 11 } },
      yAxis: { type: "value", name: "kW", nameTextStyle: { color: th.axis.axisLabel.color, fontSize: 11 }, ...th.axis },
      series: [
        { name: "Building load", type: "line", smooth: true, symbol: "none", lineStyle: { width: 1.5, color: th.series[0] }, data: load },
        { name: "Solar", type: "line", smooth: true, symbol: "none", lineStyle: { width: 1.2, color: th.series[2] }, areaStyle: { opacity: 0.22, color: th.series[2] }, data: pv },
      ],
    };
  }, [data, theme]);
  return <EChart option={option} />;
}

interface Outage { id: string; start: number; transferS?: number; end?: number; onGenAt?: number; fuelUsedL?: number; synthetic?: boolean }
/** F8: WAPDA outages with the transfer time judged against the 10 s target (NFPA 110 Type 10), newest first */
function OutageCard() {
  const tick = useTick(15_000);
  const path = useMemo(() => `/api/energy/outages?t=${tick}`, [tick]);
  const { data } = useApi<{ current: Outage | null; recent: Outage[]; targetTransferS: number }>(path);
  const target = data?.targetTransferS ?? 10;
  const recent = data?.recent ?? [];
  const month = recent.filter((o) => o.start > simNow() - 30 * 86400_000);
  const transfers = month.map((o) => o.transferS).filter((x): x is number => typeof x === "number");
  const dur = (o: Outage) => (o.end ? Math.round((o.end - o.start) / 60_000) : Math.round((simNow() - o.start) / 60_000));
  const cur = data?.current;
  return (
    <Card title="WAPDA outages" actions={<span className="micro">target ≤ {target} s</span>} fit className="flex-none">
      {cur && (
        <div className="text-xs font-medium text-p2-text">
          Outage now · {cur.transferS !== undefined ? `on generator after ${cur.transferS} s` : "transferring…"} · {dur(cur)} min
        </div>
      )}
      <div>
        {recent.slice(0, 4).map((o) => (
          <div key={o.id} className="flex items-baseline justify-between gap-2 border-b border-line py-1 text-xs">
            <span className="num min-w-0 truncate text-ink-2">{dateTime(o.start)}</span>
            <span className={cx("num shrink-0", (o.transferS ?? 0) > target ? "text-p2-text" : undefined)} title="Time without power until the generators carried the load">{o.transferS !== undefined ? `${o.transferS} s` : "—"}</span>
            <span className="num shrink-0 text-ink-3">{dur(o)} min · {o.fuelUsedL ?? 0} L</span>
          </div>
        ))}
        {!recent.length && <div className="text-xs text-ink-3">No outages recorded</div>}
      </div>
      {transfers.length > 0 && (
        <div className="text-2xs text-ink-3">
          30 days: {month.length} outage{month.length === 1 ? "" : "s"} · transfer {fmt(transfers.reduce((a, b) => a + b, 0) / transfers.length, 1)} s on average, {transfers.filter((x) => x > target).length} over target
          {month.some((o) => o.synthetic) ? " · includes the demo's made-up history" : ""}
        </div>
      )}
    </Card>
  );
}

/** S10: the transfer controller's timers, as it reports them (configured values until it is connected) */
function AtsTimersLine() {
  const ats = "RF.LV.EN.ATS01";
  const t = (k: string) => n(ats, k);
  const ret = t("tRetransfer");
  const dur = (sec: number) => (!Number.isFinite(sec) ? "--" : sec >= 120 ? `${fmt(sec / 60, sec % 60 ? 1 : 0)} min` : `${fmt(sec, sec < 10 ? 1 : 0)} s`);
  return (
    <Tooltip content="The transfer controller's own timers; until it is connected, the configured values">
      <div className="num truncate text-2xs text-ink-3">
      Supply-loss delay {dur(t("tDetect"))} · start window {dur(t("tStart"))} · close {dur(t("tClose"))} · back to WAPDA after {dur(ret)} stable · neutral {dur(t("tNeutral"))} · cool-down {dur(t("tCooldown"))}
      {ret < 60 ? " · demo timing (site practice keeps the load on generator 5–30 min)" : ""}
      </div>
    </Tooltip>
  );
}

export function GensetsWorkspace() {
  const ce = useLive((x) => x.ce);
  useTagVersion(800);
  const run = ce.find((r) => r.rule === "CE-02");
  const step = atsIndex();
  return (
    <WsLayout rail={<div className="flex min-h-0 flex-1 flex-col gap-3"><div className="min-h-0 flex-1"><RunSteps run={run} /></div><OutageCard /></div>}>
      <div className="panel flex flex-none flex-col gap-1.5 p-3">
        <div className="flex items-center gap-2">
          <span className="micro shrink-0">ATS · CE-02</span>
          {ATS_STEPS.map((t, i) => (
            <span key={t} className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className={cx("grid h-5 w-5 shrink-0 place-items-center rounded-full text-2xs font-semibold", i === step ? (i === 0 ? "bg-ink text-ink-inv" : "bg-p2 text-ink-inv") : i < step ? "bg-ink-3 text-ink-inv" : "border border-line-2 text-ink-3")}>{i + 1}</span>
              <span className={`truncate text-2xs ${i === step ? "font-semibold text-ink" : "text-ink-3"}`}>{t}</span>
            </span>
          ))}
        </div>
        <AtsTimersLine />
      </div>
      {/* the generators never shrink below their content; the solar panel's chart takes what is left */}
      <div className="grid min-h-min grow-3 basis-0 grid-cols-2 gap-3">
        {[ID.gen1, ID.gen2].map((g) => (
          <div key={g} className="panel flex min-h-0 flex-col gap-2 overflow-hidden p-3">
            <div className="flex items-baseline justify-between"><span className="big text-display-sm">{g.endsWith("1") ? "GEN-1" : "GEN-2"}</span><span className="micro">500 kVA · 400 V · prime</span></div>
            <GensetPanel id={g} />
          </div>
        ))}
      </div>
      <div className="panel flex min-h-0 grow-2 basis-0 gap-3 p-3">
        <div className="flex min-w-52 grow-11 basis-0 flex-col gap-1">
          <div className="micro">Solar PV · 120 kWp · 2 × SolaX 60 kW</div>
          <div className="big num text-display">{fmt(pvNow(), 1)}<span className="text-sm text-ink-3"> kW</span></div>
          {[ID.inv1, ID.inv2].map((id) => (
            <Kv key={id} label={`${id.endsWith("1") ? "INV-1" : "INV-2"} · ${s(id, "status")}`}>{fmt(n(id, "kw"), 1)} kW · {fmt(n(id, "kwhDay"), 0)} kWh</Kv>
          ))}
          <Kv label="This month">{fmt(n(ID.inv1, "kwhMonth") + n(ID.inv2, "kwhMonth"), 0)} kWh</Kv>
        </div>
        <div className="min-h-0 min-w-0 grow-29 basis-0"><PvChart /></div>
      </div>
    </WsLayout>
  );
}

// ---------------------------------------------------------------- consumption
type Range = "day" | "month" | "year";
export function EnergyConsumptionWorkspace() {
  const [range, setRange] = useState<Range>("month");
  const tick = useTick(120_000);
  const theme = useView((x) => x.theme);
  const { from, to, bucket } = useMemo(() => {
    const now = simNow();
    if (range === "day") return { from: midnight(now), to: now, bucket: "hour" as const };
    if (range === "month") return { from: midnight(now) - 29 * 86400_000, to: now, bucket: "day" as const };
    const d = new Date(now + 5 * 3600_000);
    return { from: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 11, 1) - 5 * 3600_000, to: now, bucket: "month" as const };
  }, [range, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const src = useApi<Consumption>(`/api/energy/consumption?meters=${ID.emI1},${ID.emI2},${ID.emPV}&from=${from}&to=${to}&bucket=${bucket}`);
  const fdr = useApi<Consumption>(`/api/energy/consumption?meters=${FEEDERS.map((f) => f.meter).join(",")}&from=${from}&to=${to}&bucket=${range === "day" ? "day" : range === "month" ? "month" : "month"}`);
  const grid = sum(src.data?.rows[ID.emI1]), gen = sum(src.data?.rows[ID.emI2]), pv = sum(src.data?.rows[ID.emPV]);
  const total = grid + gen + pv;
  const mainOpt = useMemo(() => {
    if (!src.data) return {};
    const th = chartTheme();
    const r = src.data.rows;
    return {
      textStyle: th.textStyle, grid: { ...th.grid, top: 28, left: 52 }, tooltip: th.tooltip,
      legend: { top: 0, right: 0, textStyle: { color: th.textStyle.color, fontSize: 11 }, itemWidth: 10, itemHeight: 8 },
      xAxis: { type: "category", data: src.data.buckets.map((b) => b.label), ...th.axis },
      yAxis: { type: "value", name: "kWh", nameTextStyle: { color: th.axis.axisLabel.color, fontSize: 11 }, ...th.axis },
      series: [
        { name: "Grid", type: "bar", stack: "e", barMaxWidth: 26, itemStyle: { color: th.series[0] }, data: r[ID.emI1] },
        { name: "Generator", type: "bar", stack: "e", barMaxWidth: 26, itemStyle: { color: th.series[1] }, data: r[ID.emI2] },
        { name: "Solar", type: "bar", stack: "e", barMaxWidth: 26, itemStyle: { color: th.series[2] }, data: r[ID.emPV] },
      ],
    };
  }, [src.data, theme]);
  const feederOpt = useMemo(() => {
    if (!fdr.data) return {};
    const th = chartTheme();
    const rows = FEEDERS.map((f) => ({ name: f.label, v: Math.round(sum(fdr.data!.rows[f.meter!])) })).sort((a, b) => a.v - b.v);
    return {
      textStyle: th.textStyle, grid: { left: 92, right: 46, top: 6, bottom: 6, containLabel: false }, tooltip: { ...th.tooltip, trigger: "item" },
      xAxis: { type: "value", show: false },
      yAxis: { type: "category", data: rows.map((r) => r.name), ...th.axis, axisLine: { show: false } },
      series: [{ type: "bar", barMaxWidth: 12, itemStyle: { color: th.series[0], borderRadius: 2 }, label: { show: true, position: "right", color: th.textStyle.color, fontSize: 11, formatter: (p: { value: number }) => p.value.toLocaleString() }, data: rows.map((r) => r.v) }],
    };
  }, [fdr.data, theme]);
  const rangeLabel = range === "day" ? "today, hourly" : range === "month" ? "last 30 days, daily" : "last 12 months, monthly";
  return (
    <WsLayout rail={
      <RailCard title="Totals" right={<span className="micro">{range === "day" ? "today" : range === "month" ? "30 days" : "12 months"}</span>}>
        <div className="big num text-display">{Math.round(total).toLocaleString()}<span className="text-sm text-ink-3"> kWh</span></div>
        <Kv label="Grid import">{Math.round(grid).toLocaleString()} kWh</Kv>
        <Kv label="Generator">{Math.round(gen).toLocaleString()} kWh</Kv>
        <Kv label="Solar">{Math.round(pv).toLocaleString()} kWh</Kv>
        <Kv label="Solar share">{total ? Math.round((pv / total) * 100) : 0} %</Kv>
        <Kv label="Estimated grid cost">PKR {Math.round(grid * BLENDED_TARIFF).toLocaleString()}</Kv>
        <Kv label="MDI this month">{fmt(n(ID.emI1, "mdi"), 0)} kW</Kv>
        <div className="text-2xs text-ink-3">Tariff peak {TARIFF_PKR_PER_KWH.peak} · off-peak {TARIFF_PKR_PER_KWH.offPeak} PKR/kWh (indicative)</div>
      </RailCard>
    }>
      <div className="flex flex-none items-center justify-between">
        <span className="micro">Energy by source · {rangeLabel}</span>
        <SegmentedControl label="Energy period" value={range} onChange={setRange} options={[{ value: "day", label: "Today" }, { value: "month", label: "30 days" }, { value: "year", label: "12 months" }]} />
      </div>
      <div className="panel min-h-0 grow-13 basis-0 p-2">{src.loading && !src.data ? <EmptyState variant="text">Loading…</EmptyState> : <EChart option={mainOpt} />}</div>
      <div className="panel flex min-h-0 grow-10 basis-0 flex-col p-2">
        <div className="micro flex-none px-1">Consumption by feeder · {range === "day" ? "today" : range === "month" ? "30 days" : "12 months"} (kWh)</div>
        <div className="min-h-0 flex-1">{fdr.loading && !fdr.data ? <EmptyState variant="text">Loading…</EmptyState> : <EChart option={feederOpt} />}</div>
      </div>
    </WsLayout>
  );
}
