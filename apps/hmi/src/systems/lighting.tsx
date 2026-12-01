"use client";
// Lighting (DALI via PLC): groups, scenes, exterior circuits, switching record.
import { Crosshair, Lightbulb, Moon } from "lucide-react";
import { useMemo, useState } from "react";
import type { DeviceDef, FloorId, Registry } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { bulkWrite, deviceAction, useCan } from "@/data/commands";
import { simNow, useLive } from "@/data/live";
import { tags, useBool, useNum, useStr, useTagVersion } from "@/data/tags";
import { clock, fmt } from "@/lib/format";
import { useView } from "@/state/view";
import { EventsPaged, openWs, RailCard, useApi, useGridPaged, useTick, WsLaunch, WsLayout } from "./kit";
import { RoomOverview } from "./overview";
import { AlarmMiniList, ContextShell, DeviceHeaderSub, LocateButton, roomSub, Section } from "./shared";
import { Button, Card, type Column, cx, DataTable, FilterChips, IconButton, Kv, Led, LinkButton, ListRow, PageDots, PowerButton, Ring, rootPx, SegmentedControl, Slider, Sparkline, Stat, StateChip, Switch, Tile, Tooltip, usePaged } from "@/ui";

const SCENES = ["off", "eco", "normal", "full", "night"] as const;
const SCENE_LBL: Record<string, string> = { off: "Off", eco: "Eco 50%", normal: "Normal 80%", full: "Full", night: "Night 30%" };
const ofKind = (reg: Registry | null, k: string) => (reg?.devicesBySystem.get("lighting") ?? []).filter((d) => d.kind === k);
const roomName = (d: DeviceDef) => ROOMS.get(d.room ?? "")?.room.name ?? "";
const select = (d: DeviceDef) => useView.getState().selectDevice(d.id, d.floor, d.room);
const WX = "RF.ROOF.ST.WX01";

export const recallScene = (scene: string, scope: "all" | "floor" | "zone" | "room", target = "") =>
  deviceAction(undefined, "scene", { system: "lighting", scene, scope, target }, `Scene "${SCENE_LBL[scene] ?? scene}" → ${scope === "all" ? "whole building" : `${scope} ${target}`}`);
const toAuto = (floor?: string) => deviceAction(undefined, "auto", { system: "lighting", floor }, floor ? `Lighting ${floor} → automatic` : "All lighting → automatic");

function totals(reg: Registry | null) {
  const g = ofKind(reg, "lt-group");
  let lit = 0, kw = 0, fails = 0, occ = 0, lvl = 0;
  for (const d of g) {
    const l = tags.num(`${d.id}.level`);
    if (l > 0) { lit++; lvl += l; }
    kw += tags.num(`${d.id}.kw`);
    fails += tags.num(`${d.id}.fails`);
    if (tags.bool(`${d.id}.occupied`)) occ++;
  }
  const ext = ofKind(reg, "lt-ext").reduce((a, d) => a + tags.num(`${d.id}.kw`), 0);
  return { n: g.length, lit, kw: kw + ext, ext, fails, occ, avg: lit ? lvl / lit : 0 };
}

// ---------------------------------------------------------------- right panel
function LightingStatusCard() {
  const reg = useLive((s) => s.registry);
  useTagVersion(900);
  const t = totals(reg);
  return (
    <Card title="Lighting · DALI" fit onExpand={openWs("lighting.groups")}>
      <div className="flex items-center gap-4">
        <Ring value={t.lit} total={t.n} label="LIT" size={Math.round(6.2 * rootPx())} color="var(--light)" />
        <div className="min-w-0 flex-1 text-xs">
          <Kv label="Lighting load">{fmt(t.kw, 1)} kW</Kv>
          <Kv label="Average level (lit)">{fmt(t.avg, 0)} %</Kv>
          <Kv label="Occupied spaces">{t.occ}</Kv>
          <Kv label="Lamp failures"><span className={t.fails ? "text-p4-text" : undefined}>{t.fails}</span></Kv>
          <Kv label="Daylight">{fmt(tags.num(`${WX}.solar`), 0)} W/m²</Kv>
        </div>
      </div>
    </Card>
  );
}

function ScenesCard() {
  const floor = useView((s) => s.floor);
  const canOp = useCan("operate");
  const scoped = floor && floor !== "SITE" ? floor : null;
  return (
    <Card title={scoped ? `Scenes · ${scoped}` : "Scenes · whole building"} fit>
      <div className="grid grid-cols-5 gap-1">
        {SCENES.map((sc) => (
          <Button key={sc} size="sm" className="min-w-0 px-1" icon={sc === "night" ? Moon : undefined} disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => (scoped ? recallScene(sc, "floor", scoped) : recallScene(sc, "all"))}>
            {SCENE_LBL[sc].split(" ")[0]}
          </Button>
        ))}
      </div>
      <Button className="mt-1.5 w-full" disabled={!canOp} reason="Your role cannot operate the plant" onClick={() => toAuto(scoped ?? undefined)}>
        Return {scoped ?? "all"} to automatic (occupancy & daylight)
      </Button>
    </Card>
  );
}

function ExteriorCard() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  // sizes to its content and pages only when its column is short (the list renders usePaged's reserve)
  const pg = usePaged(ofKind(reg, "lt-ext"), 2.25);
  return (
    <Card title="Exterior circuits · astronomical clock" fit bodyClass="flex flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1 overflow-hidden">
        {pg.slice.map((d) => (
          <ListRow key={d.id}>
            <LinkButton className="w-14 shrink-0 whitespace-nowrap font-semibold" onClick={() => select(d)}>{d.tag}</LinkButton>
            <span className="micro text-2xs">{tags.str(`${d.id}.mode`)}</span>
            <span className="num min-w-0 flex-1 text-right text-ink-2">{fmt(tags.num(`${d.id}.kw`), 1)} kW</span>
            <Switch point={`${d.id}.on`} />
          </ListRow>
        ))}
        <div aria-hidden style={{ height: pg.reserve }} />
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </Card>
  );
}

function FloorsCard({ className }: { className?: string }) {
  const reg = useLive((s) => s.registry);
  useTagVersion(1000);
  const groups = ofKind(reg, "lt-group");
  const rows = (["RF", "FF", "GF", "SITE"] as FloorId[]).map((f) => {
    const g = groups.filter((d) => d.floor === f);
    const lit = g.filter((d) => tags.num(`${d.id}.level`) > 0);
    return { f, n: g.length, lit: lit.length, kw: g.reduce((a, d) => a + tags.num(`${d.id}.kw`), 0), avg: lit.length ? lit.reduce((a, d) => a + tags.num(`${d.id}.level`), 0) / lit.length : 0 };
  });
  return (
    <Card title="By floor" className={className} fit bodyClass="flex flex-col" onExpand={openWs("lighting.groups")}>
      {rows.map((r) => (
        <ListRow key={r.f} className="flex-1 gap-3" onClick={() => useView.getState().selectFloor(r.f)}>
          <span className="big num w-10 text-lg leading-none">{r.f}</span>
          <span className="min-w-0 flex-1">
            <span className="num block text-ink-2">{r.lit}/{r.n} lit · {fmt(r.kw, 1)} kW</span>
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line"><span className="block h-full rounded-full bg-light" style={{ width: `${r.avg}%` }} /></span>
          </span>
        </ListRow>
      ))}
    </Card>
  );
}

export function LightingCards() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <LightingStatusCard />
      <ScenesCard />
      <ExteriorCard />
      <FloorsCard className="min-h-0 flex-auto" />
    </div>
  );
}

// ---------------------------------------------------------------- left panel
export function LightingHome() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1200);
  const t = totals(reg);
  const failing = ofKind(reg, "lt-group").filter((d) => tags.num(`${d.id}.fails`) > 0);
  return (
    <ContextShell back={false} micro="DALI via PLC · 6 lines" title="Lighting" sub={`${t.n} groups · ${ofKind(reg, "fixture").length} luminaires · ${fmt(t.kw, 1)} kW now`}>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Lit groups">{t.lit}<span className="text-xs text-ink-3">/{t.n}</span></Stat>
        <Stat label="Daylight">{fmt(tags.num(`${WX}.solar`), 0)}<span className="text-xs text-ink-3"> W/m²</span></Stat>
        <Stat label="Cloud">{fmt(tags.num(`${WX}.cloud`), 0)}<span className="text-xs text-ink-3"> %</span></Stat>
      </div>
      {/* on touch the rows keep 44 px, so the lists go two-up (a DALI line stacks its tag over its state) and drop their detail, which the inspector shows */}
      <Section title="DALI lines">
        <div className="flex flex-col comfortable:grid comfortable:grid-cols-2 comfortable:gap-x-2">
          {ofKind(reg, "dali-line").map((d) => (
            <ListRow key={d.id} dense onClick={() => select(d)} className="comfortable:flex-col comfortable:justify-center comfortable:!items-start comfortable:!gap-0.5">
              <span className="w-20 shrink-0 font-medium comfortable:w-auto">{d.tag}</span>
              <span className="num min-w-0 flex-1 truncate text-ink-3 comfortable:hidden">{(d.meta as { lpdb?: string })?.lpdb} · {tags.num(`${d.id}.devices`)} addr</span>
              <StateChip state={tags.str(`${d.id}.status`)} />
            </ListRow>
          ))}
        </div>
      </Section>
      <Section title={`Lamp failures · ${failing.length} groups`}>
        <div className="flex flex-col comfortable:grid comfortable:grid-cols-2 comfortable:gap-x-2">
          {failing.slice(0, 4).map((d) => (
            <ListRow key={d.id} dense onClick={() => select(d)}>
              <span className="w-22 shrink-0 font-medium comfortable:w-auto comfortable:min-w-0 comfortable:flex-1 comfortable:truncate">{d.tag}</span>
              <span className="min-w-0 flex-1 truncate text-ink-3 comfortable:hidden">{roomName(d)}</span>
              <span className="num text-p4-text">{tags.num(`${d.id}.fails`)} failed</span>
            </ListRow>
          ))}
        </div>
        {!failing.length && <div className="text-xs text-ink-3">All lamps healthy</div>}
      </Section>
      <Section title="Workspaces"><WsLaunch group="lighting" /></Section>
      <Section title="Lighting events" grow><EventsPaged filter={(e) => e.system === "lighting"} /></Section>
    </ContextShell>
  );
}

/** group faceplate: level, on/off, scene, mode, occupancy, fixtures */
function GroupControl({ g }: { g: DeviceDef }) {
  const level = useNum(`${g.id}.level`);
  const occ = useBool(`${g.id}.occupied`);
  const reg = useLive((s) => s.registry);
  useTagVersion(800);
  const fixtures = (reg?.devices ?? []).filter((d) => d.kind === "fixture" && d.parent === g.id);
  return (
    <>
      <div className="flex flex-none items-center justify-between gap-3">
        <div>
          <div className="micro">Level</div>
          <div className={cx("big num text-display-lg", level > 0 ? undefined : "text-ink-3")}>{fmt(level, 0)}<span className="text-base text-ink-3">%</span></div>
        </div>
        <PowerButton point={`${g.id}.on`} />
      </div>
      <div className="flex-none"><Slider unit="%" point={`${g.id}.level`} /></div>
      <div className="flex flex-none items-center justify-between gap-2"><span className="micro">Scene</span><SegmentedControl point={`${g.id}.scene`} labels={{ off: "Off", eco: "Eco", normal: "Norm", full: "Full", night: "Night" }} /></div>
      <div className="flex flex-none items-center justify-between gap-2"><span className="micro">Control</span><SegmentedControl point={`${g.id}.mode`} /></div>
      <div className="grid flex-none grid-cols-3 gap-2">
        <Stat label="Occupancy"><span className="text-sm">{occ ? "Occupied" : "Vacant"}</span></Stat>
        <Stat label="Light level">{fmt(tags.num(`${g.id}.lux`), 0)}<span className="text-xs text-ink-3"> lx</span></Stat>
        <Stat label="Power">{fmt(tags.num(`${g.id}.kw`) * 1000, 0)}<span className="text-xs text-ink-3"> W</span></Stat>
      </div>
      <Section title={`Luminaires · ${fixtures.length}`}>
        <div className="flex flex-wrap gap-1">
          {fixtures.map((f) => {
            const fail = tags.bool(`${f.id}.fail`);
            const l = tags.num(`${f.id}.level`);
            return (
              <Tooltip key={f.id} content={`${f.tag} · ${fail ? "lamp failure" : `${l}%`}`}>
                <button type="button" aria-label={`${f.tag}: ${fail ? "lamp failure" : `${l} %`}`} onClick={() => select(f)} className={cx("grid h-8 w-8 place-items-center rounded-xs border text-2xs", fail ? "border-p4-line text-p4-text" : "border-line-2")} style={!fail && l > 0 ? { background: `color-mix(in srgb, var(--light) ${Math.round(18 + l * 0.5)}%, transparent)` } : undefined}>
                  {fail ? "✕" : <Lightbulb className="ic" />}
                </button>
              </Tooltip>
            );
          })}
        </div>
      </Section>
    </>
  );
}

export function LightingRoom({ id }: { id: string }) {
  const r = ROOMS.get(id);
  const reg = useLive((s) => s.registry);
  const g = (reg?.devicesByRoom.get(id) ?? []).find((d) => d.kind === "lt-group");
  if (!r || !g) return <RoomOverview id={id} />;
  return (
    <ContextShell micro={`Lighting · ${g.tag} · ${(g.meta as { line?: string })?.line ?? ""}`} title={r.room.name} sub={roomSub(id)} right={<LocateButton d={g} />}>
      <GroupControl g={g} />
      <Section title="Alarms"><AlarmMiniList filter={(a) => a.room === id && a.system === "lighting"} max={2} /></Section>
    </ContextShell>
  );
}

export function LightingDevice({ d }: { d: DeviceDef }) {
  useTagVersion(900);
  const reg = useLive((s) => s.registry);
  switch (d.kind) {
    case "lt-group":
      return (
        <ContextShell micro={`DALI group · ${(d.meta as { line?: string })?.line ?? ""}`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
          <GroupControl g={d} />
        </ContextShell>
      );
    case "fixture": {
      const g = d.parent ? reg?.deviceById.get(d.parent) : undefined;
      const fail = tags.bool(`${d.id}.fail`);
      return (
        <ContextShell micro={`DALI luminaire · ${(d.meta as { watts?: number })?.watts ?? ""} W`} title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
          <Led on={fail} color="var(--p4)" label={fail ? "Lamp failure — driver not responding" : "Lamp OK"} px={14} />
          <Section title="Level (individual override)"><Slider unit="%" point={`${d.id}.level`} /></Section>
          {g && <Button onClick={() => select(g)}>Group {g.tag}</Button>}
          <Section title="Alarms"><AlarmMiniList filter={(a) => a.device === d.id} max={2} /></Section>
        </ContextShell>
      );
    }
    case "lt-ext":
      return (
        <ContextShell micro={`Exterior circuit · ${(d.meta as { db?: string })?.db ?? ""}`} title={d.tag} sub={<DeviceHeaderSub d={d} />}>
          <div className="flex items-center justify-between"><span className="text-xs">Circuit</span><Switch point={`${d.id}.on`} /></div>
          <div className="flex items-center justify-between"><span className="micro">Mode</span><SegmentedControl point={`${d.id}.mode`} /></div>
          <Section title="Circuit"><Kv label="Load">{fmt(tags.num(`${d.id}.kw`), 2)} kW</Kv><Kv label="Astronomical">On at dusk · off at dawn</Kv></Section>
          <Section title="Load · 24 h"><Sparkline point={`${d.id}.kw`} hours={24} height={36} /></Section>
        </ContextShell>
      );
    case "dali-line": {
      const groups = ofKind(reg, "lt-group").filter((g) => (g.meta as { line?: string })?.line === d.tag);
      return (
        <ContextShell micro="DALI line controller" title={d.tag} sub={`${(d.meta as { lpdb?: string })?.lpdb ?? ""} · ${(d.meta as { ip?: string })?.ip ?? ""}`} right={<StateChip state={tags.str(`${d.id}.status`)} />}>
          <Section title="Line"><Kv label="Addresses in use">{tags.num(`${d.id}.devices`)} / 64</Kv><Kv label="Groups">{groups.length}</Kv></Section>
          <Section title="Groups on this line" grow><GroupRows groups={groups} /></Section>
        </ContextShell>
      );
    }
    case "occ":
      return (
        <ContextShell micro="Occupancy sensor" title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
          <Led on={tags.bool(`${d.id}.occupied`)} label="Occupied" px={14} />
          <Led on={tags.bool(`${d.id}.motion`)} label="Motion" px={14} />
        </ContextShell>
      );
    default:
      return (
        <ContextShell micro="Daylight sensor" title={d.tag} sub={<DeviceHeaderSub d={d} />} right={<LocateButton d={d} />}>
          <div className="big num text-display-lg">{fmt(tags.num(`${d.id}.lux`), 0)}<span className="text-base text-ink-3"> lx</span></div>
          <Section title="Light level · 24 h"><Sparkline point={`${d.id}.lux`} hours={24} height={36} /></Section>
        </ContextShell>
      );
  }
}

function GroupRows({ groups }: { groups: DeviceDef[] }) {
  const pg = usePaged(groups, 2.25, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((g) => (
          <ListRow key={g.id} onClick={() => select(g)}>
            <span className="w-22 shrink-0 font-medium">{g.tag}</span>
            <span className="min-w-0 flex-1 truncate text-ink-3">{roomName(g)}</span>
            <span className="num">{fmt(tags.num(`${g.id}.level`), 0)}%</span>
          </ListRow>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

// ---------------------------------------------------------------- groups workspace
type FloorF = "all" | "GF" | "FF" | "RF" | "SITE";
type StF = "all" | "lit" | "off" | "manual" | "fail";

function GroupTile({ d, sel, onToggle }: { d: DeviceDef; sel: boolean; onToggle: () => void }) {
  const level = useNum(`${d.id}.level`);
  const mode = useStr(`${d.id}.mode`);
  const occ = useBool(`${d.id}.occupied`);
  const fails = useNum(`${d.id}.fails`);
  // the lit wash grows with the level up to 10 %, so muted text on a fully lit tile keeps 4.5:1
  return (
    <Tile role="button" tabIndex={0} aria-pressed={sel} onClick={onToggle} onKeyDown={(e) => (e.key === " " || e.key === "Enter") && onToggle()} checked={sel} className="relative flex min-w-0 flex-col justify-between overflow-hidden" style={!sel && level > 0 ? { background: `color-mix(in srgb, var(--light) ${Math.round(4 + level * 0.06)}%, var(--panel-2))` } : undefined}>
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-2xs font-semibold">{roomName(d)}</span>
        <IconButton icon={Crosshair} size="xs" label={`Locate ${d.tag} in 3D`} onClick={(e) => { e.stopPropagation(); select(d); }} />
      </div>
      <div className="flex items-end justify-between">
        <span className={`big num text-display-sm ${level > 0 ? "" : "text-ink-3"}`}>{fmt(level, 0)}<span className="text-xs text-ink-3">%</span></span>
        <span className="flex items-center gap-1.5">
          {occ && (
            <Tooltip content="Occupied">
              <span role="img" aria-label="Occupied" className="h-2 w-2 rounded-full bg-ink" />
            </Tooltip>
          )}
          {fails > 0 && <span className="num text-2xs text-p4-text">{fails}✕</span>}
        </span>
      </div>
      <div className="flex min-w-0 items-center justify-between gap-1 whitespace-nowrap">
        <span className="min-w-0 truncate text-2xs text-ink-3">{d.tag}</span>
        <span className={cx("micro text-2xs", mode === "manual" && "text-ink")}>{mode}</span>
      </div>
    </Tile>
  );
}

function GroupsRail({ ids, clear, floor }: { ids: string[]; clear: () => void; floor: FloorF }) {
  const canOp = useCan("operate");
  const [lvl, setLvl] = useState(80);
  const n = ids.length;
  if (!n)
    return (
      <RailCard title={floor === "all" ? "Building scenes" : `Scenes · ${floor}`}>
        <div className="text-2xs text-ink-3">Select groups to control them together, or recall a scene for {floor === "all" ? "the whole building" : `floor ${floor}`}.</div>
        {SCENES.map((sc) => <Button className="w-full justify-start" key={sc} disabled={!canOp} onClick={() => (floor === "all" ? recallScene(sc, "all") : recallScene(sc, "floor", floor))} reason="Your role cannot operate the plant">{SCENE_LBL[sc]}</Button>)}
        <Button className="w-full" disabled={!canOp} onClick={() => toAuto(floor === "all" ? undefined : floor)} reason="Your role cannot operate the plant">Return to automatic</Button>
      </RailCard>
    );
  return (
    <RailCard title={`Group control · ${n}`} right={<Button variant="ghost" size="sm" onClick={clear}>Clear</Button>}>
      <div className="flex gap-1.5">
        <Button className="flex-1" disabled={!canOp} onClick={() => bulkWrite(ids.map((i) => `${i}.on`), true, `${n} groups ON`)} reason="Your role cannot operate the plant">On</Button>
        <Button className="flex-1" disabled={!canOp} onClick={() => bulkWrite(ids.map((i) => `${i}.on`), false, `${n} groups OFF`)} reason="Your role cannot operate the plant">Off</Button>
      </div>
      <div>
        <div className="micro">Level</div>
        <Slider label="Level of the selected groups" value={lvl} onChange={setLvl} onCommit={(v) => bulkWrite(ids.map((i) => `${i}.level`), v, `${n} groups → ${v}%`)} disabled={!canOp} reason="Your role cannot operate the plant" />
      </div>
      <div className="micro">Scene</div>
      <div className="grid grid-cols-3 gap-1">
        {SCENES.map((sc) => <Button className="px-1 text-2xs" key={sc} disabled={!canOp} onClick={() => bulkWrite(ids.map((i) => `${i}.scene`), sc, `${n} groups scene → ${sc}`)} reason="Your role cannot operate the plant">{sc}</Button>)}
      </div>
      <Button disabled={!canOp} onClick={() => bulkWrite(ids.map((i) => `${i}.mode`), "auto", `${n} groups → automatic`)} reason="Your role cannot operate the plant">Automatic</Button>
    </RailCard>
  );
}

export function LightingGroupsWorkspace() {
  const reg = useLive((s) => s.registry);
  useTagVersion(1200);
  const [floor, setFloor] = useState<FloorF>("all");
  const [sf, setSf] = useState<StF>("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const all = ofKind(reg, "lt-group");
  const byFloor = all.filter((d) => floor === "all" || d.floor === floor);
  const match = (d: DeviceDef, f: StF) => f === "all" || (f === "lit" ? tags.num(`${d.id}.level`) > 0 : f === "off" ? tags.num(`${d.id}.level`) === 0 : f === "manual" ? tags.str(`${d.id}.mode`) === "manual" : tags.num(`${d.id}.fails`) > 0);
  const items = byFloor.filter((d) => match(d, sf));
  const g = useGridPaged(items, 8.6, 6, 0.5);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <WsLayout rail={<GroupsRail ids={[...sel]} clear={() => setSel(new Set())} floor={floor} />}>
      <div className="flex flex-none flex-wrap items-center gap-3">
        <FilterChips<FloorF> value={floor} onChange={setFloor} options={[{ value: "all", label: "All", count: all.length }, ...(["GF", "FF", "RF", "SITE"] as const).map((f) => ({ value: f, label: f, count: all.filter((d) => d.floor === f).length }))]} />
        <span className="h-5 w-px bg-line" />
        <FilterChips<StF> value={sf} onChange={setSf} options={[{ value: "all", label: "All" }, { value: "lit", label: "Lit", count: byFloor.filter((d) => match(d, "lit")).length }, { value: "off", label: "Off", count: byFloor.filter((d) => match(d, "off")).length }, { value: "manual", label: "Manual", count: byFloor.filter((d) => match(d, "manual")).length }, { value: "fail", label: "Lamp failure", count: byFloor.filter((d) => match(d, "fail")).length }]} />
        <div className="flex-1" />
        <Button onClick={() => setSel(new Set(g.slice.map((d) => d.id)))}>Select page</Button>
        <Button onClick={() => setSel(new Set(items.map((d) => d.id)))}>Select all {items.length}</Button>
      </div>
      <div ref={g.ref} className="min-h-0 flex-1" style={g.style}>
        {g.ready && g.slice.map((d) => <GroupTile key={d.id} d={d} sel={sel.has(d.id)} onToggle={() => toggle(d.id)} />)}
      </div>
      <div className="flex flex-none items-center justify-between">
        <span className="micro">{items.length} groups · {sel.size} selected</span>
        <PageDots page={g.page} pages={g.pages} onPage={g.setPage} />
      </div>
    </WsLayout>
  );
}

// ---------------------------------------------------------------- switching record
interface SwitchRec { t: number; group: string; tag: string; room: string; on: boolean; level: number; source: string }
type Src = "all" | "manual" | "schedule" | "auto" | "gang" | "emergency";
type Rng = "today" | "24h" | "7d";

export function LightingLogWorkspace() {
  const [rng, setRng] = useState<Rng>("today");
  const [src, setSrc] = useState<Src>("all");
  const tick = useTick(15_000);
  const path = useMemo(() => {
    const now = simNow();
    const from = rng === "today" ? now - ((now + 5 * 3600_000) % 86400_000) : now - (rng === "24h" ? 1 : 7) * 86400_000;
    return `/api/lighting/switching?from=${from}&to=${now}`;
  }, [rng, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, loading } = useApi<SwitchRec[]>(path);
  const recs = useMemo(() => (data ?? []).map((r, i) => ({ ...r, key: `${r.t}-${r.group}-${i}` })), [data]);
  const rows = recs.filter((r) => src === "all" || r.source === src);
  const count = (s: Src) => recs.filter((r) => s === "all" || r.source === s).length;
  const cols: Column<(typeof rows)[number]>[] = [
    { key: "t", label: "Time", width: "5rem", className: "num", render: (r) => clock(r.t) },
    { key: "tag", label: "Group", width: "6.5rem", render: (r) => <span className="font-medium">{r.tag}</span> },
    { key: "room", label: "Space", width: "minmax(0,1fr)", render: (r) => r.room },
    { key: "on", label: "Switched", width: "5.5rem", render: (r) => <span className={cx("chip", r.on && "is-lit")}>{r.on ? "ON" : "OFF"}</span> },
    { key: "lvl", label: "Level", width: "4rem", className: "num text-right", render: (r) => `${r.level}%` },
    { key: "src", label: "Source", width: "6.5rem", render: (r) => <span className={cx("micro", r.source === "emergency" ? "text-p2-text" : (r.source === "manual" || r.source === "gang") && "text-ink")}>{r.source}</span> },
  ];
  const topRooms = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of recs) m.set(r.room, (m.get(r.room) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [recs]);
  return (
    <WsLayout rail={
      <RailCard title="Summary">
        {(["auto", "schedule", "manual", "gang", "emergency"] as Src[]).map((s) => <Kv key={s} label={s}>{count(s)}</Kv>)}
        <div className="micro mt-2">Most switched spaces</div>
        {topRooms.map(([room, c]) => <Kv key={room} label={room}>{c}</Kv>)}
      </RailCard>
    }>
      <div className="flex flex-none flex-wrap items-center gap-3">
        <SegmentedControl label="Log period" value={rng} onChange={setRng} options={[{ value: "today", label: "Today" }, { value: "24h", label: "24 h" }, { value: "7d", label: "7 days" }]} />
        <FilterChips<Src> value={src} onChange={setSrc} options={(["all", "auto", "schedule", "manual", "gang", "emergency"] as Src[]).map((s) => ({ value: s, label: s === "all" ? "All sources" : s, count: count(s) }))} />
      </div>
      <DataTable label="Lighting switching log" rows={rows} columns={cols} rowKey={(r) => r.key} empty={loading && !data ? "Loading…" : "No switching recorded for this range — records accumulate while the gateway runs"} />
    </WsLayout>
  );
}
