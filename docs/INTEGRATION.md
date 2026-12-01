# Field integration guide

How the HMI gets live data today (simulator) and how PLCs, BACnet panels, Modbus meters and vendor APIs plug in
without changing the HMI.

## 1. Data path

```
field device ──► Driver ──► TagDB ──► alarms / automation / historian
                                 └──► WebSocket deltas ──► HMI tag store ──► screens
HMI command ──► WebSocket cmd ──► CommandService (RBAC, select-before-operate) ──► Driver.write/action ──► field
```

- The gateway owns the **registry**: `packages/shared/src/config/devices.json` lists devices; `templates.ts`
  expands each device kind into points (unit, range, writability, permission, SBO flag, alarm definitions,
  example field mapping). Gateway and HMI expand the same file the same way, so a point's numeric `idx` is its
  wire id. The registry hash is sent in `hello`; a mismatch makes the HMI reload the registry.
- Tag naming: `<FLOOR>.<ROOM>.<SYS>.<DEVICE>.<point>`, e.g. `GF.EMR.FA.SD03.state`, `RF.LV.EN.EMI1.kw`.
- Every value carries **quality** (`good`, `stale`, `bad`, `manual`, `init`) and a timestamp. Drivers must set
  `bad` when a device stops answering; the HMI then shows hatched `----` instead of a frozen value.

## 2. Driver contract

```ts
// apps/gateway/src/drivers/driver.ts
export interface Driver {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  write(point: PointDef, value: Scalar, user: string): Promise<DriverResult>;          // single point
  action(device: DeviceDef | undefined, system: string | undefined, action: string,
         args: Record<string, unknown>, user: string): Promise<DriverResult>;          // panel / group commands
}
```

A field driver:

1. Polls or subscribes using each point's `source` mapping and calls `tagdb.set(idx, value, quality)`.
   Numeric changes smaller than the point's display resolution are not re-broadcast (deadband in TagDB).
2. Implements `write()` by translating to the field protocol and **confirming by read-back**; resolve `{ ok: true }`
   only when the device reports the new state. `CommandService` times out after 5 s and reports `timeout`.
3. Implements panel-level `action()`s where the protocol has them (fire panel ack / silence / reset, HVAC group
   commands, PA broadcasts, scene recall, pump trip reset).

The gateway runs one driver, `FieldRouter` (`apps/gateway/src/drivers/router.ts`): points listed in the site's
`data/field.json` go to the field drivers (section 4), everything else to the simulator in demo mode (or nowhere,
showing no data, with `BMS_DEMO=false`). Commissioning connects one device at a time; a field point is never written
by the simulator again. BACnet/IP devices (the fire alarm panel) are reached through the BACnet bridge (section 4b);
Modbus RTU on RS-485 through a Modbus TCP gateway.

## 3. Point mapping (the `source` field)

| Driver | Mapping fields | Example | Typical systems |
| --- | --- | --- | --- |
| `bacnet` | `object`, `property` | `life-safety-point,12` (present-value), its `direct-reading` | Fire alarm panel (BACnet/IP, through the bridge) |
| `modbus` | `unit`, `register` | unit 12, register 40011 (2 registers, float) | Energy analysers, gensets, water PLC, PFI, UPS |
| `http` | `path` | `/api/v1/zones/Z03/state` | PA server, SolaX Cloud, a vendor's HTTP gateway |
| `dali` | `unit`, `register` | DALI-over-Modbus gateway address | Lighting groups and luminaires via PLC |

The mappings generated in `devices.json` are **examples** for documentation; replace them with the commissioning
register maps (meter model, PLC tag list, BACnet EDE file, vendor API docs).

## 3b. HVAC plant points

The HVAC plant is the one on the tender drawings (AC panel schedules, ceiling and roof plans) and the mechanical
schedule H003: five DX air handling units with their roof condensing units, wall-mounted split ACs in the technical
rooms, exhaust fans and two CAV boxes for the isolation rooms (`AHUS`, `CONDENSING_UNITS`, `EXHAUST_FANS`,
`SPLIT_ACS`, `CAV_BOXES` in `packages/shared/src/catalog.ts`; there is no VRF). This is the BMS side of the point
list: map it to the AHU controllers' register list from the controls vendor. Writable points are in *italics*.

| Device | Points | Alarms |
| --- | --- | --- |
| AHU-01…05 (DX coil, supply fan on a VFD, G4 and F9 filters) | *`on`* (supervisor, select-before-operate), `status` (run / stopped / fault / fire-stop), *`sp`* 18–28 °C, `sat` `sah` `rat` `rah`, `fan` %, `pr` Pa, `flow` (proven / no-flow / off), `damper` %, `g4` `f9` Pa, `coil` %, `cool` (cooling / idle / no-cooling / off), `smoke`, `fire`, `kw` `kwh` `hours`; AHU-03 also `heater` % and `duty` (its duty condensing unit) | HV-211 trip, HV-212 airflow failure, HV-213 not cooling, HV-214 duct smoke, HV-311 fire stop, HV-411 G4 and HV-412 F9 dirty (maintenance) |
| Condensing units CU-01, CU-02, CU-03A/B (duty and standby), CU-04, CU-05 | `status` (run / standby / off / fault), `cap` %, `kw`, `ambient`, `hours` | HV-215 fault |
| Exhaust fans EF-01…14 | *`on`*, `status` (run / off / trip), `flow`, `hours` | HV-231 trip (EF-07, the isolation rooms' fan: HV-122, P2), HV-232 no airflow |
| Split ACs AC-01…11 (Modbus gateway) | *`on`*, *`mode`* (cool / heat / fan / dry / auto), *`fan`* (auto / low / med / high), *`sp`* 16–30 °C, `rt`, `status` (run / standby / off / fault / offline), `err`, `kw` `kwh` `hours` | HV-201 high temperature in a critical room, HV-301 fault, HV-401 communication lost |
| CAV boxes CAV-01, CAV-02 (isolation rooms, fed by AHU-05) | `flow` %, `damper` %, `reheat` %, `rt`, *`sp`* 20–26 °C, `status` (ok / low-flow / off) | HV-241 low airflow (P2) |

On a fire alarm the cause and effect stops every AHU and exhaust fan (the emergency-shutdown input on each AC panel in
the drawings) and the fire zone's split ACs (5b). `apps/gateway/field.example.json` maps AHU-01 and AC-03 as examples.

## 4. Field drivers and `data/field.json`

The field drivers (`apps/gateway/src/drivers/`) speak **Modbus TCP** (`modbus.ts`, no dependencies: function codes
1–6 and 16, exception replies, one request at a time per connection, which every gateway and serial converter accepts;
Modbus RTU devices on RS-485 are reached through a Modbus TCP gateway), **HTTP/JSON** vendor APIs (PA server, SolaX,
any vendor gateway with an HTTP interface) and **BACnet/IP** through the BACnet bridge (section 4b). A site file maps
points to connections; copy `apps/gateway/field.example.json` to `data/field.json`:

```json
{
  "connections": {
    "lv-panel": { "protocol": "modbus-tcp", "host": "10.20.4.21", "port": 502, "pollMs": 1000, "timeoutMs": 1500 },
    "ahu-ddc":  { "protocol": "modbus-tcp", "host": "10.20.2.21", "port": 502, "pollMs": 1000, "timeoutMs": 1500 },
    "pa":       { "protocol": "http", "baseUrl": "http://10.20.4.10", "pollMs": 5000, "headers": { "Authorization": "Bearer …" } }
  },
  "points": {
    "RF.LV.EN.EMI1.kw":        { "conn": "lv-panel", "unit": 1, "table": "holding", "address": 3059, "type": "f32" },
    "RF.LV.EN.ACBI1.state":    { "conn": "lv-panel", "unit": 10, "table": "discrete", "address": 0,
                                 "map": { "true": "closed", "false": "open" }, "write": { "table": "coil", "address": 0 } },
    "GF.AHU1.HV.AHU01.status": { "conn": "ahu-ddc", "unit": 1, "table": "input", "address": 0,
                                 "map": { "0": "stopped", "1": "run", "2": "fault", "3": "fire-stop" }, "write": false },
    "GF.AHU1.HV.AHU01.sp":     { "conn": "ahu-ddc", "unit": 1, "table": "holding", "address": 10, "type": "u16", "scale": 0.1 },
    "GF.ZONE.PA.Z01.volume":   { "conn": "pa", "path": "/api/v1/zones/Z01", "json": "/volume",
                                 "write": { "method": "PUT", "body": { "volume": "$value" } } }
  }
}
```

- Modbus: `table` coil, discrete, holding or input; `address` is the protocol address (0-based: holding register
  40001 is address 0); `type` bool, u16, s16, u32, s32 or f32; `wordOrder` big (high word first) or little; `bit`
  picks one bit of a status register; `scale` and `offset` (raw × scale + offset); `map` turns raw values into states.
  Neighbouring registers of one unit are read in one request (up to 120 registers, gaps up to 8 bridged).
- HTTP: one GET per `path` per poll, shared by every point on it; `json` is a JSON pointer into the answer.
- Commands: `write` names where a command goes (or `false` for read-only); a command is confirmed only when the device
  reads back the new value within 3 s, so the HMI never shows a command as done that the plant did not do.
- A connection that stops answering turns its points "bad" (hatched on every console) and logs an event; it is tried
  again every few seconds. The configuration is checked at start: unknown points, connections or addresses are logged
  as events and left out.
- The drivers run in their own process under the gateway's watchdog (section 12): a driver that crashes or hangs is
  restarted, and the API, alarms and consoles carry on meanwhile.

## 4b. BACnet bridge (`apps/bacnet-bridge`)

The fire alarm panel speaks BACnet/IP. A small Python service next to the gateway (the FRS's "Python for hardware")
does the BACnet side with **bacpypes3** (pinned to 0.0.110, no other packages). It is itself a BACnet device on the
site network, and the gateway's field-driver process talks to it over one local TCP connection per device (JSON, one
message per line).

**Set up and run.** `npm run bridge:setup` makes its Python environment (`apps/bacnet-bridge/.venv`; on Windows:
`py -m venv apps\bacnet-bridge\.venv` then `apps\bacnet-bridge\.venv\Scripts\python -m pip install -r
apps\bacnet-bridge\requirements.txt`). `npm start` then runs the bridge under the same watchdog as the gateway when
`data/field.json` names a BACnet device (`BMS_BRIDGE=1` forces it, `0` never); `npm run bridge` runs it alone. Its
settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `BMS_BRIDGE_BACNET` | `127.0.0.1:47808` | The bridge's own BACnet/IP address on the BACnet network, with the mask: `10.20.1.5/24` |
| `BMS_BRIDGE_INSTANCE` | 47900 | Its device instance: unique on the site's BACnet network |
| `BMS_BRIDGE_LISTEN` | `127.0.0.1:47900` | Where the gateway connects; keep it on this host |
| `BMS_BRIDGE_KEY` | – | Shared secret, the same for the bridge and the gateway. Set it: the bridge can silence and reset the fire panel |

**field.json.** A connection per BACnet device, its points by object (as in the panel's EDE object list), and the panel
commands under `actions`, keyed by the device they belong to:

```json
"connections": { "fire-panel": { "protocol": "bacnet", "address": "10.20.1.10", "instance": 1001 } },
"points": {
  "GF.EMR.FA.SD01.state": { "conn": "fire-panel", "object": "life-safety-point,1",
                            "map": { "quiet": "normal", "pre-alarm": "prealarm", "alarm": "alarm", "fault": "fault", "disabled": "disabled" } },
  "GF.EMR.FA.SD01.value": { "conn": "fire-panel", "object": "life-safety-point,1", "property": "direct-reading" },
  "GF.EMR.FA.SND01.on":   { "conn": "fire-panel", "object": "binary-input,1" }
},
"actions": {
  "GF.SEC.FA.FACP": { "conn": "fire-panel",
    "ack":     { "write": { "object": "binary-value,4", "value": "active" } },
    "silence": { "operation": "silence" }, "resound": { "operation": "unsilence" }, "reset": { "operation": "reset" },
    "disable": { "write": { "object": "$device", "property": "mode", "value": "disabled" } },
    "enable":  { "write": { "object": "$device", "property": "mode", "value": "on" } } }
}
```

- Connection: `address` (`10.20.1.10`, `10.20.1.10:47808`, or `network:mac` for an MS/TP device behind a BACnet
  router), `instance` (checked on first contact: an address that answers as another device is reported, not read),
  `bridge` (default `127.0.0.1:47900`), `cov` (default true), `pollMs` (1000), `integrityMs` (30 000), `timeoutMs` (4000).
- Points: `object` as `type,instance`; `property` (default `present-value`); `index` for an array element; `map` from
  BACnet names (`active`, `pre-alarm`, multi-state numbers) to the point's states; `scale`/`offset`; `write` with an
  `object`, `property` and `priority` (1–16, default 8), or `false`.
- Actions: `operation` sends a LifeSafetyOperation (`silence`, `unsilence`, `reset`, `reset-alarm`, … to the whole
  panel, or to one `object`); `write` writes a property, where object `$device` is the object of the device the command
  is for (a detector's own life-safety point). A write is confirmed by reading it back, unless `"confirm": false` (a
  momentary acknowledge input).

**How values arrive.** The bridge subscribes to changes of value (confirmed notifications, 5-minute lifetime, renewed),
so an alarm reaches the BMS as the panel reports it. Every `integrityMs` it reads everything again (ReadPropertyMultiple
in batches, or property by property where a device lacks it), and every `pollMs` it reads what COV does not carry (a
detector's `direct-reading`) and objects that refuse a subscription. Quality comes from the status flags:
out-of-service or overridden shows as "manual"; a fault makes a reading "bad", except a life-safety object's own state,
where "fault" is the state. A life-safety object in mode `disabled` reports `disabled`. A device that stops answering
turns its points "bad" with the reason in the event log, and so does a lost bridge; both are retried.

**Commands.** Point writes go at their priority and are confirmed by reading back within 3 s. Panel commands from the
fire faceplate (acknowledge, silence, re-sound, reset) and detector commands (disable, enable) go to the panel; its
refusal comes back in words ("The fire panel refused the reset, usually because a detector still senses smoke").
A command on a panel device that `actions` does not map (a walk test) is refused, never simulated. The BMS's own side
follows the panel: its fire alarms are acknowledged with the panel's, and cause & effect is restored only once the
panel's devices report normal, so a reset the panel accepts while a detector still senses does not bring the air
handling back. A detector on the panel going into alarm starts the BMS's cause & effect like any other (the panel's own
life-safety outputs, sounders and hard-wired shutdowns, stay with the panel).

**Testing without the panel.** `npm run bridge:panel` starts a simulated BACnet panel (`sim_panel.py`: the Emergency
department's two smoke detectors, the corridor call point, the sounder, zone GF-E and the panel status objects) with a
text control port: `printf 'smoke 1\n' | nc 127.0.0.1 47910` (also `clear`, `callpoint 3`, `fault 2`, `restore 2`,
`status`). `test/bacnet.test.ts` runs the bridge against it.

**Still to do at the site.** The panel's object list (EDE file) and BACnet network details give the real mapping. Alarm
times are when the bridge received the change: a panel's own event timestamps need the bridge in the panel's
notification-class recipient list (event notifications are not handled yet). Across subnets BACnet/IP needs a BBMD;
foreign-device registration is not built in yet.

## 5. Commands, permissions and select-before-operate

- Point writes need the point's `perm` (`operate` or `supervise`); actions use the table in
  `apps/gateway/src/core/commands.ts` (`ack`/`silence` → ack, `reset`/`disable`/`test`/`hotkey` → supervise, ...).
- Points with `sbo: true` and the actions `reset` and `hotkey` (all off) require a **select** first: the gateway
  issues a token valid for 30 s for that user and target; the operate request must carry it.
- Roles: admin ⊃ supervisor ⊃ operator ⊃ view; management and viewer are read-only. The HMI hides or disables
  what a role cannot do, but the gateway is the authority.

## 5b. Cause & effect

The automation (`apps/gateway/src/core/automation.ts`, rules in `CE_RULES`) is the gateway's own: it runs on a real
site exactly as in the demo. Its triggers are points, whoever serves them (a detector on the BACnet panel, the ATS
controller, a tank level transmitter), and each action is a command through the same driver as an operator's, so it
reaches the field drivers for mapped devices and the simulator for the rest in demo mode. A step shows "done" only when
the device confirmed its commands, "failed" with the device's reason when it did not, and "skipped" when there is
nothing to command (a fire zone without split ACs, units that are not connected to the BMS).

| Rule | Trigger | Commands |
| --- | --- | --- |
| CE-01 fire | A detector or call point `state` = `alarm`: once per fire zone | Every AHU and exhaust fan `on` ← false, the fire interlock (commanded even when a state is not known); each split AC running in the fire zone `on` ← false; PA `broadcast` Code Red to the zone and standby to the adjacent zones; lighting `emergency` on the floor |
| CE-01 reset | Every detector back from `alarm` (the panel has been reset) | What the response switched off (and was known to be on) back on; escape lighting released; PA All Clear |
| CE-02 WAPDA | The ATS `phase` point | Nothing: the ATS controller transfers; the run records its sequence |
| CE-03 tanks | Both underground tank `level`s below 10 % | Transfer pumps `mode` ← manual, `run` ← false; inlet valve V-01 `open` ← true; pumps back to their mode when a tank is above 15 % (the inlet stays open) |

A detector whose reading is lost keeps its last state, so losing it never ends a fire response. To commission it,
map the target points in `data/field.json` with the rest of their device (AHU `on` and `status`, exhaust fan `on` and
`status`, split AC `on`, pump `mode` and `run`, valve `open`). Panel-style actions (the PA broadcast, escape lighting) reach a field system only
through `actions`, which is BACnet-only for now: on a site without the demo plant those steps report that no field
driver handles them. The lift recall and door release are the fire panel's own hard-wired outputs; the BMS has no
interface to the lifts or access control and marks those steps "skipped" (the demo plays them as sent). A standby
gateway runs no automation. Without the demo plant the gateway also checks alarm on-delays and shelving times itself,
every second.

## 6. Alarms

Alarm definitions live with the point templates (`cond` HI/HIHI/LO/LOLO/EQ/NEQ/TRUE/FALSE, `limit`, `deadband`,
`onDelay` and `offDelay` in seconds, `priority`, `message`, `code`). An on-delay keeps a condition from alarming until
it has held that long; an off-delay keeps an active alarm from returning to normal until the condition has stayed clear
that long, which stops chattering at a threshold. The on-delay applies to every move into alarm, including an
unacknowledged alarm that has returned to normal and comes back: a door opening must not re-raise it. The engine
implements the ISA-18.2 states and shelving (with unshelve for supervisors); acknowledgements and shelving are journaled
with the user.

**Clinical room conditions (F10).** Each patient, isolation and imaging room has a room-conditions sensor (`env`:
`temp`, `rh`) and each airborne-isolation room a pressure monitor (`dp`: `pa` against the corridor, `door`, exhaust
`fan`), both on the BMS Modbus network. Their bands are in `CLINICAL_BANDS` and `CLINICAL_ROOMS`
(`packages/shared/src/criticality.ts`): patient areas 20–25 °C and 30–60 % RH, imaging rooms 18–24 °C and 30–70 % RH,
isolation rooms −2.5 Pa or lower. Alarms: HV-131 too warm (P2) and HV-132 too cold (P3), 5-minute on-delay; HV-133 and
HV-134 humidity high and low (P3), 10 minutes; HV-121 lost negative pressure (P2) after 30 s, so a door opening never
alarms; HV-122 isolation exhaust fan (EF-07) fault (P2). A room with its own sensor is not alarmed on its split AC's
return air (HV-201). Confirm the bands with SIUT's infection-control and biomedical teams before go-live.

**Priority by consequence.** `packages/shared/src/criticality.ts` classes rooms as patient-critical (resuscitation,
emergency, dialysis, isolation, procedures, the RO plant) or equipment-critical (imaging, IT and comms, UPS and
electrical, BMS and command rooms, laboratory, pharmacy). Templates use `raiseFor()` to give an alarm instance in such a
room one higher priority and record `base` (the priority before) and `why` on the definition; the HMI shows the reason
with the alarm's response. Review these lists and raises with SIUT during alarm rationalisation.

**Computed points and forecasts.** A point whose `src.driver` is `"calc"` is written by the gateway's calc engine
(`apps/gateway/src/core/calc.ts`), whatever drives the field, so its value is historised and alarmed like any other:
tank `eta` (minutes to low-low) and meter `eta` (minutes to full load) from a least-squares line over the last 15 and
10 minutes, published only when the fit is good (r² above 0.5 and 0.6) and the slope clears a threshold, and restarted
from any step bigger than 5 (tank) or 15 (load) points; genset `fuelL` and `autonomy` from the fuel level and
`GENSET_FUEL` (day-tank size and burn rate, `packages/shared/src/catalog.ts`); the main incomer's `demandUse`, its
15-minute demand as a share of `MDI_TARGET_KW`. Their alarms (WT-501, EN-501, EN-361, EN-321) are P3 advisories with
response guidance. With real field data, confirm the thresholds, the fuel model and the MDI target with SIUT.

**Categories.** An alarm definition with `category: "maintenance"` (lamp failure, filter, service interval, speaker
line) or `"disablement"` (detector disabled) is an ISA-18.2 *alert*, not an operator alarm: it never sounds, counts,
blinks or opens an incident, is excluded from the sign-in summary, and clears by itself when its condition does (no
acknowledgement latch). The HMI keeps alerts in their own store; maintenance items get work orders
(`POST /api/alarms/:id/work-order` → `WO-0001`, logged, the item marked seen), disablements appear in the overrides
register beside manual modes, shelved alarms and disabled schedules.

**Designed suppression** (`AlarmEngine.suppress`, configured in `apps/gateway/src/sim/index.ts`) keeps predictable
consequential alarms from flooding the operator: split AC communication loss while their feeder or the busbar is dead
(and 60 s after it returns), low busbar voltage during a transfer, genset battery dip while cranking, and the AHU fire
stops (HV-311) while a fire cause and effect run is active. An alarm definition's `holdOn` lists values that say
nothing about the condition (a split AC gone `offline`): the alarm keeps its state instead of returning to normal
and being raised again when power comes back. The
root cause (e.g. *WAPDA 11 kV supply failure*) is still alarmed. Keep this list in step with the real plant's
cause-and-effect when commissioning. A real fire panel's own alarm list can be mirrored by mapping detector states
to the `state` points (normal / prealarm / alarm / fault / disabled).

## 7. Historian

`History` (`apps/gateway/src/core/history.ts`) samples every point with `history: true` every 30 s into a 12-hour
ring buffer in memory and writes it through to the **durable store** (S9): SQLite built into Node, in
`data/history.db` (`core/store.ts`, no database server to run), or the site's PostgreSQL + TimescaleDB (below). Both keep
- `raw`: each point's value when it moves by more than its display resolution (states on any change), and at least
  every 15 minutes: 31 days;
- `h1`: hourly average, minimum and maximum of every point, from the complete 30-second samples: 5 years.

Trends read the live buffer for the last 12 hours and the store before that (time-weighted bucket averages up to 7
days, hourly figures beyond); energy per hour, day or month comes from the meters' stored energy counters. After a
restart nothing is lost. The demo makes up a past only for times before the store has data; with `BMS_DEMO=false`
there is no made-up history, and a gap shows as a gap. When the demo's clock jumps back, rows "after" it are withdrawn.
`BMS_HISTORY=memory` keeps only the live buffer.

**PostgreSQL + TimescaleDB** (`core/store-pg.ts`). Set `BMS_PG_URL=postgres://bms:…@host:5432/bms` and history goes
there instead of `data/history.db` (`BMS_HISTORY=postgres` is implied; `BMS_HISTORY=sqlite` overrides it). The gateway
uses a schema of its own, `bms`, with the same tables plus `pts` (stable numbers for point ids), and creates them on
first connection. When the server has TimescaleDB, `raw` and `h1` become hypertables, raw values are compressed after 7
days, and retention policies keep raw values 31 days and hourly figures 5 years; on plain PostgreSQL the gateway deletes
old rows itself. If the gateway's database user may not create extensions or policies, a DBA runs
`apps/gateway/sql/timescale.sql` once and the gateway starts with `BMS_PG_MANAGE=false`.
The database being unreachable never stops the gateway: rows wait in memory (up to 500,000, several hours; past that the
oldest are dropped and counted) and are written when it answers. A database that comes back without the tables (a
rebuilt server) gets them again, and after any outage the next sample writes every point's value, so the database has
the whole picture again. The historian's state is the "BMS gateway" device's `historian` point (`buffering` for 5 minutes
raises SY-301); Settings → System → History shows where history goes, its size, and any rows waiting. Logs name the
server without the password. Tested against a real PostgreSQL engine (PostgreSQL 19 in PGlite, `test/pg.test.ts`); the
TimescaleDB steps run only on a TimescaleDB server, so on SIUT's the start-up log should read
`historian: connected to … (TimescaleDB)`.

**Time and sequence of events (S11).** Run NTP on every server (the operating system's time service). The gateway checks
its clock against `BMS_NTP_SERVER` every 10 minutes (SNTP, `core/ntp.ts`): the offset is the "BMS gateway" device's
`clockSkew` point, alarmed above 1 s (SY-101), and a silent server raises SY-102. A driver that has the device's own
time of a change (a PLC's sequence-of-events buffer, a BACnet notification) passes it with the value
(`tagdb.set(id, value, quality, deviceTs)`): the alarm and its event carry that time, not the time it reached the
gateway. In the demo, times follow the simulator's clock, which Settings can speed up or jump.

**Audit journal and restart state** (`apps/gateway/src/core/journal.ts`). Every event, closed alarm and closed incident
is appended to `<data>/journal/YYYY-MM-DD.jsonl` (one file per site-local day) as it happens, written synchronously.
Each line is a record `{n, at, t, type, data, prev, h}` where `h` is an HMAC-SHA256 (key `BMS_JOURNAL_KEY`, or
`<data>/journal.key`) over the record's JSON with `prev`, the previous record's `h`: an edited, deleted, inserted or
reordered line breaks the chain at that point. The gateway checks the whole chain at start (and on
`POST /api/audit/verify`), logs the result as an event, and continues the chain; a line cut short by a crash is
reported once and skipped. Back up the key with the journal: without it the chain cannot be verified.
`<data>/state.json` (written atomically a second after changes and on SIGINT/SIGTERM) keeps what must survive a
restart: active alarms with their acknowledgement and shelving, open incidents, schedule switches, work-order
numbering, sessions and the idle policy. WAPDA outages (`apps/gateway/src/core/outages.ts`) are journalled as type
`outage` when they end: start, transfer time (supply lost to bus live on generator), grid back, retransfer, diesel
used and the gensets that carried the load, timed from the point changes themselves. On start the gateway restores them before the driver runs, then re-reads the
field: a restored alarm whose condition has cleared returns to normal (or waits for acknowledgement) through the usual
path. The journal stays in these files when history is on PostgreSQL: the chain can be verified without a database,
and the files are backed up with the key.

**Incidents** (`apps/gateway/src/core/incidents.ts`) group alarms by cause, place and time: fire codes into one fire
incident, a supply failure with its expected effects (UPS on battery, unit comms loss, bus voltage), alarms of one
feeder, the water system, one room's HVAC; any other P1/P2 alarm opens its own and P3/P4 alarms only join. Each keeps a
timeline from alarm changes and the event log (automation, commands, shelving) plus operator notes, and closes a
minute after it has cleared and been acknowledged. Response guidance per alarm code lives in
`packages/shared/src/guidance.ts` (cause, consequence, time to respond, steps): review it with SIUT during alarm
rationalization.

## 8. Adding or changing devices

1. Edit placement rules in `tools/gen-devices.ts` (or add entries to `devices.json` directly).
2. `npm run gen:devices`, then restart the gateway. Connected HMIs reload the registry automatically (hash change).
3. A new device *kind* needs a template in `packages/shared/src/templates.ts` and a faceplate branch in its system
   module (`apps/hmi/src/systems/<system>.tsx`, the `…Device` component); devices of other systems fall back to a
   generic point list.
4. In the 3D floor view, fire, HVAC, lighting and PA devices are drawn as models: a new kind there needs a model in
   `apps/hmi/src/scene/models/library.ts` (built from simple shapes, face up for ceiling devices, facing +z for wall
   devices), its state colours in `scene/models/states.ts` and a line in `modelOf` (`scene/Pins.tsx`). Wall devices
   get their place on the wall and the way they face (`meta.face`) from `wallMount` in the generator; luminaires and
   speakers carry `meta.type`.

## 9. Interfaces

**REST.** Everything except `/api/health`, `/api/public/summary`, `/api/auth/login`, `/api/auth/demo` and
`/api/auth/logout` needs a session: the `bms_session` cookie (browsers) or `Authorization: Bearer <token>` (integrations;
ask for the token with `"want": "token"` in the sign-in body). Every request that changes something must carry the
header `x-bms-csrf: 1` unless it uses a Bearer token. Endpoints: `/api/auth/login|demo|logout|me|reauth`,
`/api/auth/sessions` (GET, DELETE `/:sid`, administrators), `/api/auth/policy` (GET, POST `{idleMin}`, administrators),
`/api/public/summary` (sign-in screen vitals, aggregates only), `/api/registry`, `/api/history?points&from&to&step`,
`/api/energy/consumption?meters&from&to&bucket`, `/api/alarms/history`, `/api/alarms/:id/work-order` (POST, any active
alarm or maintenance item), `/api/workorders` (GET open and recent closed; `?format=csv` for a CMMS import; POST a request
or an insight `{title, priority, device?, room?, team?, source?, ref?, note?}`), `/api/workorders/:id` (POST
`{status?, assignee?, note?}`), `/api/shifts` (current and previous shift, their logs, the pending and recent handovers),
`/api/shifts/report?shift=current|previous`, `/api/shifts/log` (POST `{text, tag}`), `/api/shifts/handover` (POST
`{note, shift}`), `/api/shifts/accept` (POST `{note}`), `/api/oncall` (roster, policy, delivery, outbox),
`/api/oncall/outbox/:id/responded` (POST), `/api/bench` (GET the 3D benchmark results of every console, POST this console's),
`/api/system` (role, field drivers and connections, event-loop delay, uptime, clock check, history store size),
`/api/replica/state` (replication key, for the standby), `/api/replica/promote` (POST, administrators, on the standby),
`/api/events`, `/api/audit` (journal status), `/api/audit/verify` (POST, supervisors), `/api/hvac/ida`,
`/api/lighting/switching`, `/api/pa/log`, `/api/schedules` (GET, POST `/:id`), `/api/catalog`, `/api/incidents` (open and
recently closed), `/api/energy/outages` (current and recent outages, the transfer target), `/api/kpi/alarms?range=24h|7d|30d`
(alarm-system KPIs, operator alarms only), `/api/scenarios/:id` (POST, demo), `/api/sim` (POST speed, demo).

**WebSocket** `/ws`: a browser is authenticated by its session cookie at the upgrade; any other client sends
`{"t":"auth","token":"…"}` as its first message within 5 s (a token is never accepted in the URL). Server → `hello`,
`snap` (all points, alarms, recent events, C&E runs), `d` (deltas every 250 ms as `[idx, value, quality, time]`),
`alarm`, `alarmDel`, `evt`, `ce`, `inc`, `incDel`, `cmd`, `error` (the snapshot also carries open incidents; `error`
and a `cmd` result carry `reauth: true` when an idle console must confirm its user); client → `cmd` (`write` /
`action` / `select`), `ack`, `shelve`, `unshelve`, `incNote`, `active` (user input at the console, at most once a
minute), `ping`. A socket closes with code 4401 when its session ends. Every client message is validated (`apps/gateway/src/core/validate.ts`):
a malformed one is ignored with an `error` reply and never reaches a handler. Browser origins are checked on both REST
(CORS) and the WebSocket upgrade: the gateway's own host on any port, plus `BMS_ALLOWED_ORIGINS`. The `d` message goes
out at least once a second even when nothing changed, so clients treat 4 s of silence as a lost link; they reconnect with
a backoff capped at 5 s, and the top bar offers "Reconnect now".

## 10. Security, sessions and TLS

- **Sessions (S4).** Signing in creates a server-side session; the access token (12 h) names it, and is only good while
  the session exists. The browser holds it as an HttpOnly, SameSite=Strict cookie, so page scripts never see it.
  Signing out, or an administrator ending a session (Settings → Session → Signed-in consoles), takes effect at once:
  REST answers 401 and the session's sockets close with 4401. Sessions survive a gateway restart.
- **Idle consoles.** A console with no keyboard or pointer input for `BMS_IDLE_REAUTH_MIN` minutes (30; 0 turns it
  off; administrators can change it at run time) keeps its live view and can acknowledge alarms and add notes, but its
  next control command (writes, actions, shelving, schedules, scenarios) is refused with `reauth`. The HMI asks the
  user to confirm (password; one click for a demo role in demo mode) and repeats the command. Input that ends an idle
  stretch locks control rather than reopening it, because the click that sends a command always arrives first.
- **CSRF.** The SameSite cookie keeps other sites from using a session; the `x-bms-csrf` header requirement also
  stops other origins on the same site, since they cannot add it without a CORS preflight the gateway refuses.
- **TLS (S5).** In production, end TLS at a reverse proxy that serves the HMI and the gateway from one origin, and set
  `BMS_TRUST_PROXY=true` on the gateway and `NEXT_PUBLIC_GATEWAY_URL` on the HMI build. Example (Caddy):

  ```
  bms.siut.local {
    tls /etc/bms/bms.crt /etc/bms/bms.key
    header Strict-Transport-Security "max-age=31536000; includeSubDomains"
    @gateway path /api/* /ws
    reverse_proxy @gateway 127.0.0.1:4100
    reverse_proxy 127.0.0.1:3000
  }
  ```

  Build the HMI with `NEXT_PUBLIC_GATEWAY_URL=https://bms.siut.local`; its socket then uses `wss://`. The gateway marks
  the cookie `Secure` and sends HSTS whenever the request arrived over HTTPS. Without a proxy, `BMS_TLS_CERT` and
  `BMS_TLS_KEY` make the gateway serve HTTPS and WSS itself.

## 11. Work orders, shift handover and escalation

- **Work orders (F7).** The register (`apps/gateway/src/core/workorders.ts`) numbers orders `WO-0001…`, gives each a
  team (`woTeamFor`: fire → Fire & life safety, lighting and energy → Electrical, water → Plumbing, PA → ELV & comms,
  the RO plant → Biomedical) and a due time by priority (P1 4 h, P2 a day, P3 three days, P4 a week). Open orders live in
  the restart state; closed ones go to the journal (type `workorder`). Anyone who can acknowledge alarms may raise, start,
  hold, finish, assign and annotate an order; cancelling and reopening need a supervisor. When the alarm behind an order
  clears, the order records that the BMS saw the fault clear. **CMMS:** set `BMS_CMMS_WEBHOOK` (and optionally
  `BMS_CMMS_TOKEN`) and every change is POSTed as `{event, site, workOrder}`; an answer with `id` or `ref` is kept as the
  CMMS reference, a failure is shown on the order. Nothing is sent without the variable; the CSV export covers the rest.
- **Shift handover (F6).** Shifts run 00–08, 08–16 and 16–24 Pakistan time (`SHIFTS` in the catalog). The handover
  report (`buildHandover` in `core/shifts.ts`) is computed from the shared records: open incidents, active and
  unacknowledged alarms by priority, standing alarms, overrides (manual modes, shelved alarms, disabled devices and
  schedules), clinical rooms out of band, supply source, tank levels with forecasts, maintenance queue and work orders,
  and for the shift itself the alarm KPIs, incidents opened and closed, outages, work orders raised and closed, operator
  actions and the shift log. Handing over freezes the report with a note; the incoming operator accepts it (not the same
  user, except in demo mode). Log entries and accepted handovers are journalled (type `shift`); a pending handover
  survives a restart.
- **Escalation (F5).** `core/escalation.ts` calls on-call staff for an incident that is still active and not
  acknowledged: P1 after 2, 5 and 10 minutes (the shift's duty engineer, the lead of the team that fixes it, the
  facilities manager), P2 after 10 and 30 minutes (`ESCALATION_MIN`). P1 goes by every channel the person has, P2 by
  their first. When the incident is acknowledged or closes, everyone called gets a short update; a recorded response
  ("called back") goes on the incident's timeline. The roster is `data/oncall.json` (same shape as `EXAMPLE_ROSTER`:
  people with channels and numbers, `duty` per shift, `leads` per team, `manager`); without it the example roster is
  used. **Delivery:** every message is written to the outbox (journal type `escalation`). It is sent only when
  `BMS_NOTIFY_WEBHOOK` points at the site's SMS/WhatsApp/e-mail gateway **and** `BMS_NOTIFY_LIVE=true`; the gateway gets
  one JSON POST per message `{id, to, channel, address, text, incident}` (with `BMS_NOTIFY_TOKEN` as a bearer token).
  Until both are set, messages stay `held`, so commissioning tests and demos never reach a phone.

## 12. Deployment notes

**Watchdogs (S7).** `npm start` runs the gateway and the HMI supervised: a process that exits is started again after 1,
2, 5, 10, then 30 s, and a gateway that stops answering `/api/health` for 20 s is killed and restarted. Run `npm start`
itself as a service so the operating system restarts it (systemd: `Restart=always`; Windows: a service wrapper such as
NSSM). Inside the gateway, the field drivers run in their own process: one that exits or misses its heartbeat for 5 s is
restarted the same way; meanwhile its points read "bad", the "BMS gateway" device's `field` point says why, and after
repeated failures SY-201 alarms that plant values are not updating. The same device trends the gateway's event-loop
delay (`lag`, alarmed above 1 s as SY-103) and uptime.

**Hot standby (S7).** Two gateways on two servers: set on both `BMS_PEER_URL` (the other one), the same
`BMS_REPLICA_KEY`, the same `BMS_JWT_SECRET` and the same `devices.json`; set `BMS_ROLE=standby` on the second. The
standby pulls the restart state, point values and recent records of the one in control every 2 s, serves consoles a
read-only view (commands are refused with "control is on …"), and when the one in control has not answered for 10 s
(and its health check fails too) it takes over: it keeps the last state it pulled and restarts itself in control
(alarms with their acknowledgements, incidents, work orders, shifts, sessions and the recent journal records all
carry over). Each take-over raises an epoch; a gateway that comes back and finds its peer in control with a newer epoch
steps down to standby, so the two never both control the plant. An administrator can switch on purpose with
`POST /api/replica/promote` on the standby. Put a reverse proxy in front of the pair and have it health-check
`/api/health?active=1`, which answers 503 on the standby: consoles then always reach the one in control, and their
sessions stay valid after a take-over. In the demo, the simulated plant starts afresh on the instance that takes
over; with field drivers, it simply starts polling.

**Transfer timers (S10).** The automatic transfer sequence (CE-02) uses the ATS controller's timers: supply-loss
delay, genset start window, incomer close delay, retransfer delay, neutral time and genset cool-down. They are points of
the `ATS-01` device, read from the controller once it is mapped in `field.json`; until then they are seeded from
`ATS_TIMERS` (`packages/shared/src/catalog.ts`): the demo keeps retransfer at 15 s and cool-down at 45 s so a scenario
ends quickly, a site (`BMS_DEMO=false`) uses 5 minutes each. Override any of them with `BMS_ATS_DETECT_S`,
`BMS_ATS_START_S`, `BMS_ATS_CLOSE_S`, `BMS_ATS_RETRANSFER_S`, `BMS_ATS_NEUTRAL_S`, `BMS_ATS_COOLDOWN_S`.


Run gateway and HMI on the on-premises server (`npm start`), put both behind a TLS reverse proxy (section 10), set
`BMS_DEMO=false` (no role buttons, no Scenario Director, no synthetic history in the audit trail) and strong
`BMS_JWT_SECRET` and `BMS_JOURNAL_KEY` values, keep `BMS_DATA_DIR` on local storage with a backup, and replace the
seeded demo users with real accounts. Before handover, run Settings → 3D benchmark on each control-room PC and tablet at
the preset it will use ("Control room PC" for the 24/7 consoles); the results list shows which machines run it smoothly. Password sign-in locks a username for 5 minutes after 5 failures,
and an address after 20 (a shared console). With demo mode off, the sign-in screen shows no building
vitals unless `BMS_LOGIN_SUMMARY=true` (totals only: demand, solar, units running, tank level, alarm counts by priority).
