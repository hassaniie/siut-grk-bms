"use client";
// Component gallery (development only): each design-system component with its variants and states, dark and light
// side by side, built from the production components in "@/ui". Open /ui while the HMI runs in development.
import { Bell, Building2, Download, Eye, Fan, Flame, Lightbulb, Locate, Play, Search, Snowflake, Square, Thermometer, Wind, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Alarm } from "@bms/shared";
import {
  AlarmRow,
  AnalogBar,
  BandBar,
  Bar,
  Button,
  Card,
  Checkbox,
  DataTable,
  DateRangePicker,
  Dialog,
  Drawer,
  EmptyState,
  FilterChips,
  Gauge,
  HoverCard,
  IconButton,
  Kbd,
  Kv,
  Led,
  Notice,
  PageDots,
  PriorityMark,
  Progress,
  Radio,
  Ring,
  SegmentedControl,
  Select,
  Skeleton,
  Slider,
  Sparkline,
  Spinner,
  Stat,
  StateChip,
  Stepper,
  Switch,
  Tabs,
  TextField,
  Tile,
  Toast,
  Tooltip,
  Value,
  type DateRange,
} from "@/ui";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel mb-3 flex break-inside-avoid flex-col gap-3 p-4">
      <h2 className="micro">{title}</h2>
      {children}
    </section>
  );
}
const Row = ({ children, top }: { children: ReactNode; top?: boolean }) => <div className={`flex flex-wrap gap-3 ${top ? "items-start" : "items-center"}`}>{children}</div>;
function Cell({ cap, children }: { cap: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span className="micro">{cap}</span>
      {children}
    </div>
  );
}

const NOW = Date.UTC(2026, 10, 29, 10, 0);
const alarm = (o: Partial<Alarm>): Alarm =>
  ({ id: o.id ?? "a", point: "p", device: "d", system: "fire", floor: "GF", priority: 1, message: "FIRE — smoke detected", value: true, state: "UNACK_ACTIVE", activeAt: NOW - 120_000, count: 1, ...o }) as Alarm;
const SPARK = [21.8, 22, 22.3, 22.1, 22.6, 23, 22.8, 23.4, 23.2, 23.6, 23.5, 23.9, 23.7, 24.1];

interface Unit {
  tag: string;
  place: string;
  mode: string;
  t: number;
}
const UNITS: Unit[] = [
  { tag: "SPL-GF-01", place: "Reception", mode: "cool", t: 23.6 },
  { tag: "SPL-GF-02", place: "Pharmacy store", mode: "cool", t: 22.4 },
  { tag: "SPL-GF-03", place: "Server room", mode: "cool", t: 20.1 },
  { tag: "SPL-GF-04", place: "Doctors' room 2", mode: "heat", t: 21.6 },
  { tag: "SPL-FF-01", place: "Ward office", mode: "dry", t: 24.8 },
  { tag: "SPL-FF-02", place: "Nurses' station", mode: "fan", t: 25.2 },
];

type Theme = "dark" | "light";
type Density = "compact" | "comfortable";

function Gallery({ theme, density }: { theme: Theme; density: Density }) {
  const [mode, setMode] = useState("cool");
  const [fan, setFan] = useState("med");
  const [sw, setSw] = useState(true);
  const [chk, setChk] = useState(true);
  const [radio, setRadio] = useState("a");
  const [text, setText] = useState("");
  const [pw, setPw] = useState("password");
  const [show, setShow] = useState(false);
  const [floor, setFloor] = useState<string | null>("GF");
  const [room, setRoom] = useState<string | null>(null);
  const [sp, setSp] = useState(23);
  const [dim, setDim] = useState(60);
  const [range, setRange] = useState<DateRange>({ preset: "24h" });
  const [view, setView] = useState("overview");
  const [sel, setSel] = useState<string | null>("SPL-GF-04");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "tag", dir: "asc" });
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(false);
  const [drawer, setDrawer] = useState(true);
  const rows = [...UNITS].filter((u) => filter === "all" || u.mode === filter).sort((a, b) => (sort.key === "t" ? a.t - b.t : a.tag.localeCompare(b.tag)) * (sort.dir === "asc" ? 1 : -1));

  return (
    <div data-theme={theme} data-density={density} className="flex min-w-0 flex-col gap-3 bg-bg p-3 text-ink">
      <div className="flex items-baseline justify-between">
        <span className="big text-display-sm">{theme === "dark" ? "Dark" : "Light"}</span>
        <span className="micro">{density}</span>
      </div>
      <div className="columns-2xl gap-3">

      <Section title="Button">
        <Row>
          <Button variant="primary">Page this zone</Button>
          <Button icon={Play}>Start all</Button>
          <Button variant="ghost" icon={Locate}>
            Locate
          </Button>
          <Button variant="danger" icon={Square}>
            Stop all
          </Button>
          <Button pressed icon={Eye}>
            X-ray
          </Button>
        </Row>
        <Row>
          <Cell cap="sm">
            <Button size="sm">Ack alarm</Button>
          </Cell>
          <Cell cap="md">
            <Button>Ack panel (5)</Button>
          </Cell>
          <Cell cap="lg">
            <Button size="lg">Continue</Button>
          </Cell>
          <Cell cap="Loading">
            <Button loading>Starting</Button>
          </Cell>
          <Cell cap="Disabled, with reason">
            <Button disabled reason="Your role can't operate the plant">
              Reset
            </Button>
          </Cell>
          <Cell cap="Primary disabled">
            <Button variant="primary" disabled>
              Return to auto
            </Button>
          </Cell>
        </Row>
      </Section>

      <Section title="IconButton">
        <Row>
          <IconButton icon={Bell} label="Mute the alarm horn" shortcut="M" />
          <IconButton icon={Locate} label="Locate" size="sm" />
          <IconButton icon={X} label="Remove" size="xs" />
          <IconButton icon={Eye} label="X-ray" pressed />
          <IconButton icon={Download} label="Export" bordered />
          <IconButton icon={Download} label="Export" disabled reason="Nothing to export" />
        </Row>
      </Section>

      <Section title="SegmentedControl">
        <Row>
          <Cell cap="AC mode">
            <SegmentedControl label="Mode" value={mode} onChange={setMode} options={[{ value: "auto", label: "Auto" }, { value: "cool", label: "Cool", icon: Snowflake }, { value: "heat", label: "Heat", icon: Flame }, { value: "dry", label: "Dry" }, { value: "fan", label: "Fan", icon: Fan }]} />
          </Cell>
          <Cell cap="sm · one option disabled">
            <SegmentedControl label="Fan speed" size="sm" value={fan} onChange={setFan} options={[{ value: "low", label: "Low" }, { value: "med", label: "Med" }, { value: "high", label: "High", disabled: "Not on this unit" }]} />
          </Cell>
          <Cell cap="Disabled">
            <SegmentedControl label="View" value="3d" disabled reason="Viewer role: read only" options={[{ value: "3d", label: "3D" }, { value: "plan", label: "Plan" }]} />
          </Cell>
        </Row>
      </Section>

      <Section title="Switch · Checkbox · Radio">
        <Row>
          <Switch label="Schedule enabled" showLabel checked={sw} onChange={setSw} />
          <Switch label="Mute zone" showLabel checked={false} />
          <Switch label="Locked" showLabel checked disabled reason="Set by the fire alarm" />
        </Row>
        <Row>
          <Checkbox label="Include acknowledged" checked={chk} onChange={setChk} />
          <Checkbox label="All sections" checked="mixed" onChange={() => {}} />
          <Checkbox label="Invalid" checked={false} invalid onChange={() => {}} />
          <Checkbox label="Disabled" checked={false} disabled onChange={() => {}} />
        </Row>
        <Row>
          <Radio name={`r-${theme}`} value="a" label="CSV" checked={radio === "a"} onChange={() => setRadio("a")} />
          <Radio name={`r-${theme}`} value="b" label="PDF" checked={radio === "b"} onChange={() => setRadio("b")} />
          <Radio name={`r-${theme}`} value="c" label="Excel" checked={radio === "c"} onChange={() => setRadio("c")} disabled />
        </Row>
      </Section>

      <Section title="TextField · Select">
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Work order title" value={text} onChange={setText} placeholder="For example: replace F9 filter, AHU-02" help="Shown on the technician's list" />
          <TextField label="Search alarms" size="md" icon={Search} value="" onChange={() => {}} placeholder="Tag, room or message" />
          <TextField label="Password" type={show ? "text" : "password"} value={pw} onChange={setPw} action={{ icon: Eye, label: show ? "Hide password" : "Show password", onClick: () => setShow((v) => !v), pressed: show }} />
          <TextField label="Set point" value="31" onChange={() => {}} error="Enter 18 to 28 °C" />
          <Select label="Floor" value={floor} onChange={setFloor} options={[{ value: "GF", label: "Ground floor" }, { value: "FF", label: "First floor" }, { value: "RF", label: "Roof" }, { value: "SITE", label: "Site" }]} />
          <Select label="Room" value={room} onChange={setRoom} searchable placeholder="Choose a room…" options={[{ value: "GF-EMR", label: "Emergency", group: "Ground floor" }, { value: "GF-XRAY", label: "X-ray", group: "Ground floor" }, { value: "GF-PHA", label: "Pharmacy", group: "Ground floor" }, { value: "FF-ISO1", label: "Isolation room 1", group: "First floor" }, { value: "FF-DIA", label: "Dialysis bays", group: "First floor", disabled: true }]} />
        </div>
      </Section>

      <Section title="Stepper · Slider · DateRangePicker">
        <Row top>
          <Cell cap="Set point">
            <Stepper label="Set point" value={sp} onChange={setSp} min={18} max={28} hint />
          </Cell>
          <Cell cap="sm · disabled">
            <Stepper label="Set point" value={22} size="sm" disabled reason="Viewer role: read only" hint />
          </Cell>
          <div className="w-56">
            <Cell cap="Dimming">
              <Slider label="Dimming" value={dim} onChange={setDim} />
            </Cell>
          </div>
        </Row>
        <DateRangePicker value={range} onChange={setRange} />
      </Section>

      <Section title="Card · Tile · Value · Stat · Kv">
        <div className="grid grid-cols-2 gap-3">
          <Card title="Air handling units" actions={<span className="micro">5 running</span>} onExpand={() => {}} fit>
            <div className="grid grid-cols-3 gap-2">
              <Stat label="Supply air" sub="43 % RH">
                <Value value={15.8} unit="°C" />
              </Stat>
              <Stat label="Return air">
                <Value value={22.7} unit="°C" />
              </Stat>
              <Stat label="Fan">
                <Value value={70} unit="%" decimals={0} />
              </Stat>
            </div>
          </Card>
          <Card title="Selected" selected fit>
            <Kv label="Airflow (DP switch)">Proven</Kv>
            <Kv label="Fresh-air damper">
              <Value value={30} unit="%" decimals={0} />
            </Kv>
            <Kv label="F9 bag filter">
              <Value value={243} unit="Pa" decimals={0} tone={2} />
            </Kv>
          </Card>
        </div>
        <Row>
          <Cell cap="Good">
            <Value value={23.6} unit="°C" size="lg" />
          </Cell>
          <Cell cap="Stale">
            <Value value={23.6} unit="°C" size="lg" quality="stale" />
          </Cell>
          <Cell cap="Bad">
            <Value value={null} unit="°C" size="lg" quality="bad" />
          </Cell>
          <Cell cap="Out of limits">
            <Value value={27.6} unit="°C" size="lg" tone={2} />
          </Cell>
          <Cell cap="Display">
            <Value value={84} unit="%" size="display-lg" decimals={0} />
          </Cell>
          <Tile tone="p2">
            <div className="micro">Tile · P2 edge</div>
            <div className="num">Pressure −1.9 Pa</div>
          </Tile>
        </Row>
      </Section>

      <Section title="StateChip · PriorityMark · Led">
        <Row>
          <StateChip state="fire" blink />
          <StateChip state="prealarm" />
          <StateChip state="fault" />
          <StateChip state="offline" />
          <StateChip state="live" label="Broadcasting" />
          <StateChip state="disabled" />
          <StateChip state="running" />
        </Row>
        <Row>
          {([1, 2, 3, 4] as const).map((p) => (
            <PriorityMark key={p} priority={p} />
          ))}
          <PriorityMark priority={1} state="unack" />
          <PriorityMark priority={2} state="rtn-unack" />
          <PriorityMark priority={1} size="sm" />
          <PriorityMark priority={1} size="lg" />
        </Row>
        <Row>
          <Led on tone="p1" label="Fire" blink />
          <Led on tone="p3" label="Fault" />
          <Led on label="Silenced" />
          <Led on={false} label="Sounders" />
          <Led on tone="cool" label="Cooling" />
          <Led on tone="heat" label="Heating" />
          <Led on tone="fan" label="Fan only" />
        </Row>
      </Section>

      <Section title="Meters · Sparkline">
        <div className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-3">
            <Cell cap="Bar · feeder load 62 %">
              <div className="w-full">
                <Bar value={62} />
              </div>
            </Cell>
            <Cell cap="Bar · past warn 92 %">
              <div className="w-full">
                <Bar value={92} warn={80} alarm={95} />
              </div>
            </Cell>
            <Cell cap="Bar · tank 64 % (water)">
              <div className="w-full">
                <Bar value={64} tone="water" />
              </div>
            </Cell>
            <Cell cap="BandBar · 22.4 °C in 20–25">
              <div className="w-full">
                <BandBar value={22.4} band={[20, 25]} min={15} max={30} label="22.4 °C, band 20 to 25" />
              </div>
            </Cell>
            <Cell cap="BandBar · too warm 26.1 °C">
              <div className="w-full">
                <BandBar value={26.1} band={[20, 25]} min={15} max={30} tone="p2" />
              </div>
            </Cell>
          </div>
          <div className="flex flex-col gap-3">
            <AnalogBar value={2.22} max={6} pre={3} alm={5} unit="%/m" decimals={2} />
            <Row>
              <Gauge value={1248} max={2000} warn={1600} alarm={1900} unit="kW" size={130} />
              <Ring value={13} total={20} label="On" size={100} />
            </Row>
            <Sparkline data={SPARK} height={40} />
          </div>
        </div>
      </Section>

      <Section title="DataTable · FilterChips · PageDots">
        <div className="flex h-72 flex-col">
          <DataTable
            label="Split units"
            rows={rows}
            rowKey={(u) => u.tag}
            selected={sel}
            onSelect={(u) => setSel(u.tag)}
            sort={sort}
            onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k && s.dir === "asc" ? "desc" : "asc" }))}
            filters={{ value: filter, onChange: setFilter, options: [{ value: "all", label: "All", count: UNITS.length }, { value: "cool", label: "Cool", count: 3 }, { value: "heat", label: "Heat", count: 1 }] }}
            columns={[
              { key: "tag", label: "Tag", width: "6.5rem", render: (u) => u.tag, sortable: true },
              { key: "place", label: "Place", width: "minmax(0,1fr)", render: (u) => u.place },
              { key: "mode", label: "Mode", width: "5.5rem", render: (u) => <Led on tone={u.mode === "heat" ? "heat" : u.mode === "fan" ? "fan" : u.mode === "dry" ? "dry" : "cool"} label={u.mode} /> },
              { key: "t", label: "Room", width: "5rem", align: "end", render: (u) => <Value value={u.t} unit="°C" />, sortable: true },
            ]}
          />
        </div>
        <Row>
          <FilterChips value="fire" onChange={() => {}} options={[{ value: "all", label: "All", count: 46 }, { value: "fire", label: "Fire", count: 6 }, { value: "hvac", label: "HVAC", count: 24 }]} />
          <PageDots page={page} pages={5} onPage={setPage} />
        </Row>
        <div className="flex h-72 flex-col rounded-md border border-line p-2">
          <DataTable label="Work orders" rows={[] as Unit[]} rowKey={(u) => u.tag} columns={[{ key: "tag", label: "Number", width: "6rem", render: (u) => u.tag }, { key: "p", label: "Work order", width: "minmax(0,1fr)", render: (u) => u.place }]} empty={{ icon: Building2, title: "No work orders", body: "Work orders raised from alarms and faceplates appear here.", action: { label: "Create work order", onClick: () => {} } }} count={false} />
        </div>
      </Section>

      <Section title="AlarmRow · EmptyState">
        <div>
          <AlarmRow alarm={alarm({ id: "1" })} place="SD-GF-048 · Emergency" now={NOW} onOpen={() => {}} onAck={() => {}} />
          <AlarmRow alarm={alarm({ id: "2", priority: 2, state: "ACK_ACTIVE", message: "Isolation room lost negative pressure", activeAt: NOW - 840_000 })} place="RPM-FF-001 · Isolation room 1" now={NOW} onOpen={() => {}} />
          <AlarmRow alarm={alarm({ id: "3", priority: 3, state: "UNACK_RTN", message: "Smoke detector fault", activeAt: NOW - 172_800_000 })} place="SD-GF-042 · X-ray control" now={NOW} onOpen={() => {}} onAck={() => {}} />
          <AlarmRow alarm={alarm({ id: "4", priority: 4, category: "maintenance", message: "Filter loading · AHU-02 F9", wo: "WO-0012" })} now={NOW} />
        </div>
        <div className="h-36 rounded-md border border-line">
          <EmptyState icon={Bell} title="No alarms on this floor" body="New alarms appear here and in the banner." />
        </div>
      </Section>

      <Section title="Tabs · Drawer">
        <Tabs label="HVAC views" value={view} onChange={setView} tabs={[{ id: "overview", label: "Overview" }, { id: "ahu", label: "AHUs", icon: Wind, badge: 5 }, { id: "splits", label: "Splits", icon: Snowflake, badge: 11 }, { id: "fans", label: "Exhaust fans", icon: Fan }]} />
        <div className="relative h-56 overflow-hidden rounded-md border border-line bg-bg-2">
          <Drawer title="System cards" open={drawer} onOpenChange={setDrawer}>
            <Tile>
              <div className="micro">AHU-01</div>
              <div className="num">SA 15.8 · RA 23.7</div>
            </Tile>
            <Tile>
              <div className="micro">AHU-02</div>
              <div className="num">SA 15.1 · RA 22.7</div>
            </Tile>
          </Drawer>
        </div>
      </Section>

      <Section title="Dialog · Toast · Notice · Tooltip · HoverCard">
        <Row>
          <Button variant="danger" onClick={() => setDialog(true)}>
            Open select-before-operate dialog
          </Button>
          <Tooltip content="Locate the device in the 3D view" shortcut="L">
            <Button icon={Locate}>Hover or focus me</Button>
          </Tooltip>
        </Row>
        <Dialog
          open={dialog}
          eyebrow="Select before operate"
          title="Stop AHU-04?"
          tone="danger"
          target={[
            { label: "Device", value: "AHU-04 · Roof AHU plant room" },
            { label: "Command", value: "Stop" },
          ]}
          expiresAt={dialog ? Date.now() + 30_000 : undefined}
          confirmLabel="Operate"
          onConfirm={() => setDialog(false)}
          onCancel={() => setDialog(false)}
        >
          It supplies the left waiting areas and Dialysis bays 1–2. Those rooms will warm by about 1 °C in 10 minutes.
        </Dialog>
        <div className="grid grid-cols-2 gap-2">
          <Toast status="pending" title="Sending set point 23.0 °C" detail="AC-03 · IT room" />
          <Toast status="confirmed" title="Set point confirmed" detail="AC-03 · read back in 1.2 s" />
          <Toast status="failed" title="Command failed" detail="No reply from the split AC gateway" />
          <Toast status="timeout" title="No confirmation in 5 s" detail="AHU-04 start · check the plant" />
        </div>
        <Notice tone="p1" title="Reset refused" onDismiss={() => {}}>
          2 detectors still sense smoke: SD-GF-047, SD-GF-048.
        </Notice>
        <Notice tone="accent">This console shows a live view only: control is on the duty gateway.</Notice>
        <HoverCard title="Smoke detector · SD-GF-047" style={{ position: "relative" }}>
          <div>
            <StateChip state="alarm" />
          </div>
          <Kv label="Obscuration">
            <Value value={6.5} unit="%/m" decimals={2} />
          </Kv>
          <Kv label="Room">Emergency</Kv>
        </HoverCard>
      </Section>

      <Section title="Loader · Kbd">
        <Row>
          <Spinner label="Starting AHU-04" />
          <Kbd>M</Kbd>
          <Kbd>Esc</Kbd>
        </Row>
        <div className="grid grid-cols-2 gap-3">
          <Skeleton shape="card" />
          <div className="flex flex-col gap-3">
            <Progress value={64} label="Exporting alarm record" />
            <Row>
              <Thermometer className="ic" aria-hidden />
              <Lightbulb className="ic" aria-hidden />
              <span className="text-xs text-ink-3">Icons at icon-sm, stroke 1.75</span>
            </Row>
          </div>
        </div>
      </Section>
      </div>
    </div>
  );
}

/** The gallery's own controls, kept in the address (?theme=dark&density=comfortable) so a view can be linked. */
function useQueryState<T extends string>(key: string, initial: T, allowed: readonly T[]): [T, (v: T) => void] {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get(key) as T | null;
    if (q && allowed.includes(q)) setV(q);
  }, []); // read once, after hydration
  const set = (nv: T) => {
    setV(nv);
    const u = new URL(window.location.href);
    if (nv === initial) u.searchParams.delete(key);
    else u.searchParams.set(key, nv);
    window.history.replaceState(null, "", u);
  };
  return [v, set];
}

export default function UiKit() {
  const [theme, setTheme] = useQueryState<"both" | Theme>("theme", "both", ["both", "dark", "light"]);
  const [density, setDensity] = useQueryState<Density>("density", "compact", ["compact", "comfortable"]);
  return (
    <div className="flex h-full flex-col bg-bg-2 text-ink">
      <header className="flex flex-none flex-wrap items-center gap-4 border-b border-line bg-panel px-4 py-2">
        <span className="font-semibold">Components</span>
        <span className="micro">SIUT Gujjar Khan · BMS · design system phase 2</span>
        <div className="flex-1" />
        <SegmentedControl label="Theme" size="sm" value={theme} onChange={setTheme} options={[{ value: "both", label: "Both" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
        <SegmentedControl label="Density" size="sm" value={density} onChange={setDensity} options={[{ value: "compact", label: "Compact" }, { value: "comfortable", label: "Comfortable" }]} />
        <span className="text-xs text-ink-3">The type size follows this device.</span>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className={`grid gap-px ${theme === "both" ? "grid-cols-2" : "grid-cols-1"}`}>
          {theme !== "light" && <Gallery theme="dark" density={density} />}
          {theme !== "dark" && <Gallery theme="light" density={density} />}
        </div>
      </div>
    </div>
  );
}
