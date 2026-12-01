"use client";
import { floorTemp, hvacRunning, readTemp, roomTempSource } from "@/data/hvac";
import type { DeviceDef, FloorId, Priority } from "@bms/shared";
import { ahuServing, ftIn, ZONE_BY_ID } from "@bms/shared";
import { isUnack } from "@/data/alarms";
import { FLOOR_LABEL, FLOORS, ROOMS } from "@/data/building";
import { useLive } from "@/data/live";
import { tags, useTagVersion } from "@/data/tags";
import { cap, fmt } from "@/lib/format";
import { useView, type SystemView } from "@/state/view";
import { roomSubDb } from "@/scene/overlay";
import { PriorityMark } from "@/ui";

/** aircenter-style info card that follows the pointer over floors, rooms and devices */
export function HoverCard() {
  const hover = useView((s) => s.hover);
  const sys = useView((s) => s.system);
  const reg = useLive((s) => s.registry);
  const alarms = useLive((s) => s.alarms);
  useTagVersion(400);
  if (!hover || !reg) return null;
  let body: React.ReactNode = null;
  if (hover.kind === "floor") body = <FloorBody f={hover.id as FloorId} sys={sys} />;
  if (hover.kind === "room") body = <RoomBody id={hover.id} sys={sys} />;
  if (hover.kind === "device") {
    const d = reg.deviceById.get(hover.id);
    if (d) body = <DeviceBody d={d} />;
  }
  if (!body) return null;
  const related = Object.values(alarms).filter((a) => a.state !== "SHELVED" && (hover.kind === "floor" ? a.floor === hover.id : hover.kind === "room" ? a.room === hover.id : a.device === hover.id));
  const top = related.sort((a, b) => a.priority - b.priority)[0];
  return (
    <div className="hovercard" style={{ left: Math.max(8, hover.x + 18), top: Math.max(8, hover.y + 18) }}>
      {body}
      {top && (
        <div className="mt-2 flex items-center gap-1.5 border-t border-line pt-2 text-2xs">
          <PriorityMark state={isUnack(top) ? "unack" : "acked"} priority={top.priority as Priority} px={12} />
          <span className="truncate">{top.message}</span>
          {related.length > 1 && <span className="num ml-auto text-ink-3">+{related.length - 1}</span>}
        </div>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-ink-3">{k}</span>
      <span className="num text-right">{v}</span>
    </div>
  );
}

function FloorBody({ f, sys }: { f: FloorId; sys: SystemView }) {
  const reg = useLive.getState().registry!;
  const devs = reg.devices.filter((d) => d.floor === f);
  const fl = f !== "SITE" ? FLOORS[f] : null;
  const rows: [string, React.ReactNode][] = [];
  if (sys === "hvac" || sys === "overview") {
    // AHUs, split ACs and exhaust fans on this level, and the temperature of the air supplied to it
    const hv = hvacRunning(reg, f);
    const t = floorTemp(reg, f);
    if (hv.total) rows.push(["HVAC units on", `${hv.on} / ${hv.total}`]);
    if (!Number.isNaN(t)) rows.push(["Indoor temperature", `${fmt(t, 1)} °C`]);
  }
  if (sys === "lighting" || sys === "overview") {
    const g = devs.filter((d) => d.kind === "lt-group");
    const kw = g.reduce((a, d) => a + tags.num(`${d.id}.kw`), 0);
    if (g.length) rows.push(["Lighting groups on", `${g.filter((d) => tags.bool(`${d.id}.on`)).length} / ${g.length}`], ["Lighting load", `${fmt(kw, 1)} kW`]);
  }
  if (sys === "fire") {
    const det = devs.filter((d) => ["smoke", "heat", "mcp"].includes(d.kind));
    rows.push(["Detectors & call points", String(det.length)], ["In alarm", String(det.filter((d) => tags.str(`${d.id}.state`) === "alarm").length)], ["Faults / disabled", String(det.filter((d) => ["fault", "disabled"].includes(tags.str(`${d.id}.state`))).length)]);
  }
  if (sys === "pa") {
    const z = reg.devices.filter((d) => d.kind === "pa-zone" && d.floor === f);
    rows.push(...z.map((d) => [d.tag, cap(tags.str(`${d.id}.state`))] as [string, React.ReactNode]));
  }
  if (sys === "energy") rows.push(["Feeders", f === "GF" ? "SMDB-GF-LS / RS" : f === "FF" ? "SMDB-FF-LS / RS" : f === "RF" ? "LV panel, ACP-03" : "Gensets, TX-01"]);
  return (
    <>
      <div className="micro">Floor</div>
      <div className="flex items-end justify-between">
        <div className="big text-display-sm">{FLOOR_LABEL[f]}</div>
        <div className="big num text-display text-ink-3">{f}</div>
      </div>
      {fl && <div className="mb-1.5 text-2xs text-ink-3">{fl.area.toLocaleString()} ft² · {fl.rooms.length} spaces</div>}
      <div className="space-y-0.5">{rows.map(([k, v]) => <Row key={k} k={k} v={v} />)}</div>
      <div className="micro mt-2 text-ink-3">Click to open floor</div>
    </>
  );
}

function RoomBody({ id, sys }: { id: string; sys: SystemView }) {
  const r = ROOMS.get(id);
  const reg = useLive.getState().registry!;
  if (!r) return null;
  const devs = reg.devicesByRoom.get(id) ?? [];
  const rows: [string, React.ReactNode][] = [];
  const grp = devs.find((d) => d.kind === "lt-group");
  const tsrc = roomTempSource(reg, id);
  if ((sys === "hvac" || sys === "overview") && tsrc) {
    const t = readTemp(tsrc);
    const src = reg.deviceById.get(tsrc.device);
    rows.push([tsrc.from === "ahu" ? "Zone temperature" : "Room temperature", Number.isNaN(t) ? "----" : `${fmt(t, 1)} °C`]);
    const ahu = ahuServing(id);
    if (ahu) rows.push(["Supplied by", `${ahu.tag} · ${cap(tags.str(`${ahu.id}.status`))}`]);
    if (src?.kind === "split") rows.push(["Split AC", `${src.tag} · ${cap(tags.str(`${src.id}.status`))} · set ${fmt(tags.num(`${src.id}.sp`), 1)} °C`]);
  }
  if ((sys === "lighting" || sys === "overview") && grp) rows.push(["Lighting", `${fmt(tags.num(`${grp.id}.level`), 0)} % · ${tags.str(`${grp.id}.mode`)}`], ["Occupancy", tags.bool(`${grp.id}.occupied`) ? "Occupied" : "Vacant"]);
  if (sys === "fire") {
    const det = devs.filter((d) => ["smoke", "heat", "mcp"].includes(d.kind));
    for (const d of det.slice(0, 4)) rows.push([d.tag, `${cap(tags.str(`${d.id}.state`))}${d.kind !== "mcp" ? " · " + fmt(tags.num(`${d.id}.value`), d.kind === "smoke" ? 2 : 1) + (d.kind === "smoke" ? " %/m" : " °C") : ""}`]);
    if (!det.length) rows.push(["Fire devices", "None in this space"]);
  }
  if (sys === "energy") {
    const db = roomSubDb(id);
    if (db) rows.push(["Supplied by", reg.deviceById.get(db)?.tag ?? db], ["Board load", `${fmt(tags.num(`${db}.kw`), 1)} kW · ${fmt(tags.num(`${db}.load`), 0)} %`]);
  }
  if (sys === "pa") {
    const z = reg.devices.find((d) => d.kind === "pa-zone" && d.zone === r.room.zone);
    if (z) rows.push(["PA zone", z.tag], ["Zone status", cap(tags.str(`${z.id}.state`))], ["Now playing", tags.str(`${z.id}.now`) || "—"]);
  }
  const w = r.bb[2] - r.bb[0], h = r.bb[3] - r.bb[1];
  return (
    <>
      <div className="micro">{FLOOR_LABEL[r.floor]} · {ZONE_BY_ID[r.room.zone]?.id ?? r.room.zone}</div>
      <div className="big mt-0.5 text-lg leading-tight">{r.room.name}</div>
      <div className="mb-1.5 text-2xs text-ink-3">{r.room.rect ? `${ftIn(w)} × ${ftIn(h)} · ` : ""}{Math.round(r.area)} ft²{r.room.beds ? ` · ${r.room.beds} beds` : ""}</div>
      <div className="space-y-0.5">{rows.map(([k, v]) => <Row key={k} k={k} v={v} />)}</div>
    </>
  );
}

const PRIMARY: Partial<Record<string, string[]>> = {
  smoke: ["state", "value"], heat: ["state", "value"], mcp: ["state"], sounder: ["on", "fault"],
  split: ["status", "rt", "sp", "mode"], ahu: ["status", "sat", "rat", "fan", "cool"], cu: ["status", "cap", "kw"], ef: ["status", "flow"], cav: ["status", "flow", "reheat", "rt"],
  fixture: ["level", "fail"], "lt-group": ["level", "occupied", "lux"], speaker: ["fault"],
  meter: ["kw", "load", "vll", "pf"], mccb: ["state"], acb: ["state"], genset: ["status", "kw", "fuel"], transformer: ["load", "oilT"],
  pump: ["status", "flow"], valve: ["status"], tank: ["level", "vol"], flowmeter: ["flow", "today"], ptx: ["bar"], ro: ["status", "cond"], ups: ["status", "load", "batt"],
};
function DeviceBody({ d }: { d: DeviceDef }) {
  const reg = useLive.getState().registry!;
  const pts = reg.pointsByDevice.get(d.id) ?? [];
  const keys = PRIMARY[d.kind] ?? pts.slice(0, 4).map((p) => p.key);
  return (
    <>
      <div className="micro">{d.system} · {d.kind}</div>
      <div className="mt-0.5 flex items-baseline justify-between gap-2">
        <div className="big text-lg">{d.tag}</div>
      </div>
      <div className="mb-1.5 truncate text-2xs text-ink-3">{d.name}</div>
      <div className="space-y-0.5">
        {keys.map((k) => {
          const p = pts.find((x) => x.key === k);
          if (!p) return null;
          const v = tags.get(p.idx), q = tags.q(p.idx);
          return <Row key={k} k={p.name} v={<span className={q === "stale" ? "q-stale" : ""}>{q === "bad" ? "----" : `${typeof v === "string" ? cap(v) : fmt(v, p.decimals ?? 1)}${p.unit && typeof v === "number" ? " " + p.unit : ""}`}</span>} />;
        })}
      </div>
    </>
  );
}
