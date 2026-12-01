"use client";
// AHU 3D: one air handling unit at a time, drawn in WebGL with its ducts, zone and condensing units, live. Two rows of
// value tags (fresh-air damper to fire interlock) point into the model with leader lines; picking a tag or a part of
// the unit outlines it and trends its value in the rail. Start/stop and the set point are the unit's own commands.
import dynamic from "next/dynamic";
import { RotateCcw } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ahuLayout } from "./model";
import type { DeviceDef } from "@bms/shared";
import { useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { fmt } from "@/lib/format";
import { PALETTES } from "@/scene/palette";
import { useView } from "@/state/view";
import { Button, cx, EmptyState, Led, Notice, Sparkline, Stat, StateChip, Stepper, Switch, textClass, Tile, toneOfColor } from "@/ui";
import { RailCard, toneOf, WsLayout } from "../kit";
import { AlarmMiniList } from "../shared";
import { ahuFlags, hvacOf, metaOf, type AhuMeta } from "../hvac";
import type { Projected } from "./AhuScene";
import type { Part } from "./model";

const AhuScene = dynamic(() => import("./AhuScene"), { ssr: false, loading: () => <div className="grid h-full place-items-center text-xs text-ink-3">Loading the 3D view…</div> });

// ---------------------------------------------------------------- tags
interface Shown { text: string; tone?: string; q?: string }
interface TagDef {
  key: string;
  label: string;
  /** the label when the tags sit four to a row */
  short: string;
  row: "top" | "bottom";
  /** the part of the unit it belongs to (outlined when picked) */
  part: Part;
  /** the model point its leader line goes to */
  anchor: string;
  /** what the rail trends when it is picked */
  trend: (d: DeviceDef) => string | undefined;
  show: (d: DeviceDef) => Shown;
}
const bad = (id: string) => ["bad", "init"].includes(tags.q(id));
const num = (id: string, dec: number, unit: string): Shown => (bad(id) ? { text: "----", q: "bad" } : { text: `${fmt(tags.num(id), dec)}${unit}`, q: tags.q(id) });
const word = (id: string, map?: Record<string, string>): Shown => {
  if (bad(id)) return { text: "----", q: "bad" };
  const v = tags.str(id);
  return { text: (map?.[v] ?? v).toUpperCase(), tone: toneOf(v), q: tags.q(id) };
};
const dutyCu = (d: DeviceDef) => {
  const m = metaOf<AhuMeta>(d);
  const duty = tags.str(`${d.id}.duty`);
  return (m.cus ?? []).find((c) => duty && c.endsWith(duty.replace("CU-", "CU"))) ?? m.cus?.[0];
};
const TAGS: TagDef[] = [
  { key: "damper", label: "Fresh-air damper", short: "Damper", row: "top", part: "mix", anchor: "damper", trend: (d) => `${d.id}.damper`, show: (d) => num(`${d.id}.damper`, 0, " %") },
  { key: "g4", label: "G4 pre-filter", short: "G4 filter", row: "top", part: "g4", anchor: "g4", trend: (d) => `${d.id}.g4`, show: (d) => { const s = num(`${d.id}.g4`, 0, " Pa"); return tags.num(`${d.id}.g4`) >= 150 ? { ...s, tone: "var(--p3)" } : s; } },
  { key: "f9", label: "F9 bag filter", short: "F9 filter", row: "top", part: "f9", anchor: "f9", trend: (d) => `${d.id}.f9`, show: (d) => { const s = num(`${d.id}.f9`, 0, " Pa"); return tags.num(`${d.id}.f9`) >= 250 ? { ...s, tone: "var(--p3)" } : s; } },
  { key: "coil", label: "DX coil", short: "DX coil", row: "top", part: "coil", anchor: "coil", trend: (d) => `${d.id}.coil`, show: (d) => { const c = word(`${d.id}.cool`); return c.q === "bad" ? c : { ...c, text: c.text === "COOLING" ? `${fmt(tags.num(`${d.id}.coil`), 0)} %` : c.text }; } },
  { key: "cu", label: "Condensing unit", short: "Cond. unit", row: "top", part: "cu", anchor: "cu", trend: (d) => { const c = dutyCu(d); return c ? `${c}.kw` : undefined; }, show: (d) => { const c = dutyCu(d); if (!c) return { text: "--" }; const s = word(`${c}.status`); const many = (metaOf<AhuMeta>(d).cus ?? []).length > 1; return many && s.q !== "bad" ? { ...s, text: `${c.split(".").pop()?.replace("CU", "")} ${s.text}` } : s; } },
  { key: "extra", label: "Heater / duct smoke", short: "Smoke", row: "top", part: "heater", anchor: "heater", trend: (d) => (metaOf<AhuMeta>(d).heater ? `${d.id}.heater` : undefined), show: (d) => (metaOf<AhuMeta>(d).heater ? num(`${d.id}.heater`, 0, " %") : word(`${d.id}.smoke`)) },
  { key: "fan", label: "Supply fan", short: "Fan", row: "top", part: "fan", anchor: "fan", trend: (d) => `${d.id}.fan`, show: (d) => num(`${d.id}.fan`, 0, " %") },
  { key: "pr", label: "Supply pressure", short: "Duct pressure", row: "top", part: "supply", anchor: "pr", trend: (d) => `${d.id}.pr`, show: (d) => num(`${d.id}.pr`, 0, " Pa") },
  { key: "rat", label: "Return air", short: "Return air", row: "bottom", part: "return", anchor: "rat", trend: (d) => `${d.id}.rat`, show: (d) => num(`${d.id}.rat`, 1, " °C") },
  { key: "rah", label: "Return humidity", short: "Return RH", row: "bottom", part: "return", anchor: "rah", trend: (d) => `${d.id}.rah`, show: (d) => num(`${d.id}.rah`, 0, " %") },
  { key: "sp", label: "Set point", short: "Set point", row: "bottom", part: "zone", anchor: "sp", trend: (d) => `${d.id}.sp`, show: (d) => num(`${d.id}.sp`, 1, " °C") },
  { key: "sat", label: "Supply air", short: "Supply air", row: "bottom", part: "supply", anchor: "sat", trend: (d) => `${d.id}.sat`, show: (d) => num(`${d.id}.sat`, 1, " °C") },
  { key: "sah", label: "Supply humidity", short: "Supply RH", row: "bottom", part: "supply", anchor: "sah", trend: (d) => `${d.id}.sah`, show: (d) => num(`${d.id}.sah`, 0, " %") },
  { key: "flow", label: "Airflow (ΔP switch)", short: "Airflow", row: "bottom", part: "fan", anchor: "flow", trend: (d) => `${d.id}.fan`, show: (d) => word(`${d.id}.flow`) },
  { key: "cfm", label: "Design airflow", short: "Design flow", row: "bottom", part: "supply", anchor: "cfm", trend: (d) => `${d.id}.fan`, show: (d) => ({ text: `${metaOf<AhuMeta>(d).cfm?.toLocaleString() ?? "--"} CFM` }) },
  { key: "fire", label: "Fire interlock", short: "Fire", row: "bottom", part: "panel", anchor: "fire", trend: () => undefined, show: (d) => (bad(`${d.id}.fire`) ? { text: "----", q: "bad" } : tags.bool(`${d.id}.fire`) || tags.str(`${d.id}.status`) === "fire-stop" ? { text: "STOPPED", tone: "var(--p1)" } : { text: "NORMAL" }) },
];
/** which tag a picked part of the model selects */
const TAG_FOR: Partial<Record<Part, string>> = { mix: "damper", fresh: "damper", g4: "g4", f9: "f9", coil: "coil", coil2: "coil", heater: "extra", plenum: "fan", fan: "fan", discharge: "pr", supply: "sat", return: "rat", zone: "sp", cu: "cu", panel: "fire" };

function TagBox({ t, d, on, narrow, onClick, onHover, setRef }: { t: TagDef; d: DeviceDef; on: boolean; narrow: boolean; onClick: () => void; onHover: (h: boolean) => void; setRef: (el: HTMLButtonElement | null) => void }) {
  const v = t.show(d);
  const label = t.key === "extra" ? (metaOf<AhuMeta>(d).heater ? (narrow ? "Heater" : "Electric heater") : narrow ? "Duct smoke" : "Duct smoke detector") : narrow ? t.short : t.label;
  return (
    <Tile
      ref={setRef}
      onClick={onClick}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      glass
      checked={on}
      tone={toneOfColor(v.tone) as "p1" | "p2" | "p3" | "p4" | "fault" | undefined}
      className="min-w-0 px-2 py-1"
      aria-label={`${t.label}: ${v.text}`}
    >
      <div className="micro truncate">{label}</div>
      <div className={cx("num truncate text-base font-semibold leading-tight", v.q === "stale" && "q-stale", v.q === "bad" && "hatch", textClass(v.tone))}>{v.text}</div>
    </Tile>
  );
}

// ---------------------------------------------------------------- rail
function AhuRail({ d, trend }: { d?: DeviceDef; trend?: { id: string; label: string } }) {
  useTagVersion(1000);
  if (!d) return <RailCard title="AHU"><EmptyState variant="text">No air handling unit in the registry.</EmptyState></RailCard>;
  const m = metaOf<AhuMeta>(d);
  const fl = ahuFlags(d);
  const s = tags.str(`${d.id}.status`);
  return (
    <RailCard title={d.tag} right={<StateChip state={s} />}>
      <div className="text-xs leading-snug text-ink-2">{m.area}</div>
      <div className="num text-2xs text-ink-3">{m.cfm?.toLocaleString()} CFM · {m.coolKw} kW DX{m.heater ? ` · ${m.heaterKw} kW heater` : ""} · {(m.rooms ?? []).length} rooms</div>
      {fl.length > 0 && <div className="text-xs text-p3-text">{fl.join(" · ")}</div>}
      {s === "fire-stop" && <Notice tone="p2">Held by the fire interlock until the fire panel is reset.</Notice>}
      <div className="flex items-center justify-between border-y border-line py-1.5">
        <span className="text-xs">Start / stop <span className="text-ink-3">(supervisor)</span></span>
        <Switch point={`${d.id}.on`} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="micro">Set point</span>
        <Stepper label="Set point" decimals={1} unit="°C" step={0.5} size="sm" point={[`${d.id}.sp`]} min={18} max={28} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Stat label="Supply air" sub={`${fmt(tags.num(`${d.id}.sah`), 0)} % RH`}>{fmt(tags.num(`${d.id}.sat`), 1)}<span className="text-xs text-ink-3">°C</span></Stat>
        <Stat label="Return air" sub={`${fmt(tags.num(`${d.id}.rah`), 0)} % RH`}>{fmt(tags.num(`${d.id}.rat`), 1)}<span className="text-xs text-ink-3">°C</span></Stat>
      </div>
      {trend && (
        <div className="min-w-0">
          <div className="micro mb-1 truncate">{trend.label} · 6 h</div>
          <Sparkline point={trend.id} hours={6} height={46} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="micro mb-1">Alarms</div>
        <AlarmMiniList filter={(a) => a.device === d.id || (m.cus ?? []).includes(a.device)} max={2} />
      </div>
    </RailCard>
  );
}

// ---------------------------------------------------------------- workspace
export function AhuWorkspace() {
  const reg = useLive((s) => s.registry);
  const sel = useView((s) => s.selection);
  const theme = useView((s) => s.theme);
  useTagVersion(1000);
  const ahus = hvacOf(reg, "ahu");
  const [pick, setPick] = useState<string | null>(null);
  const fromView = sel?.kind === "device" && reg?.deviceById.get(sel.id)?.kind === "ahu" ? sel.id : null;
  const id = fromView ?? pick ?? ahus[0]?.id;
  const d = id ? reg?.deviceById.get(id) : undefined;
  const [tagKey, setTagKey] = useState("sat");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [focus, setFocus] = useState<Part | null>("supply");
  const [resetNonce, setResetNonce] = useState(0);
  const reduced = useMemo(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const choose = (x: DeviceDef) => { setPick(x.id); useView.getState().selectDevice(x.id, x.floor, x.room); };

  // leader lines: tag boxes are measured on layout, anchors are projected by the scene every frame
  const box = useRef<HTMLDivElement>(null);
  const tagEls = useRef<Record<string, HTMLButtonElement | null>>({});
  const rects = useRef<Record<string, { cx: number; top: number; bottom: number }>>({});
  const lines = useRef<Record<string, SVGLineElement | null>>({});
  const dots = useRef<Record<string, SVGCircleElement | null>>({});
  const anchors = useRef<Record<string, Projected>>({});
  const [cols, setCols] = useState(8);
  const labelEls = useRef<Record<string, HTMLDivElement | null>>({});
  const labels = useMemo(() => (d ? ahuLayout(d).labels : []), [d]);
  const measure = useCallback(() => {
    const c = box.current?.getBoundingClientRect();
    if (!c) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    setCols(c.width >= 8 * 8.4 * rem ? 8 : 4);
    for (const t of TAGS) {
      const r = tagEls.current[t.key]?.getBoundingClientRect();
      if (r) rects.current[t.key] = { cx: r.left - c.left + r.width / 2, top: r.top - c.top, bottom: r.bottom - c.top };
    }
  }, []);
  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (box.current) ro.observe(box.current);
    for (const el of Object.values(tagEls.current)) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [measure, d?.id]);
  const onProjected = useCallback(() => {
    for (const t of TAGS) {
      const r = rects.current[t.key], a = anchors.current[t.anchor], ln = lines.current[t.key], dot = dots.current[t.key];
      if (!ln || !dot) continue;
      if (!r || !a || !a.on) { ln.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); continue; }
      const y1 = t.row === "top" ? r.bottom : r.top;
      ln.setAttribute("x1", String(r.cx)); ln.setAttribute("y1", String(y1));
      ln.setAttribute("x2", String(a.x)); ln.setAttribute("y2", String(a.y));
      dot.setAttribute("cx", String(a.x)); dot.setAttribute("cy", String(a.y));
      ln.setAttribute("visibility", "visible"); dot.setAttribute("visibility", "visible");
    }
    // part names: page text placed under the projected point (crisp at any pixel ratio, no WebGL text)
    for (const [k, el] of Object.entries(labelEls.current)) {
      const a = anchors.current[`lbl:${k}`];
      if (!el) continue;
      if (!a || !a.on) { el.style.visibility = "hidden"; continue; }
      el.style.visibility = "visible";
      el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y)}px) translate(-50%, -50%)`;
    }
  }, []);

  const onPick = useCallback((p: Part | null) => {
    setFocus(p);
    const k = p ? TAG_FOR[p] : undefined;
    if (k) setTagKey(k);
  }, []);
  const tag = TAGS.find((t) => t.key === tagKey) ?? TAGS[11];
  const trendId = d ? tag.trend(d) : undefined;
  const trend = trendId ? { id: trendId, label: tag.key === "extra" ? (metaOf<AhuMeta>(d).heater ? "Electric heater" : "Duct smoke") : tag.label } : d ? { id: `${d.id}.sat`, label: "Supply air" } : undefined;
  const pal = PALETTES[theme];
  const row = (r: "top" | "bottom") => (
    <div className={`pointer-events-auto absolute inset-x-2 z-canvas-ui grid gap-1.5 ${r === "top" ? "top-2" : "bottom-2"}`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {d && TAGS.filter((t) => t.row === r).map((t) => (
        <TagBox key={t.key} t={t} d={d} on={tagKey === t.key} narrow={cols < 8} setRef={(el) => { tagEls.current[t.key] = el; }} onHover={(h) => setHoverKey(h ? t.key : null)} onClick={() => { setTagKey(t.key); setFocus(t.part === "heater" && !metaOf<AhuMeta>(d).heater ? "return" : t.part); }} />
      ))}
    </div>
  );
  return (
    <WsLayout rail={<AhuRail d={d} trend={trend} />}>
      <div className="flex flex-none flex-wrap items-center gap-1.5">
        {ahus.map((x) => {
          const s = tags.str(`${x.id}.status`);
          const tone = toneOf(s) ?? (ahuFlags(x).length ? "var(--p3)" : undefined);
          return (
            <Button key={x.id} pressed={x.id === id} hint={metaOf<AhuMeta>(x).area} onClick={() => choose(x)}>
              <Led on={s === "run" || Boolean(tone)} color={tone ?? "var(--ink)"} label={x.tag} px={8} blink={s === "fire-stop"} />
            </Button>
          );
        })}
        <div className="flex-1" />
        <span className="hidden items-center gap-3 text-2xs text-ink-3 lg:flex">
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-cool" /> cooled supply air</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full" style={{ background: pal.ahuReturn }} /> return air</span>
        </span>
        <Button icon={RotateCcw} hint="Reset the view" onClick={() => setResetNonce((n) => n + 1)}>
          View
        </Button>
      </div>
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-line bg-panel-2">
        {d ? (
          <>
            <AhuScene key={d.id} device={d} pal={pal} dark={theme === "dark"} focus={focus} onPick={onPick} anchors={anchors} onProjected={onProjected} reduced={reduced} resetNonce={resetNonce} />
            <div className="pointer-events-none absolute inset-0 z-canvas overflow-hidden" aria-hidden>
              {labels.map((l) => <div key={l.key} ref={(el) => { labelEls.current[l.key] = el; }} className="invisible absolute left-0 top-0 whitespace-nowrap text-2xs leading-none text-ink-3">{l.text}</div>)}
            </div>
            <svg className="pointer-events-none absolute inset-0 z-canvas h-full w-full" aria-hidden>
              {TAGS.map((t) => (
                <g key={t.key}>
                  {/* the picked tag's leader is drawn strong, the one under the pointer lighter, the rest barely there */}
                  <line ref={(el) => { lines.current[t.key] = el; }} stroke={tagKey === t.key ? "var(--accent)" : "var(--ink-3)"} strokeWidth={tagKey === t.key ? 1.5 : 1} strokeOpacity={tagKey === t.key ? 0.95 : hoverKey === t.key ? 0.7 : 0.14} visibility="hidden" />
                  <circle ref={(el) => { dots.current[t.key] = el; }} r={tagKey === t.key ? 3.5 : 2.5} fill={tagKey === t.key ? "var(--accent)" : "var(--ink-3)"} fillOpacity={tagKey === t.key || hoverKey === t.key ? 1 : 0.45} visibility="hidden" />
                </g>
              ))}
            </svg>
            {row("top")}
            {row("bottom")}
          </>
        ) : <EmptyState variant="text">No air handling unit in the registry.</EmptyState>}
      </div>
    </WsLayout>
  );
}
