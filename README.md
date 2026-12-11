# SIUT Trust Hospital, Gujjar Khan — 3D HMI / SCADA BMS (live demo)

A control-room HMI for the hospital's building services, built around a 3D model of the actual building
(digitised from the architectural and electrical drawings). One screen supervises **Fire Alarm, HVAC,
Lighting, Energy (WAPDA, transformer, gensets, solar), Public Address and Water**, with alarms, trends,
schedules and reports. A gateway with a physics simulator stands in for the PLCs and vendor systems, so the
demo is fully interactive today and the same HMI connects to real field devices later.

## Quick start

Requirements: Node.js 22 or newer and npm 10 or newer. Everything runs offline (fonts and libraries are bundled).

```bash
npm install
npm run dev
```

Open <http://localhost:3000> and use one of the **demo role** buttons on the sign-in page
(password logins for the same roles are listed in `apps/gateway/seed/DEMO_CREDENTIALS.md`).
The gateway listens on port 4100. Tablets and other PCs on the LAN can open `http://<this-pc>:3000`.
While `npm run dev` runs, <http://localhost:3000/ui> shows the component gallery: every design-system component in
both themes and densities (see `docs/HMI-STYLE.md` §6). Every screen is built from these components; the rules for
writing a new one are in `docs/HMI-STYLE.md` §9.

| Command | What it does |
| --- | --- |
| `npm run dev` | Gateway (watch mode) + HMI (hot reload), prefixed output, Ctrl+C stops both |
| `npm run dev:gateway` / `npm run dev:hmi` | Start one side only |
| `npm start` | Production: builds the HMI once, then serves both |
| `npm test` | Gateway test suite (alarm state machine, cause & effect, RBAC + select-before-operate, ATS, thermal model, audit journal, restart restore, maintenance items, sessions, forecasts, outage log, alarm KPIs, history on SQLite and PostgreSQL, the BACnet bridge with a simulated panel) |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm run lint:type` | Fails on any one-off font size in the HMI (the type scale's tokens only) |
| `npm run gen:devices` | Regenerate `packages/shared/src/config/devices.json` from the placement rules |
| `npm run gen:tokens` | Regenerate `apps/hmi/src/styles/tokens.css` from the design tokens in `tokens.json` (`-- --check` fails when it is out of date) |
| `npm run bridge:setup` | Python environment for the BACnet bridge (`apps/bacnet-bridge`, bacpypes3); `npm start` then runs the bridge when `data/field.json` names a BACnet device |
| `npm run bridge` / `npm run bridge:panel` | The BACnet bridge alone / a simulated BACnet fire panel to test it against |

Gateway environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `BMS_PORT` / `BMS_HOST` | 4100 / 0.0.0.0 | Where the gateway listens |
| `BMS_DEMO` | `true` | Role buttons on the sign-in page, the Scenario Director and 30 days of synthetic history |
| `BMS_DATA_DIR` | `apps/gateway/data` | Secrets, the audit journal, the restart state and history (unless on PostgreSQL). Back it up; keep it off shared drives |
| `BMS_PG_URL` | – | PostgreSQL / TimescaleDB for history (`postgres://user:password@host:5432/db`); without it history is kept in `data/history.db` |
| `BMS_HISTORY` | `sqlite` (`postgres` with `BMS_PG_URL`) | Where history is kept: `sqlite`, `postgres`, or `memory` (the live 12 hours only) |
| `BMS_PG_MANAGE` | `true` | `false` when a DBA set the database up with `apps/gateway/sql/timescale.sql` and the gateway's user may not create extensions or policies |
| `BMS_JWT_SECRET` / `BMS_JOURNAL_KEY` | generated, kept in the data folder | Token signing key / audit-chain signing key. Without the journal key the chain cannot be verified |
| `BMS_IDLE_REAUTH_MIN` | 30 | Minutes without input before a console must confirm the user for control (0 = never; administrators can change it in Settings) |
| `BMS_TLS_CERT` / `BMS_TLS_KEY` | – | PEM files: the gateway serves HTTPS and WSS itself, with HSTS and Secure cookies |
| `BMS_TRUST_PROXY` | `false` | Behind a TLS reverse proxy: trust its X-Forwarded-* headers (client address, https) |
| `BMS_ALLOWED_ORIGINS` | – | Extra browser origins besides the gateway's own host (comma-separated) |
| `BMS_LOGIN_SUMMARY` | on in demo mode | Building vitals (aggregates only) on the sign-in screen |
| `BMS_SIM_SPEED` | 1 | Simulation clock speed |
| `BMS_BRIDGE_KEY` | – | Shared secret between the gateway and the BACnet bridge (set the same for both); the bridge's network settings are in [docs/INTEGRATION.md](docs/INTEGRATION.md#4b-bacnet-bridge-appsbacnet-bridge) |

HMI: `NEXT_PUBLIC_GATEWAY_URL` when the gateway is not on the same host at port 4100, for example the origin of a TLS
reverse proxy that serves both (see [docs/INTEGRATION.md](docs/INTEGRATION.md#10-security-sessions-and-tls)). Serve the HMI
and the gateway from the same site: the session cookie is SameSite=Strict.

## Hosted demo (Vercel + Render)

The HMI runs on Vercel and the gateway on Render. The BACnet bridge stays on site: it needs the building network.

1. **Gateway on Render.** New → Blueprint → this repository (`render.yaml`). When asked for `BMS_ALLOWED_ORIGINS`,
   give the HMI's Vercel address, e.g. `https://siut-grk-bms.vercel.app`. Note the service's address, e.g.
   `https://siut-grk-bms-gateway.onrender.com`; `/api/health` there answers `{"ok":true,…}`.
2. **HMI on Vercel.** Settings → Build and Deployment → Root Directory `apps/hmi` (`apps/hmi/vercel.json` installs
   from the repository root). Settings → Environment Variables → `BMS_GATEWAY_ORIGIN` = the Render address, then
   redeploy (it is read at build time).

How they talk: Vercel forwards `/api/*` to the gateway, so the session cookie belongs to the Vercel domain and no browser
blocks it as a cross-site cookie. Vercel cannot forward WebSockets, so the live socket goes straight to Render and signs
in with a one-minute ticket from `POST /api/auth/ws-ticket`; Render checks the page's origin against
`BMS_ALLOWED_ORIGINS`.

The free Render plan sleeps after 15 idle minutes (the first visit then waits about a minute) and keeps nothing on disk,
so the plant, alarms and history start afresh after a sleep or a deploy. With `BMS_DEMO=true` anyone with the address
can sign in with a demo role and run scenarios: share the address only with the people the demo is for.

## What is in the demo

**Sign-in:** the live 3D model on a guided tour (campus, main entrance, roof plant, dialysis wing, emergency) with site time, weather and headline vitals from the gateway; one-click demo roles (keys 1–5) or account sign-in, gateway link status and an audit notice.

**Shell (same skeleton on every screen, nothing scrolls):** top bar with P1–P4 alarm counters, horn silence,
link status and weather · alarm banner (newest highest-priority unacknowledged alarm, Ack / Locate) · left
context panel (what is selected) · 3D viewport · right system cards · bottom dock. On narrower screens the side
panels become drawers; lists and tables page instead of scrolling.

**Keyboard (control room):** A acknowledge what the banner shows · L locate it · I incidents · M mute the horn on this console ·
S alarm summary · G shift log and handover · X x-ray (rooms in alarm seen through the building) · H home (whole building) ·
1–6 Fire, HVAC, Lighting, Energy, PA, Water · T / R trends, reports ·
Esc back · ? shortcut sheet. Shortcuts are off while typing or while a dialog is open.

| System | Cards / context | Workspaces |
| --- | --- | --- |
| Fire alarm | FACP faceplate (Ack, Silence/Resound, Reset with select-before-operate), zones, alarms, C&E status; detector faceplates with analog value vs pre-alarm/alarm thresholds, walk test, disable/enable | Panel & zones · Devices · Cause & effect matrix with step log |
| HVAC | The plant on the tender drawings: five DX air handling units (supply and return air, fan, filters, coil and condensing units, fire stop) with a live **AHU 3D** view, split ACs in the technical rooms, exhaust fans (start / stop all), the isolation rooms' CAV boxes; **clinical areas** (temperature and humidity of the patient, isolation and imaging rooms against their bands; isolation-room pressure, door and exhaust fan), IDA insights (each can raise a work order) | AHU 3D · Equipment (tiles, group control) · Clinical areas · Insights · Energy & hours · Schedule |
| Lighting | Lit groups, scenes per building/floor, exterior astronomical circuits, floors; group faceplate with luminaires | Groups (tiles, group control) · Switching record · Schedule |
| Energy | Supply source and demand vs contract, sources (WAPDA, TX, gensets, PV, UPS), feeders | Live single-line diagram (breakers operable, interlocks) · Consumption (day / 30 days / 12 months, by feeder, PKR) · Standby generation & solar (ATS sequence) |
| Public address | System on-air, zones, quick codes | Console: zones, message library, repeats, live page with microphone VU · Schedule |
| Water | Tanks, duty/standby pumps, consumption, RO dialysis water | P&ID schematic with live levels, pumps, valves and flows |

**Tools:** Alarms (incidents with timeline and response; active alarms with Ack/shelve; 30-day history; events and
the audit trail with a journal check; the **maintenance queue** and the **work-order register** (open → in progress ⇄ on
hold → done, teams, due times by priority, notes, CSV export, optional CMMS webhook); the **overrides register**; alarm
**KPIs**: rate per 10 minutes, floods, standing and chattering alarms, the top 10, time to acknowledge and to clear) ·
**Shift** (the handover report built from the shared records: open incidents, alarms, overrides, clinical rooms, supply and
water, work orders, and what happened during the shift; the shift log; hand over and accept, both journalled; PDF;
**on-call**: the roster, the escalation policy and the outbox of every call the BMS has prepared) · Trends
(8 pens, 1 h–30 days, previous-period comparison, CSV) · Reports (PDF and Excel: alarm record, audit log, HVAC hours,
energy & MDI, feeder breakdown, lighting switching, water levels, fire device status) · Settings (theme, 3D quality,
audible alarms, simulation speed, Scenario Director, session, signed-in consoles for administrators, system info).

**From outside the building**, each open incident stands as a beacon over the room or plant where it started (its
priority's shape and colour, pulsing while unacknowledged); click it to fly there. **X-ray** (key X, or the view tools)
turns the shell into a ghost and shows every room in alarm through it: P1 and P2 rooms as volumes in their priority
colour, P3 and P4 as tiles on the slab, pulsing while unacknowledged; click one to go into the room.

**3D presets and benchmark:** Settings → 3D quality offers Low (tablets), Medium (laptops), High, and **Control room PC**
(full detail at one fixed resolution, never stepped down under the operator, pixel density capped for big screens that
run all day). Settings → 3D benchmark flies the model along a fixed route for about 25 s and times every frame; each
console's result is kept by the gateway, so the control-room PCs and tablets can be compared in one list.

### Demo scenarios (Settings → Scenario director)

| Scenario | What to watch |
| --- | --- |
| Fire in Emergency (GF) | Smoke rises, second detector confirms, call point pressed → FACP FIRE, sounders, CE-01 runs: every AHU and exhaust fan stops (fire interlock), the zone's split ACs off, Code Red to the zone, standby to neighbours, escape lighting, lift recall, door release. Ack → Silence → Reset (refused while a detector still senses) |
| WAPDA outage | ACB-I1 opens, gensets crank, synchronise and close, ACB-I2 closes (interlocked), building on generator; WAPDA returns after ~2 min and load retransfers |
| Imaging overload | CT + X-ray + lithotripter together push SMDB-GF-RS past its rating — near-overload then overload alarms, possible trip |
| AHU-04 condensing unit trips | CU-04 fault (P2), then AHU-04 not cooling (P3): its supply air warms and dialysis bays 1–2 drift up; CU-04 restarts after 7 minutes |
| Isolation rooms lose pressure | Exhaust fan EF-07 trips: fan fault (P2) at once, both isolation rooms lose negative pressure (P2) after 30 s as they drift positive; the fan restarts after 4 minutes |
| Overhead tank low | Duty pump trips, OHWT drains towards low-low |
| Code Blue page | Emergency broadcast in the Emergency zone |
| Jump to night / morning | Exterior lights, night scenes, occupancy and solar follow the simulated clock |

## Architecture

```
 Browser (HMI, Next.js + three.js)                     Gateway (Node, Fastify + ws)
 ┌──────────────────────────────┐   REST /api/*     ┌───────────────────────────────────────────┐
 │ 3D model · cards · workspaces│ ◄──────────────── │ registry (devices.json → 3,787 points)    │
 │ tag store (per-point subscr.)│   WebSocket /ws   │ TagDB (value · quality · time, deadband)  │
 │ commands (RBAC, SBO dialog)  │ ◄═══════════════► │ alarms (ISA-18.2) · events / audit        │
 └──────────────────────────────┘  snapshot + 4 Hz  │ commands (RBAC → select-before-operate)   │
                                     deltas         │ automation (cause & effect) · historian   │
                                                    │ Driver ── SimulatorDriver (today)         │
                                                    │        └─ Modbus / BACnet / HTTP (later)  │
                                                    └───────────────────────────────────────────┘
```

```
apps/hmi            Next.js App Router HMI (scene/, shell/, systems/, data/, ui/)
apps/gateway        Fastify + WebSocket gateway, simulator, drivers, tests
packages/shared     Types, building + device config, point templates, catalogues (SLD, PA, C&E, schedules)
tools/              gen-devices.ts, PDF digitising tools used to build the model
docs/               INTEGRATION.md (PLC / field integration), HMI-STYLE.md (display rules)
```

## Standards and safety in the HMI

- **ISA-101** display practice: grey for normal, colour only for abnormal states; priority shown by colour **and** shape and number (P1 ◆ red, P2 ▲ orange, P3 ■ yellow, P4 ● cyan); unacknowledged alarms blink.
- **ISA-18.2** alarm life cycle: unacknowledged/acknowledged, active/returned, shelving with expiry, deadbands, and
  designed suppression of consequential alarms (a generator transfer raises the root cause, not 150 comms-loss alarms).
- **Incidents:** the gateway groups alarms by cause, place and time into incidents (fire, supply failure, feeder
  overload, water supply, a critical room's HVAC; any other P1/P2 alarm opens its own). The banner shows the
  incident as one line with its progress; the Incidents view holds its timeline (alarms, cause-and-effect steps,
  commands, acknowledgements, operator notes), its member alarms and the response for its most severe active alarm:
  cause, risk, how fast to act, steps, and one-click recommended actions read from the live plant (for a pump trip:
  "Switch P-02 to AUTO" while P-02 is in manual). Designed consequences join as "Expected" and never take the banner.
- **Alarm handling:** active alarms sort by priority (an acknowledged P1 never sits below a P4), then unacknowledged
  first; returned-to-normal alarms follow and have their own filter. Alarm definitions can carry on- and off-delays
  (UPS on battery waits 20 s, so a normal 11 s generator transfer stays quiet; feeder overload waits 5 s and needs
  15 s clear, so it cannot chatter). Each Ack button names its scope (alarm, panel, page). A refused or unconfirmed
  command stays on the faceplate until dismissed, and the fire panel warns before a reset that would be refused.
- **Priority follows consequence** (alarm rationalisation): the same fault ranks higher where it reaches patients or
  critical equipment. Indoor-unit faults and lost communication rise one priority in patient-critical rooms
  (resuscitation, emergency, dialysis, isolation, procedures, the RO plant) and equipment-critical rooms (imaging, IT,
  electrical, control, laboratory, pharmacy); lamp failures rise in patient-critical rooms. The alarm's response
  shows why ("P2, raised from P3: patient-critical room") and the room's panel shows its class.
- **Maintenance and disablements are not alarms:** lamp failures, dirty filters, service intervals and speaker lines
  go to the maintenance queue (one work order each, WO-0001…); disabled detectors go to the overrides register. They
  never sound, count, blink or open incidents, and they clear by themselves when fixed.
- **Overrides register:** everything outside automatic control or alarm cover (manual modes, shelved alarms, disabled
  detectors, schedules switched off), who did it and since when, with the way back to automatic. A top-bar chip shows
  the count on every screen so nothing is forgotten at shift change.
- **Early warning (F11):** the gateway fits a straight line to each tank level and feeder load and publishes the time
  until the tank reaches low-low and until the feeder reaches full load, as ordinary points with advisory alarms (P3:
  tank within 1 h, feeder within 15 min). A step (a pump set, a scanner switched on) restarts the fit, and noise never
  becomes a forecast. Water shows its autonomy (hours of stored water at the present demand, and the overhead tank
  alone); the standby pump is flagged when it could not take over; the RO card trends dialysis-water conductivity.
- **Energy resilience (F8):** each genset shows its fuel in litres and how long it lasts, at its own load when running
  or at its share of the building if WAPDA failed now (P3 below 4 h). Every WAPDA outage is logged with its transfer
  time against the 10 s target, how long it lasted, the retransfer and the diesel used. Demand is tracked against the
  month's MDI target, with an alarm before it sets a new billed peak.
- **Data quality** is always visible: stale values dim, bad values show hatched `----`, a lost gateway link marks everything stale.
- **Roles** (enforced by the gateway): Administrator, Supervisor, Operator, Management, Viewer. Critical commands — fire panel reset, breaker open/close, genset start/stop, AHU start/stop, HVAC all-off — require **select-before-operate** (30 s selection, explicit confirm) and are confirmed by read-back or time out after 5 s.
- **Audit trail that survives:** every event (sign-in, command, acknowledgement, note, alarm, automation step), closed
  alarm and closed incident is appended to a daily journal in the data folder. Each record is signed with the record
  before it (HMAC-SHA256 chain), so an edited, deleted or reordered line shows up in the journal check (Alarms → Events &
  audit, and at every start). Active alarms with their acknowledgements and shelving, open incidents, schedules and
  sessions are restored after a restart; field values are read again.
- **Sessions:** the session is an HttpOnly, SameSite=Strict cookie (page scripts never see a token) backed by a
  server-side session: signing out, or an administrator ending a session, takes effect at once on every request and
  socket. The live socket authenticates from the cookie, never from its URL. A console left without input for 30 min
  keeps its live view and can still acknowledge, but asks who is there before its next control command.
- **Legibility:** one type scale with pixel floors (no text under 11 px, even on a 1366×768 laptop), text-safe colour
  tokens per priority (4.5:1) and border tokens (3:1) in both themes. The single-line diagram and the water schematic
  keep every label at 11 px or more too: on a laptop the context panel steps aside into its drawer so the diagram gets
  the width, on a tablet the diagram opens zoomed in, and the wheel or a pinch zooms, dragging pans, 0 fits it whole.
- **3D survives a GPU reset (G2):** if the graphics driver drops the WebGL context, the 3D view says so (live data,
  alarms and controls carry on) and rebuilds itself when the context returns, or on a fresh canvas after 4 s.
- **3D renders on demand:** full rate while you interact or the camera flies, 10–30 fps while something animates
  (unacknowledged alarms, PA broadcasts, smoke, running generators; 12 fps while fans turn in the floor view), 4 fps for
  a calm plant.
- **Devices drawn as what they are:** in the floor view, fire, HVAC, lighting and PA devices are simple models of the
  real devices at their drawn positions: split ACs on their walls, AHUs and condensing units to size, exhaust fans, CAV
  boxes, room sensors, detectors, call points, sounders, panels, panel lights, downlights, battens and speakers. Shape
  says what a device is; colour on a small part of it says its state: the AC modes (cooling blue, heating rose, fan
  only grey, dry teal), dark when off, the alarm colours for faults and alarms. Fans turn and split ACs show their air
  while running. Rooms take a low-key hue for the overview (HVAC: the mode running, deeper the further a room is from
  its set point), and a key in the corner names each shape. Energy and water equipment are still markers.

## Moving to real field devices

Real devices connect without code changes: list their points in `data/field.json` (Modbus TCP, a vendor's HTTP/JSON
API, or BACnet/IP through the BACnet bridge for the fire panel; see `apps/gateway/field.example.json`) and they come from
the field while everything else stays simulated, so a site is commissioned one device at a time. The field drivers run in their own process under a watchdog; commands are
confirmed by reading the value back from the device. History is durable (31 days of raw values, 5 years of hourly
figures) and survives restarts: in `data/history.db`, or on the site's PostgreSQL + TimescaleDB server with
`BMS_PG_URL`. Two gateways can run as a hot-standby pair that takes over in about 12 s. See
[docs/INTEGRATION.md](docs/INTEGRATION.md).

## Limitations of this demo

Field devices are simulated unless listed in `data/field.json`, and the simulated plant starts afresh when the gateway
restarts (a real plant keeps its state; the gateway restores its alarm and incident records either way). History is
recorded from the first start of this version; before that the demo shows a made-up past. The BACnet bridge is tested
against a simulated fire panel; the real panel needs its BACnet object list (EDE file) and network settings, and its own
event timestamps are not read yet (alarm times are when the bridge received them). Cause & effect commands the plant
through the field drivers; its PA and escape-lighting commands need those systems' field interfaces, and the lift recall
and door release are the fire panel's own outputs. History on PostgreSQL is tested against a real PostgreSQL engine; its
TimescaleDB steps (hypertables, compression, retention) are confirmed only once it runs on SIUT's TimescaleDB server.
On a portrait tablet the single-line diagram shows about half its width at a time (drag to see the rest). The Rahim Yar Khan floor plans were used
for the Gujjar Khan building (agreed); heights and equipment counts were estimated from the drawings. Lifts, CCTV,
access control, ANPR and parking are outside this phase (the fire sequence only issues lift-recall and door-release signals).
Escalation never texts anyone in the demo: every call is held in the outbox until the site connects a messaging gateway
and switches it to live, and the on-call roster is an example (fictional names, example.org addresses, numbers that
cannot be dialled). The clinical bands are typical design values for SIUT's infection-control and biomedical teams to confirm.
The HVAC plant follows the tender drawings and the mechanical schedule (H003); there are no ducting plans, so the rooms
each AHU serves follow the zone outlines and the duct routes are not drawn, and the AHU controllers' real point list
comes from the controls vendor. Open questions for SIUT: whether the isolation exhaust fan EF-07 should be exempt from
the fire interlock (stopping it makes the isolation rooms positive during a fire); where the six condensing units stand
(the roof ceiling plan and the solar layout disagree); EF-13's "MV room", which is not on the roof plan; and cooling for
the roof Command & Control room and biomedical workshop, which have none on the drawings.
