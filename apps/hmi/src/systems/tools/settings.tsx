"use client";
// Settings: display, annunciation, simulation & Scenario Director, session, system information.
import { Check, Gauge, LogOut, Play, RotateCcw, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Bench3D, Permission, SessionInfo } from "@bms/shared";
import { can, ROLE_LABEL, SCENARIOS } from "@bms/shared";
import { toast } from "@/data/commands";
import { api, gatewayName } from "@/data/gateway";
import { disconnect, simNow, useLive } from "@/data/live";
import { useSession } from "@/data/session";
import { clock, dateStr, dateTime } from "@/lib/format";
import { BENCH_SECONDS, runBench, useBench } from "@/scene/bench";
import { useView, type Quality } from "@/state/view";
import { RailCard, useApi, useTick, WsLayout } from "../kit";
import { ago } from "@/lib/format";
import { Button, Card, cx, IconButton, Kv, ListRow, PageDots, SegmentedControl, Select, Switch, TextField, Tile, Tooltip, usePaged } from "@/ui";

function Row({ label, sub, children }: { label: string; sub?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line py-2">
      <div className="min-w-0"><div className="text-xs">{label}</div>{sub && <div className="truncate text-2xs text-ink-3">{sub}</div>}</div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function DisplayCard() {
  const v = useView();
  const [audio, setAudio] = useState(() => { try { return localStorage.getItem("bms.audio") !== "0"; } catch { return true; } });
  return (
    <Card title="Display & annunciation" fit>
      <Row label="Theme" sub="Dark for control rooms, light for offices"><SegmentedControl label="Theme" value={v.theme} onChange={v.setTheme} options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} /></Row>
      <Row label="3D quality" sub={QUALITY_SUB[v.quality]}>
        <Select<Quality> label="3D quality" hideLabel size="md" value={v.quality} onChange={(q) => q && v.setQuality(q)} options={(Object.keys(QUALITY_LABEL) as Quality[]).map((q) => ({ value: q, label: QUALITY_LABEL[q] }))} />
      </Row>
      <BenchRow />
      <div className="grid grid-cols-2 gap-x-4">
      <Row label="Room labels" sub="Names on cut-open floors"><Switch label="Room labels" checked={v.labels} onChange={(x) => v.toggle("labels", x)} /></Row>
      <Row label="CAD underlay" sub="Architectural plan on the floor slab"><Switch label="CAD underlay" checked={v.underlay} onChange={(x) => v.toggle("underlay", x)} /></Row>
      <Row label="3D locator in workspaces"><Switch label="3D locator in workspaces" checked={v.locator} onChange={(x) => v.toggle("locator", x)} /></Row>
      <Row label="Audible alarms" sub="P1 double beep · P2 single beep (this console)"><Switch label="Audible alarms" checked={audio} onChange={(x) => { setAudio(x); try { localStorage.setItem("bms.audio", x ? "1" : "0"); } catch {} }} /></Row>
      </div>
    </Card>
  );
}

const QUALITY_LABEL: Record<Quality, string> = { low: "Low", medium: "Medium", high: "High", control: "Control room PC" };
const QUALITY_SUB: Record<Quality, string> = {
  low: "Tablets and older graphics",
  medium: "Laptops",
  high: "Best looking; steps down once on a slow GPU",
  control: "Full detail at a fixed resolution, all day",
};
const VERDICT: Record<Bench3D["verdict"], string> = { smooth: "smooth", ok: "acceptable", slow: "too slow" };
const benchLine = (b: Bench3D) => `${b.fps} fps · 95 % of frames in ${b.p95} ms · ${VERDICT[b.verdict]} on ${QUALITY_LABEL[b.preset]}`;

/** G4: measure this console's 3D performance at the current preset */
function BenchRow() {
  const { running, last } = useBench();
  // the name typed in the results list, read when the run starts
  const name = () => { try { return localStorage.getItem("bms.bench.device") ?? ""; } catch { return ""; } };
  return (
    <Row label="3D benchmark" sub={running ? "Running in the main view…" : last ? benchLine(last) : `About ${BENCH_SECONDS} s: flies the model and times every frame`}>
      <Button icon={Gauge} disabled={running} onClick={() => void runBench(name()).then((r) => toast(r ? `3D benchmark: ${benchLine(r)}` : "3D benchmark stopped: nothing recorded", r ? (r.verdict === "slow" ? "error" : "ok") : "info"))}>Run</Button>
    </Row>
  );
}
function useDeviceName() {
  const [name, setName] = useState(() => { try { return localStorage.getItem("bms.bench.device") ?? ""; } catch { return ""; } });
  const save = (v: string) => { setName(v); try { localStorage.setItem("bms.bench.device", v); } catch {} };
  return [name, save] as const;
}

/** the benchmark results of every console that ran it, newest first */
function BenchList() {
  const { data } = useApi<Bench3D[]>("/api/bench", 30_000);
  const last = useBench((s) => s.last);
  const [name, setName] = useDeviceName();
  const list = data ?? [];
  const pg = usePaged(list, 2.4, 0);
  void last; // a new local result refreshes the list on the next poll
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-line pt-2">
      <div className="flex items-center gap-2">
        <span className="micro flex-1">3D benchmarks · {list.length}</span>
        <TextField label="Name of this console" hideLabel size="md" className="w-38 min-w-0" value={name} maxLength={60} placeholder="Name this console" onChange={setName} />
      </div>
      <div ref={pg.ref} className="min-h-0 flex-1">
        {list.length ? pg.slice.map((b) => (
          <Tooltip key={b.id} content={`${b.renderer} · ${b.canvas[0]}×${b.canvas[1]} at ${b.dpr}× · ${b.ua}`}>
          <ListRow>
            <span className="min-w-0 flex-1"><span className="block truncate">{b.device || b.renderer || "Unnamed console"}</span><span className="block truncate text-2xs text-ink-3">{QUALITY_LABEL[b.preset]} · {b.canvas[0]}×{b.canvas[1]} · {b.user ?? ""} · {ago(b.at, Date.now())} ago</span></span>
            <span className="num shrink-0 text-right">{b.fps} fps<span className="block text-2xs text-ink-3">p95 {b.p95} ms</span></span>
            <span className={cx("chip shrink-0", b.verdict === "slow" && "tone-p3")}>{VERDICT[b.verdict].toUpperCase()}</span>
          </ListRow>
          </Tooltip>
        )) : <div className="py-1 text-2xs text-ink-3">No results yet. Run the benchmark on each control-room PC and tablet, at the preset each will use.</div>}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

function SimCard() {
  const sim = useLive((s) => s.sim);
  const user = useSession((s) => s.user);
  useTick(1000);
  const allowed = can(user?.role, "supervise");
  const setSpeed = (speed: string) => api("/api/sim", { method: "POST", body: JSON.stringify({ speed: Number(speed) }) }).then(() => toast(`Simulation speed ×${speed}`, "ok")).catch((e: Error) => toast(e.message, "error"));
  const t = simNow();
  return (
    <Card title="Simulation (demo plant)" fit>
      <div className="flex items-end justify-between">
        <div><div className="micro">Simulated time · PKT</div><div className="big num text-display">{clock(t)}</div><div className="text-2xs text-ink-3">{dateStr(t)}</div></div>
        <div className="text-right text-2xs text-ink-3">{sim?.scenario ? <>Scenario <span className="text-ink">{SCENARIOS.find((s) => s.id === sim.scenario)?.title ?? sim.scenario}</span></> : "Normal operation"}</div>
      </div>
      <Row label="Time acceleration" sub="Speeds up physics, schedules and history">
        <SegmentedControl label="Time acceleration" value={String(sim?.speed ?? 1)} disabled={!allowed} onChange={setSpeed} options={["1", "10", "60", "300"].map((x) => ({ value: x, label: `×${x}` }))} />
      </Row>
      <div className="mt-2 text-2xs text-ink-3">The gateway runs a physics simulator in place of PLCs and vendor APIs. Real drivers (Modbus, BACnet, HTTP) plug in behind the same interface — see the integration guide.</div>
    </Card>
  );
}

function SessionCard() {
  const user = useSession((s) => s.user);
  const perms: Permission[] = ["view", "ack", "operate", "supervise", "admin"];
  const lbl: Record<Permission, string> = { view: "View", ack: "Acknowledge", operate: "Operate", supervise: "Supervise", admin: "Administer" };
  return (
    <Card title="Session" className="min-h-0 flex-1" bodyClass="flex flex-col">
      <div className="flex items-end justify-between">
        <div><div className="big text-display-sm">{user?.name}</div><div className="text-2xs text-ink-3">{user?.username} · {user ? ROLE_LABEL[user.role] : ""}</div></div>
        <Button icon={LogOut} className="shrink-0" onClick={() => { disconnect(); useSession.getState().logout(); }}>Sign out</Button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {perms.map((p) => {
          const ok = can(user?.role, p);
          return (
            <span key={p} className={cx("chip", ok ? "text-ink" : "opacity-disabled")}>
              {ok ? <Check className="ic ic-xs" aria-hidden /> : <X className="ic ic-xs" aria-hidden />}
              {lbl[p]}
              <span className="sr-only">{ok ? "allowed" : "not allowed"}</span>
            </span>
          );
        })}
      </div>
      <div className="mt-2 line-clamp-2 flex-none text-2xs text-ink-3">Permissions are enforced by the gateway; critical commands also need select-before-operate. A console idle for 30 min asks who is there before its next control command.</div>
      {can(user?.role, "admin") && <SessionList />}
    </Card>
  );
}

/** signed-in consoles (administrators): who, where from, last input; end one remotely (a lost tablet, a forgotten sign-out) */
function SessionList() {
  const { data, reload } = useApi<SessionInfo[]>("/api/auth/sessions", 15_000);
  const list = data ?? [];
  const end = (s: SessionInfo) =>
    api(`/api/auth/sessions/${encodeURIComponent(s.sid)}`, { method: "DELETE" })
      .then(() => { toast(`Session of ${s.username} ended`, "ok"); reload(); })
      .catch((e: Error) => toast(e.message, "error"));
  const pg = usePaged(list, 2.25, 0);
  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col border-t border-line pt-2">
      <div className="micro flex-none">Signed-in consoles · {list.length}</div>
      <div ref={pg.ref} className="min-h-0 flex-1">
      {pg.slice.map((s) => (
        <ListRow key={s.sid}>
          <span className="min-w-0 flex-1 truncate"><span className="font-medium">{s.username}</span><span className="text-ink-3"> · {ROLE_LABEL[s.role]}{s.demo ? " (demo)" : ""} · {s.ip ?? "?"}</span></span>
          <Tooltip content="Last input at that console"><span className="num shrink-0 text-ink-3">{ago(s.lastInput, Date.now())}</span></Tooltip>
          {s.current ? <span className="chip shrink-0">This console</span> : <Button className="shrink-0" onClick={() => void end(s)}>End</Button>}
        </ListRow>
      ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </div>
  );
}

interface SystemStatus {
  role: string; field: string; lagMs: number; uptimeS: number; ntp: { server: string; ok: boolean; offsetMs?: number; error?: string } | null; simSpeed: number; demo: boolean;
  history: null | { kind?: "sqlite" | "postgres"; where?: string; bytes?: number; since?: number | null; timescale?: boolean; health: { state: "ok" | "buffering" | "down"; detail?: string; queued?: number; dropped?: number } };
}
const FIELD_LABEL: Record<string, string> = { simulator: "simulator (demo)", running: "running", starting: "starting", restarting: "restarting", down: "DOWN" };
/** S9: where history goes and whether it is getting there */
function historyText(h: SystemStatus["history"]): ReactNode {
  if (!h) return "live 12 h only (BMS_HISTORY=memory)";
  const mb = h.bytes ? `${(h.bytes / 1048576).toFixed(h.bytes > 104857600 ? 0 : 1)} MB` : "";
  const where = h.kind === "postgres" ? `PostgreSQL ${h.where ?? ""}${h.timescale ? " (TimescaleDB)" : ""}` : "SQLite";
  if (h.health.state !== "ok")
    return (
      <Tooltip content={h.health.detail}>
                <span className="text-p3-text">
        {where}: not reachable, {h.health.queued?.toLocaleString("en-GB") ?? 0} rows waiting{h.health.dropped ? `, ${h.health.dropped.toLocaleString("en-GB")} dropped` : ""}
      </span>
              </Tooltip>
    );
  return `${where}${mb ? ` · ${mb}` : ""}${h.since ? ` · since ${dateTime(h.since).slice(0, 6)}` : ""}`;
}

/** S7/S11: the gateway's role, field drivers, responsiveness and clock */
function GatewayHealth() {
  const { data } = useApi<SystemStatus>("/api/system", 15_000);
  if (!data) return <Kv label="Gateway health">…</Kv>;
  const up = data.uptimeS < 3600 ? `${Math.round(data.uptimeS / 60)} min` : data.uptimeS < 172800 ? `${(data.uptimeS / 3600).toFixed(1)} h` : `${Math.round(data.uptimeS / 86400)} d`;
  const clockText = !data.ntp ? "not checked (no BMS_NTP_SERVER)" : data.ntp.ok ? `${(data.ntp.offsetMs ?? 0) >= 0 ? "+" : ""}${data.ntp.offsetMs} ms from ${data.ntp.server}` : `${data.ntp.server} not answering`;
  const clockBad = data.ntp && (!data.ntp.ok || Math.abs(data.ntp.offsetMs ?? 0) > 1000);
  return (
    <>
      <Kv label="Role · field drivers"><span className={data.field === "down" ? "text-p2-text" : undefined}>{data.role} · {FIELD_LABEL[data.field] ?? data.field}</span></Kv>
      <Kv label="Responsiveness · uptime">{data.lagMs} ms · {up}</Kv>
      <Kv label="Clock">{data.simSpeed !== 1 ? <span>simulated ×{data.simSpeed} · </span> : null}<span className={clockBad ? "text-p3-text" : undefined}>{clockText}</span></Kv>
      <Kv label="History">{historyText(data.history)}</Kv>
    </>
  );
}

function AboutCard() {
  const reg = useLive((s) => s.registry);
  const conn = useLive((s) => s.conn);
  return (
    <Card title="System" className="min-h-0 flex-1" bodyClass="flex flex-col">
      <div className="grid flex-none grid-cols-2 gap-x-4">
        <Kv label="Gateway">{gatewayName()}</Kv>
        <Kv label="Link">{conn}</Kv>
        <Kv label="Devices · points">{reg?.devices.length ?? 0} · {reg?.points.length.toLocaleString() ?? 0}</Kv>
        <GatewayHealth />
        <Kv label="Registry hash">{reg?.hash}</Kv>
        <Kv label="Build">HMI 0.2 demo · Next.js + three.js · ISA-101 / ISA-18.2</Kv>
      </div>
      <BenchList />
    </Card>
  );
}

function ScenarioRail() {
  const user = useSession((s) => s.user);
  const sim = useLive((s) => s.sim);
  const allowed = can(user?.role, "admin") || can(user?.role, "supervise");
  const list = [...SCENARIOS, { id: "reset", title: "Reset everything", description: "Return all simulations to normal operation and real time.", system: "site" as const }];
  const pg = usePaged(list, 4.1, 0);
  const run = (id: string, title: string) => api(`/api/scenarios/${id}`, { method: "POST", body: "{}" }).then(() => toast(`Scenario: ${title}`, "ok")).catch((e: Error) => toast(e.message, "error"));
  return (
    <RailCard title="Scenario director" right={sim?.scenario ? <span className="chip pulse text-p2-text">RUNNING</span> : undefined}>
      <div ref={pg.ref} className="min-h-0 flex-1">
        {pg.slice.map((s) => (
          <ListRow key={s.id} className="h-16">
            <div className="min-w-0 flex-1"><div className="truncate text-xs font-medium">{s.title}</div><div className="line-clamp-2 text-2xs leading-tight text-ink-3">{s.description}</div></div>
            <IconButton icon={s.id === "reset" ? RotateCcw : Play} bordered label={s.id === "reset" ? "Reset everything" : `Run scenario: ${s.title}`} disabled={!allowed} reason="Supervisor or administrator" onClick={() => run(s.id, s.title)} />
          </ListRow>
        ))}
      </div>
      <PageDots page={pg.page} pages={pg.pages} onPage={pg.setPage} />
    </RailCard>
  );
}

export function SettingsWorkspace() {
  return (
    <WsLayout rail={<ScenarioRail />}>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
        <div className="flex min-h-0 flex-col gap-3">
          <DisplayCard />
          <SessionCard />
        </div>
        <div className="flex min-h-0 flex-col gap-3">
          <SimCard />
          <AboutCard />
        </div>
      </div>
    </WsLayout>
  );
}
