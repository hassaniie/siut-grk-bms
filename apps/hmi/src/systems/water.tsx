"use client";
// Water: tanks, duty/standby transfer pumps, valves, metering, RO plant and a live P&ID schematic.
import { RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { DeviceDef } from "@bms/shared";
import { deviceAction, useCan } from "@/data/commands";
import { useLive } from "@/data/live";
import { tags, useStr, useTagVersion } from "@/data/tags";
import { fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { DiagramFrame, DText, useDiagramScale } from "./diagram";
import { EventsPaged, openWs, RailCard, WsLaunch, WsLayout, textTone } from "./kit";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, Section } from "./shared";
import { AnalogBar, Bar, Button, Card, cx, EmptyState, Kv, Led, LinkButton, ListRow, SegmentedControl, Sparkline, Stat, StateChip, Switch, textClass, Tooltip } from "@/ui";

const ID = {
  ugt1: "SITE.WH1.WT.UGT1", ugt2: "SITE.WH2.WT.UGT2", oh: "RF.BMW.WT.OHWT",
  p1: "SITE.PMP.WT.P01", p2: "SITE.PMP.WT.P02", v1: "SITE.PMP.WT.V01", v2: "RF.BMW.WT.V02", v3: "SITE.PMP.WT.V03",
  fm1: "RF.BMW.WT.FM01", fm2: "SITE.PMP.WT.FM02", pt: "RF.BMW.WT.PT01", ro: "FF.RO.WT.RO01",
};
const TANKS = [
  { id: ID.ugt1, label: "UGT-01", name: "Underground tank 1", cap: 60 },
  { id: ID.ugt2, label: "UGT-02", name: "Underground tank 2", cap: 60 },
  { id: ID.oh, label: "OHWT-01", name: "Overhead tank (roof)", cap: 22 },
];
/** minutes until low-low from the gateway's forecast (F11); null while the level is not falling */
const etaOf = (id: string) => { const v = tags.get(`${id}.eta`); return typeof v === "number" ? v : null; };
const etaText = (m: number) => (m >= 90 ? `${fmt(m / 60, 1)} h` : `${Math.round(m)} min`);
/**
 * Hours of water at the building's present demand, without municipal supply (F9): everything above low-low with the
 * transfer pumps working, and the overhead tank alone (what the wards have if the pumps are down).
 */
function waterAutonomy(): { all: number; overhead: number } | null {
  const demand = n(ID.fm1, "flow"); // L/min
  if (demand < 1) return null;
  const above = (t: (typeof TANKS)[number]) => Math.max(0, n(t.id, "vol") - t.cap * 1000 * 0.1);
  const all = TANKS.reduce((sum, t) => sum + above(t), 0);
  return { all: all / demand / 60, overhead: above(TANKS[2]) / demand / 60 };
}
const hText = (h: number) => (h >= 48 ? `${Math.round(h / 24)} d` : `${fmt(h, h < 10 ? 1 : 0)} h`);
const VALVES = [
  { id: ID.v1, label: "V-01", name: "Municipal inlet" },
  { id: ID.v2, label: "V-02", name: "Building supply" },
  { id: ID.v3, label: "V-03", name: "Irrigation" },
];
const n = (id: string, k: string) => tags.num(`${id}.${k}`);
const s = (id: string, k: string) => tags.str(`${id}.${k}`);
const levelTone = (l: number) => (l >= 110 || l <= 10 ? "var(--p2)" : l <= 20 ? "var(--p3)" : undefined);
const selectId = (id: string) => { const d = useLive.getState().registry?.deviceById.get(id); if (d) useView.getState().selectDevice(d.id, d.floor, d.room); };

// ---------------------------------------------------------------- controls
function PumpControls({ id }: { id: string }) {
  const canOp = useCan("operate");
  const st = useStr(`${id}.status`);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs"><span className="text-ink-3">Run (switches to manual)</span><Switch point={`${id}.run`} /></div>
      <div className="flex items-center justify-between text-xs"><span className="text-ink-3">Mode</span><SegmentedControl point={`${id}.mode`} /></div>
      {st === "tripped" && <Button icon={RotateCcw} disabled={!canOp} onClick={() => deviceAction(id, "resetTrip", {}, `${id.split(".").pop()} · reset overload`)} reason="Your role cannot operate the plant">Reset overload trip</Button>}
    </div>
  );
}

function TankGauge({ id, h = 7 }: { id: string; h?: number }) {
  const lvl = n(id, "level");
  const t = levelTone(lvl);
  return (
    <div className="flex items-end gap-3">
      <div className="relative w-14 shrink-0 overflow-hidden rounded-sm border-2 border-line-2" style={{ height: `${h}rem` }}>
        <div className="absolute inset-x-0 bottom-0 border-t-2 border-water bg-water/45 transition-all duration-value" style={{ height: `${Math.min(100, (lvl / 115) * 100)}%` }} />
        {[110, 95, 20, 10].map((m) => <span key={m} className={cx("absolute right-0 h-px w-2", m >= 95 ? "bg-p2" : "bg-p3")} style={{ bottom: `${(m / 115) * 100}%` }} />)}
      </div>
      <div>
        <div className={cx("big num text-display-lg", textClass(t))}>{fmt(lvl, 1)}<span className="text-base text-ink-3">%</span></div>
        <div className="num text-xs text-ink-3">{fmt(n(id, "vol") / 1000, 1)} m³ · in {fmt(n(id, "inflow"), 0)} · out {fmt(n(id, "outflow"), 0)} L/min</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- right panel
function TanksCard() {
  useTagVersion(800);
  return (
    <Card title="Storage tanks" fit onExpand={openWs("water.schematic")}>
      {TANKS.map((t) => {
        const lvl = n(t.id, "level");
        const tone = levelTone(lvl);
        return (
          <ListRow key={t.id} className="py-1.5" onClick={() => selectId(t.id)}>
            <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between text-xs"><span><span className="font-semibold">{t.label}</span> <span className="text-ink-3">{t.name}</span></span><span className={cx("num", textClass(tone))}>{fmt(lvl, 0)}% · {fmt(n(t.id, "vol") / 1000, 1)}/{t.cap} m³</span></div>
            <div className="mt-1"><Bar value={lvl} max={115} color="var(--water)" height={6} /></div>
            {etaOf(t.id) !== null && <div className="num mt-0.5 text-2xs text-p3-text">Falling: low-low in about {etaText(etaOf(t.id)!)}</div>}
            </div>
          </ListRow>
        );
      })}
    </Card>
  );
}

function PumpsCard() {
  useTagVersion(800);
  return (
    <Card title="Transfer pumps · duty / standby" fit>
      {(() => {
        // the standby is only a standby if it can take over by itself: in AUTO and healthy
        const why = s(ID.p2, "mode") !== "auto" ? "in manual" : ["tripped", "fault"].includes(s(ID.p2, "status")) ? s(ID.p2, "status") : null;
        return why ? <div className="mb-1 text-2xs font-medium text-p2-text">Standby P-02 cannot take over: {why}</div> : null;
      })()}
      {[ID.p1, ID.p2].map((p, i) => {
        const st = s(p, "status");
        return (
          <ListRow key={p} className="h-10">
            <LinkButton className="w-12 shrink-0 font-semibold" onClick={() => selectId(p)}>{i ? "P-02" : "P-01"}</LinkButton>
            <span className="min-w-0 flex-1"><span className="block text-ink-3">{i ? "standby" : "duty"} · {s(p, "mode")}</span><span className="num block">{fmt(n(p, "flow"), 0)} L/min · {fmt(n(p, "kw"), 1)} kW</span></span>
            {st === "tripped" ? <StateChip state="tripped" /> : <span className="micro">{st}</span>}
            <Switch point={`${p}.run`} />
          </ListRow>
        );
      })}
    </Card>
  );
}

function SupplyCard() {
  useTagVersion(1000);
  return (
    <Card title="Consumption & supply" fit>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        <Stat label="Used today" sub={`${fmt(n(ID.fm1, "flow"), 0)} L/min now`}>{fmt(n(ID.fm1, "today") / 1000, 1)}<span className="text-xs text-ink-3"> m³</span></Stat>
        <Stat label="Municipal in" sub={`${fmt(n(ID.fm2, "flow"), 0)} L/min now`}>{fmt(n(ID.fm2, "today") / 1000, 1)}<span className="text-xs text-ink-3"> m³</span></Stat>
        <Stat label="Supply pressure">{fmt(n(ID.pt, "bar"), 2)}<span className="text-xs text-ink-3"> bar</span></Stat>
        <Stat label="Valves" sub="V-01 · V-02 · V-03"><span className="text-sm">{VALVES.map((v) => (tags.bool(`${v.id}.open`) ? "open" : "shut")).join(" · ")}</span></Stat>
      </div>
    </Card>
  );
}

function RoCard({ className }: { className?: string }) {
  useTagVersion(1000);
  return (
    <Card title="RO plant · dialysis water" className={className} fit onExpand={() => selectId(ID.ro)}>
      <div className="flex items-center justify-between"><StateChip state={s(ID.ro, "status")} /><span className="num text-xs">{fmt(n(ID.ro, "permeate"), 0)} L/h permeate</span></div>
      <div className="mt-2 comfortable:mt-1"><AnalogBar value={n(ID.ro, "cond")} max={30} alm={20} unit="µS/cm" decimals={1} /></div>
      <div className="mt-1 comfortable:mt-0.5"><Sparkline point={`${ID.ro}.cond`} hours={12} height={28} color="var(--water)" /></div>
      <div className="text-2xs text-ink-3">Product-water conductivity, 12 h · alarm at 20 µS/cm for dialysis water</div>
    </Card>
  );
}

export function WaterCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <TanksCard />
      <PumpsCard />
      <SupplyCard />
      <RoCard className="min-h-0 flex-auto" />
    </div>
  );
}

// ---------------------------------------------------------------- left panel
export function WaterHome() {
  useTagVersion(1000);
  return (
    <ContextShell back={false} micro="Modbus RTU via PLC" title="Water" sub="2 × 60 m³ underground · 22 m³ overhead · duty/standby transfer">
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Overhead">{fmt(n(ID.oh, "level"), 0)}<span className="text-xs text-ink-3"> %</span></Stat>
        <Stat label="Underground">{fmt((n(ID.ugt1, "level") + n(ID.ugt2, "level")) / 2, 0)}<span className="text-xs text-ink-3"> %</span></Stat>
        {(() => {
          const a = waterAutonomy();
          return <Stat label="Autonomy" sub={a ? `overhead alone ${hText(a.overhead)}` : "no demand now"}>{a ? hText(a.all) : "—"}</Stat>;
        })()}
      </div>
      <Section title="Valves">
        {VALVES.map((v) => (
          <ListRow key={v.id}>
            <LinkButton className="w-10 font-semibold" onClick={() => selectId(v.id)}>{v.label}</LinkButton>
            <span className="min-w-0 flex-1 truncate text-ink-3">{v.name}</span>
            <span className="micro">{s(v.id, "status")}</span>
            <Switch point={`${v.id}.open`} />
          </ListRow>
        ))}
      </Section>
      <Section title="Level switches">
        {TANKS.map((t) => (
          <div key={t.id} className="flex items-center gap-3 border-b border-line py-1 text-xs">
            <span className="w-16 font-semibold">{t.label}</span>
            <Led on={tags.bool(`${t.id}.lshh`)} color="var(--p2)" label="HH" />
            <Led on={tags.bool(`${t.id}.lsll`)} color="var(--p2)" label="LL" />
          </div>
        ))}
      </Section>
      <Section title="Workspaces"><WsLaunch group="water" /></Section>
      <Section title="Water events" grow><EventsPaged filter={(e) => e.system === "water"} /></Section>
    </ContextShell>
  );
}

export function WaterDevice({ d }: { d: DeviceDef }) {
  useTagVersion(800);
  const id = d.id;
  const shell = (micro: string, children: ReactNode, right?: ReactNode) => (
    <ContextShell micro={micro} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={right ?? <LocateButton d={d} />}>
      {children}
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === id} max={3} /></Section>
    </ContextShell>
  );
  switch (d.kind) {
    case "tank":
      return shell(`Storage tank · ${Number((d.meta as { capacity?: number })?.capacity ?? 0) / 1000} m³`, (
        <>
          <TankGauge id={id} h={8} />
          <Kv label="Forecast">{etaOf(id) !== null ? <span className="text-p3-text">low-low in about {etaText(etaOf(id)!)}</span> : "Not falling"}</Kv>
          <div className="flex gap-4"><Led on={tags.bool(`${id}.lshh`)} color="var(--p2)" label="Level switch HH" /><Led on={tags.bool(`${id}.lsll`)} color="var(--p2)" label="Level switch LL" /></div>
          <Section title="Level · 24 h"><Sparkline point={`${id}.level`} hours={24} height={40} color="var(--water)" /></Section>
          <div className="text-2xs text-ink-3">Alarms: HH ≥ 110 % · H ≥ 95 % · L ≤ 20 % · LL ≤ 10 % (FRS)</div>
        </>
      ));
    case "pump":
      return shell(`Transfer pump · ${(d.meta as { kw?: number })?.kw} kW · ${(d.meta as { role?: string })?.role}`, (
        <>
          <div className="flex items-center justify-between"><span className="big num text-display">{fmt(n(id, "flow"), 0)}<span className="text-base text-ink-3"> L/min</span></span><StateChip state={s(id, "status")} /></div>
          <PumpControls id={id} />
          <Section title="Pump"><Kv label="Power">{fmt(n(id, "kw"), 1)} kW</Kv><Kv label="Running hours">{fmt(n(id, "hours"), 0)} h</Kv></Section>
        </>
      ));
    case "valve":
      return shell("Motorised valve", (
        <>
          <div className="flex items-center justify-between"><StateChip state={s(id, "status")} className="h-[max(24px,1.75rem)] px-2.5 text-xs" /><Switch point={`${id}.open`} /></div>
          <div className="text-xs text-ink-3">{VALVES.find((v) => v.id === id)?.name}</div>
        </>
      ));
    case "flowmeter":
      return shell("Electromagnetic flow meter", (
        <>
          <div className="big num text-display-lg">{fmt(n(id, "flow"), 0)}<span className="text-base text-ink-3"> L/min</span></div>
          <Section title="Totals"><Kv label="Today">{fmt(n(id, "today") / 1000, 2)} m³</Kv><Kv label="Totaliser">{fmt(n(id, "total"), 1)} m³</Kv></Section>
          <Section title="Flow · 24 h"><Sparkline point={`${id}.flow`} hours={24} height={40} color="var(--water)" /></Section>
        </>
      ));
    case "ptx":
      return shell("Pressure transmitter", (
        <>
          <AnalogBar value={n(id, "bar")} max={4} pre={undefined} alm={undefined} unit="bar" decimals={2} />
          <div className="text-2xs text-ink-3">Low-pressure alarm below 1.5 bar</div>
          <Section title="Pressure · 24 h"><Sparkline point={`${id}.bar`} hours={24} height={40} /></Section>
        </>
      ));
    default:
      return shell("Reverse osmosis · 2 stage · 2 m³/h", (
        <>
          <div className="flex items-center justify-between"><StateChip state={s(id, "status")} className="h-[max(24px,1.75rem)] px-2.5 text-xs" /><span className="num text-sm">{fmt(n(id, "permeate"), 0)} L/h</span></div>
          <Section title="Permeate conductivity"><AnalogBar value={n(id, "cond")} max={30} alm={20} unit="µS/cm" decimals={1} /></Section>
          <Section title="Conductivity · 24 h"><Sparkline point={`${id}.cond`} hours={24} height={40} /></Section>
        </>
      ));
  }
}

// ---------------------------------------------------------------- schematic (P&ID)
/** diagram labels: never under 11 px on screen; `minor` ones give way when the whole schematic is shown small */
const T = DText;
function Pipe({ d, flow }: { d: string; flow: boolean }) {
  return (
    <g pointerEvents="none">
      <path d={d} fill="none" stroke={flow ? "var(--water)" : "var(--line-2)"} strokeWidth={4} strokeLinejoin="round" opacity={flow ? 0.55 : 1} />
      {flow && <path d={d} fill="none" stroke="var(--water)" strokeWidth={2} className="flow" />}
    </g>
  );
}
function ValveSym({ id, x, y, sel, onSel, vertical }: { id: string; x: number; y: number; sel: string; onSel: (id: string) => void; vertical?: boolean }) {
  const open = tags.bool(`${id}.open`);
  const fault = s(id, "status") === "fault";
  const d = vertical ? `M${x - 8} ${y - 10} L${x + 8} ${y - 10} L${x - 8} ${y + 10} L${x + 8} ${y + 10} Z` : `M${x - 10} ${y - 8} L${x + 10} ${y + 8} L${x + 10} ${y - 8} L${x - 10} ${y + 8} Z`;
  return (
    <g className="cursor-pointer" onClick={() => onSel(id)}>
      <rect x={x - 14} y={y - 14} width={28} height={28} fill="transparent" />
      <path d={d} fill={open ? "var(--ink)" : "var(--panel)"} stroke={fault ? "var(--p3)" : "var(--ink)"} strokeWidth={1.6} strokeLinejoin="round" />
      {sel === id && <rect x={x - 15} y={y - 15} width={30} height={30} rx={4} fill="none" stroke="var(--accent)" strokeWidth={1.6} />}
    </g>
  );
}
function Instr({ id, x, y, code, sel, onSel, value }: { id: string; x: number; y: number; code: string; sel: string; onSel: (id: string) => void; value: string }) {
  return (
    <g className="cursor-pointer" onClick={() => onSel(id)}>
      <circle cx={x} cy={y} r={13} fill="var(--panel)" stroke={sel === id ? "var(--accent)" : "var(--ink)"} strokeWidth={sel === id ? 2.2 : 1.4} />
      <T x={x} y={y + 4} size={10} anchor="middle" weight={600}>{code}</T>
      <T x={x} y={y - 20} size={10} anchor="middle" color="var(--ink-2)">{value}</T>
    </g>
  );
}
function TankSym({ id, x, y, w, h, label, sel, onSel }: { id: string; x: number; y: number; w: number; h: number; label: string; sel: string; onSel: (id: string) => void }) {
  const lvl = n(id, "level");
  const fy = (p: number) => y + h - (Math.min(p, 115) / 115) * h;
  const tone = levelTone(lvl);
  // the alarm limits HH and LL are always named; H and L only where their label fits beside the next one
  const labelPx = Math.max(10, 11 / useDiagramScale()) + 1;
  const named = (p: number) => p === 110 || p === 10 || Math.abs(fy(p) - fy(p === 95 ? 110 : 10)) >= labelPx;
  return (
    <g className="cursor-pointer" onClick={() => onSel(id)}>
      <rect x={x} y={fy(lvl)} width={w} height={y + h - fy(lvl)} fill="var(--water)" opacity={0.28} className="transition-all duration-value" />
      <line x1={x} x2={x + w} y1={fy(lvl)} y2={fy(lvl)} stroke="var(--water)" strokeWidth={2} className="transition-all duration-value" />
      <rect x={x} y={y} width={w} height={h} rx={4} fill="none" stroke={sel === id ? "var(--accent)" : "var(--ink)"} strokeWidth={sel === id ? 2.4 : 1.8} />
      {[[110, "HH"], [95, "H"], [20, "L"], [10, "LL"]].map(([p, l]) => (
        <g key={String(l)}>
          <line x1={x + w} x2={x + w + 7} y1={fy(Number(p))} y2={fy(Number(p))} stroke={Number(p) >= 95 ? "var(--p2)" : "var(--p3)"} strokeWidth={1.4} />
          {named(Number(p)) && <T x={x + w + 9} y={fy(Number(p)) + 3} size={10} color="var(--ink-3)" minor>{l}</T>}
        </g>
      ))}
      <T x={x + w / 2} y={y + h / 2 + 2} size={20} anchor="middle" weight={300} color={textTone(tone) ?? "var(--ink)"}>{fmt(lvl, 0)}%</T>
      <T x={x + w / 2} y={y + h / 2 + 18} size={10} anchor="middle" color="var(--ink-3)">{fmt(n(id, "vol") / 1000, 1)} m³</T>
      {etaOf(id) !== null && <T x={x + w / 2} y={y + h / 2 + 31} size={10} anchor="middle" color="var(--p3-text)">LL in {etaText(etaOf(id)!)}</T>}
      <T x={x + w / 2} y={y - 7} size={10.5} anchor="middle" weight={600}>{label}</T>
    </g>
  );
}
function PumpSym({ id, x, y, label, sel, onSel }: { id: string; x: number; y: number; label: string; sel: string; onSel: (id: string) => void }) {
  const st = s(id, "status");
  const run = st === "running";
  const bad = st === "tripped" || st === "fault";
  return (
    <g className="cursor-pointer" onClick={() => onSel(id)}>
      <circle cx={x} cy={y} r={20} fill="var(--panel)" stroke={bad ? "var(--p1)" : sel === id ? "var(--accent)" : "var(--ink)"} strokeWidth={sel === id || bad ? 2.4 : 1.8} />
      <g className={run ? "spin" : ""}>
        <path d={`M${x - 9} ${y - 10} L${x + 12} ${y} L${x - 9} ${y + 10} Z`} fill={run ? "var(--ink)" : "none"} stroke="var(--ink)" strokeWidth={1.4} strokeLinejoin="round" />
      </g>
      <T x={x} y={y + 36} size={10.5} anchor="middle" weight={600}>{label}</T>
      {/* state and flow on their own lines: two pumps side by side never run into each other */}
      <T x={x} y={y + 49} size={10} anchor="middle" color={bad ? "var(--p1-text)" : "var(--ink-3)"}>{st}</T>
      {run && <T x={x} y={y + 61} size={10} anchor="middle" color="var(--ink-2)">{fmt(n(id, "flow"), 0)} L/min</T>}
    </g>
  );
}

function Schematic({ sel, onSel }: { sel: string; onSel: (id: string) => void }) {
  useTagVersion(500);
  const pumping = n(ID.p1, "flow") + n(ID.p2, "flow") > 0;
  const muni = n(ID.fm2, "flow") > 0;
  const supply = n(ID.fm1, "flow") > 0;
  const irr = tags.bool(`${ID.v3}.open`);
  const ro = s(ID.ro, "status") === "running" || s(ID.ro, "status") === "flush";
  return (
    // sparse labels: they may grow 6 % before the schematic opens zoomed in (keeps it whole on a 1366×768 laptop)
    <DiagramFrame w={1000} h={570} label="Water system schematic" minScale={0.94}>
      {/* building / grade context */}
      <rect x={150} y={176} width={690} height={200} fill="var(--panel-2)" opacity={0.5} />
      <T x={160} y={194} size={10} color="var(--ink-3)" minor>HOSPITAL BLOCK · FF / GF</T>
      <line x1={10} x2={990} y1={378} y2={378} stroke="var(--ink-3)" strokeWidth={1} strokeDasharray="6 4" />
      <T x={14} y={372} size={10} color="var(--ink-3)" minor>GRADE</T>
      <line x1={680} x2={990} y1={176} y2={176} stroke="var(--ink-3)" strokeWidth={1} strokeDasharray="6 4" />
      <T x={940} y={190} size={10} color="var(--ink-3)" minor>ROOF</T>

      {/* municipal supply → UG tanks */}
      <Pipe d="M30 430 L108 430" flow={muni} />
      <Pipe d="M132 430 L175 430" flow={muni} />
      <Pipe d="M201 430 L330 430 L330 452" flow={muni} />
      <Pipe d="M330 430 L480 430 L480 452" flow={muni} />
      <T x={30} y={404} size={10} weight={600}>MUNICIPAL (WASA)</T>
      <T x={30} y={418} size={10} color="var(--ink-3)" minor>06–10 h · 17–20 h</T>
      <ValveSym id={ID.v1} x={120} y={430} sel={sel} onSel={onSel} />
      <T x={120} y={450} size={10} anchor="middle" color="var(--ink-3)">V-01</T>
      <Instr id={ID.fm2} x={188} y={430} code="FM" sel={sel} onSel={onSel} value={`${fmt(n(ID.fm2, "flow"), 0)} L/min`} />
      <TankSym id={ID.ugt1} x={280} y={452} w={100} h={78} label="UGT-01 · 60 m³" sel={sel} onSel={onSel} />
      <TankSym id={ID.ugt2} x={430} y={452} w={100} h={78} label="UGT-02 · 60 m³" sel={sel} onSel={onSel} />

      {/* suction header → pumps */}
      <Pipe d="M380 520 L430 520" flow={pumping} />
      <Pipe d="M530 520 L700 520 L700 500" flow={pumping} />
      <Pipe d="M640 520 L640 500" flow={pumping} />
      <PumpSym id={ID.p1} x={640} y={478} label="P-01 duty" sel={sel} onSel={onSel} />
      <PumpSym id={ID.p2} x={720} y={478} label="P-02 standby" sel={sel} onSel={onSel} />
      <Pipe d="M700 520 L720 520 L720 500" flow={pumping} />
      {/* irrigation */}
      <Pipe d="M560 520 L560 552 L598 552" flow={irr} />
      <Pipe d="M622 552 L700 552" flow={irr} />
      <ValveSym id={ID.v3} x={610} y={552} sel={sel} onSel={onSel} />
      <T x={708} y={556} size={10} color="var(--ink-3)">→ irrigation (V-03)</T>

      {/* discharge riser → overhead tank */}
      <Pipe d="M640 458 L640 420 L800 420" flow={pumping} />
      <Pipe d="M720 458 L720 420" flow={pumping} />
      <Pipe d="M800 420 L800 30 L850 30 L850 48" flow={pumping} />
      <T x={808} y={300} size={10} color="var(--ink-3)" minor>RISER</T>
      <TankSym id={ID.oh} x={830} y={48} w={110} h={100} label="OHWT-01 · 22 m³" sel={sel} onSel={onSel} />

      {/* overhead tank → building supply */}
      <Pipe d="M885 148 L885 230 L782 230" flow={supply} />
      <ValveSym id={ID.v2} x={770} y={230} sel={sel} onSel={onSel} />
      <T x={770} y={214} size={10} anchor="middle" color="var(--ink-3)">V-02</T>
      <Pipe d="M758 230 L718 230" flow={supply} />
      <Instr id={ID.pt} x={705} y={230} code="PT" sel={sel} onSel={onSel} value={`${fmt(n(ID.pt, "bar"), 2)} bar`} />
      <Pipe d="M692 230 L648 230" flow={supply} />
      <Instr id={ID.fm1} x={635} y={230} code="FM" sel={sel} onSel={onSel} value={`${fmt(n(ID.fm1, "flow"), 0)} L/min`} />
      <Pipe d="M622 230 L200 230" flow={supply} />
      {/* outlets */}
      <Pipe d="M560 230 L560 290" flow={supply} />
      <T x={560} y={304} size={10} anchor="middle" color="var(--ink-2)">FF dialysis &amp; wards</T>
      <Pipe d="M260 230 L260 330" flow={supply} />
      <T x={260} y={344} size={10} anchor="middle" color="var(--ink-2)">GF clinics &amp; emergency</T>
      <Pipe d="M410 230 L410 262" flow={supply && ro} />
      <g className="cursor-pointer" onClick={() => onSel(ID.ro)}>
        <rect x={350} y={262} width={120} height={50} rx={5} fill="var(--panel)" stroke={sel === ID.ro ? "var(--accent)" : s(ID.ro, "status") === "fault" ? "var(--p2)" : "var(--ink)"} strokeWidth={sel === ID.ro ? 2.4 : 1.6} />
        <T x={410} y={281} size={10.5} anchor="middle" weight={600}>RO-01 · {s(ID.ro, "status")}</T>
        <T x={410} y={297} size={10} anchor="middle" color={n(ID.ro, "cond") >= 20 ? "var(--p2-text)" : "var(--ink-3)"}>{fmt(n(ID.ro, "permeate"), 0)} L/h · {fmt(n(ID.ro, "cond"), 1)} µS/cm</T>
      </g>
      <T x={200} y={224} size={10} color="var(--ink-3)" minor>BUILDING SUPPLY</T>
      <T x={14} y={562} size={10} color="var(--ink-3)" minor>◆ open valve ◇ closed · animated pipes carry flow · click any element to inspect or operate</T>
    </DiagramFrame>
  );
}

function WaterInspector({ id }: { id: string }) {
  const reg = useLive((x) => x.registry);
  useTagVersion(700);
  const d = reg?.deviceById.get(id);
  if (!d) return <RailCard title="Inspector"><EmptyState variant="text">Select an element</EmptyState></RailCard>;
  return (
    <RailCard title={d.kind.toUpperCase()} right={d.kind === "pump" || d.kind === "ro" || d.kind === "valve" ? <StateChip state={s(id, "status")} /> : undefined}>
      <div className="big text-display-sm">{d.tag}</div>
      <div className="text-2xs text-ink-3">{d.name}</div>
      {d.kind === "tank" && (<><TankGauge id={id} h={6} /><div className="flex gap-3"><Led on={tags.bool(`${id}.lshh`)} color="var(--p2)" label="HH" /><Led on={tags.bool(`${id}.lsll`)} color="var(--p2)" label="LL" /></div><Sparkline point={`${id}.level`} hours={24} height={40} color="var(--water)" /></>)}
      {d.kind === "pump" && (<><Kv label="Flow">{fmt(n(id, "flow"), 0)} L/min</Kv><Kv label="Power · hours">{fmt(n(id, "kw"), 1)} kW · {fmt(n(id, "hours"), 0)} h</Kv><PumpControls id={id} /></>)}
      {d.kind === "valve" && <div className="flex items-center justify-between text-xs"><span className="text-ink-3">Open / close</span><Switch point={`${id}.open`} /></div>}
      {d.kind === "flowmeter" && (<><Kv label="Flow">{fmt(n(id, "flow"), 0)} L/min</Kv><Kv label="Today">{fmt(n(id, "today") / 1000, 2)} m³</Kv><Kv label="Totaliser">{fmt(n(id, "total"), 1)} m³</Kv><Sparkline point={`${id}.flow`} hours={24} height={40} color="var(--water)" /></>)}
      {d.kind === "ptx" && (<><Kv label="Pressure">{fmt(n(id, "bar"), 2)} bar</Kv><Sparkline point={`${id}.bar`} hours={24} height={40} /></>)}
      {d.kind === "ro" && (<><Kv label="Permeate">{fmt(n(id, "permeate"), 0)} L/h</Kv><AnalogBar value={n(id, "cond")} max={30} alm={20} unit="µS/cm" decimals={1} /></>)}
      <Button className="mt-auto" onClick={() => selectId(id)}>Details &amp; locate</Button>
    </RailCard>
  );
}

export function WaterSchematicWorkspace() {
  const [sel, setSel] = useState<string>(ID.oh);
  useTagVersion(1000);
  return (
    <WsLayout rail={<WaterInspector id={sel} />}>
      <div className="flex flex-none flex-wrap items-center gap-x-6 gap-y-1 text-xs">
        <span><span className="micro">Overhead</span> <span className={cx("num ml-1", textClass(levelTone(n(ID.oh, "level"))))}>{fmt(n(ID.oh, "level"), 1)} %</span></span>
        <span><span className="micro">Underground</span> <span className="num ml-1">{fmt(n(ID.ugt1, "level"), 0)} / {fmt(n(ID.ugt2, "level"), 0)} %</span></span>
        <span><span className="micro">Demand</span> <span className="num ml-1">{fmt(n(ID.fm1, "flow"), 0)} L/min</span></span>
        <span><span className="micro">Used today</span> <span className="num ml-1">{fmt(n(ID.fm1, "today") / 1000, 1)} m³</span></span>
        {(() => {
          const a = waterAutonomy();
          return a ? <Tooltip content="Stored water above low-low at the present demand, without municipal supply"><span><span className="micro">Autonomy</span> <span className="num ml-1">{hText(a.all)}</span> <span className="text-ink-3">(overhead alone {hText(a.overhead)})</span></span></Tooltip> : null;
        })()}
      </div>
      <div className="panel min-h-0 flex-1 p-2"><Schematic sel={sel} onSel={setSel} /></div>
    </WsLayout>
  );
}
