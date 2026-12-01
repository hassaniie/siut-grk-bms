# HMI style guide

Rules the screens follow so new work stays consistent. Visual direction: aircenter-style clay model and large light
typography; where that conflicts with ISA-101, ISA-101 wins.

## 1. Colour means something

- Normal operation is **neutral grey/ink**. Colour appears only for abnormal conditions or physical meaning
  (light output, water, energised power flow in diagrams).
- Alarm priority is always colour **plus shape plus number** — never colour alone (the number inside a `PriorityMark` is
  part of the icon and may be as small as 8 px; the mark's `aria-label` names the priority, so it is exempt from the
  11 px text floor):

| Priority | Colour token | Shape | Use |
| --- | --- | --- | --- |
| P1 Critical | `--p1` red | ◆ diamond | Fire, supply loss, breaker trip, feeder overload |
| P2 High | `--p2` orange | ▲ triangle | Pre-alarm, high temperature in critical rooms, UPS on battery, tank HH/LL |
| P3 Medium | `--p3` yellow | ■ square | Device faults, low level, valve faults |
| P4 Low | `--p4` cyan | ● circle | Communication lost, tank high level; maintenance items rank P4 in their queue |

- Unacknowledged active alarms **blink at 1 Hz**; acknowledged are steady; unacknowledged return-to-normal is hollow.
- **Text in a status colour uses its text token** (`--p1-text` … `--p4-text`, `--accent-text`, `--fault-text`, `--warm-text`,
  `--cool-text`, `--water-text`; Tailwind `text-p2-text`). For a colour held in a variable, `textClass(color)` from `@/ui`
  gives the class (`textTone()` in `systems/kit.tsx` gives the CSS value, for SVG and computed styles). Fills, shapes and
  LEDs keep the vivid `--p1` … tokens. Text tokens reach 4.5:1 on every surface in both themes; neutral text (`--ink`,
  `--ink-2`, muted `--ink-3`, `--accent-text`) also on every tint (`--*-soft` over a card, and the alarm banner's tint over
  the screen), and a status's text on its own tint. Fills, control borders and priority lines reach 3:1 on every surface.
  `npm run lint:contrast` checks all of it from `tokens.json` and fails on any pair under the minimum; run it after
  changing a colour. (`--light`, the lit-room wash, is exempt: the dimming level is always shown as a number.)
- Each priority has four tokens per theme (D2): `--pN` fill (shapes, LEDs, bars), `--pN-soft` tinted background,
  `--pN-text` for text and icons (4.5:1), `--pN-line` for borders and outlines (3:1). In the light theme the P2 and P3
  fills are the same dark orange and mustard as their lines, so a shape or LED reads at 3:1 on every surface. Never put `--pN` itself on text or on a border.
- Borders that identify a control (inputs, `.btn`) use `--ctl-border` (3:1 or better); `--line` and `--line-2` are
  for dividers only. Decided exception (the user, 2026-11-30): segmented controls and tab bars (`.seg`, `.tabs`) sit in a
  `--line` tray like a toolbar panel, with the options inset and the chosen one in the accent tint; each option carries
  its own label and the selection its tint, so the tray's edge identifies nothing.
- **Maintenance and disablement items are not alarms**: they never blink or take a priority colour outside their
  own registers. Beside alarms (a device's or room's list) they show as a quiet dashed row with a wrench or a
  no-entry icon and "Maintenance" / "Disabled" / the work-order number.
- State chips (`StateChip`): alarm/fire/tripped/outage → P1 colour; prealarm/alert/battery/fire-stop/cranking → P2;
  fault/supervisory → P3; offline/disconnected → `--fault` purple; disabled → hatched grey; live/message → accent.
  Everything else (run, standby, closed, normal, online) is neutral.

## 2. Data quality is visible

| Quality | Rendering |
| --- | --- |
| good | normal |
| stale (or gateway link lost) | dimmed to 55 %, tooltip "Quality: stale" |
| bad / no value | hatched background, `----` |

Never display a frozen value as if it were live.

## 3. Layout skeleton (no scrolling, anywhere)

```
┌ top bar 3.5rem ─────────────────────────────────────────────────────────────┐
├ alarm banner 2.25rem ───────────────────────────────────────────────────────┤
│ context 21rem │ 3D viewport  ─or─  workspace (tabs · main │ rail 17rem)  │ system cards 25rem │
├ dock 4.5rem ────────────────────────────────────────────────────────────────┤
```

- The root font scales `clamp(12px, min(0.8333vw, 1.4815vh), 22px)` (13.5 px minimum in the comfortable density, i.e.
  on touch); everything is in rem,
  so the same skeleton fits 1080p monitors, laptops and tablets.
- Below 98 rem the system cards become a right drawer, below 70 rem the context panel becomes a left drawer
  (Midea-style edge handles). Workspaces hide the system cards and bring an inspector rail whose top slot hosts the
  3D locator (toggle "3D"). Below 1100 px the rail narrows to 15 rem and the locator to 9.5 rem.
- Supported sizes: 1920×1080, 1440×900 and 1366×768 (compact density), 1180×820 and 820×1180 (tablets, comfortable
  density), each in both themes. Check a screen at all five, with its drawers open at the tablet sizes.
- Table rows are `row-h` tall everywhere (`dense` makes the text smaller, never the row); don't pass `rowRem`.
- Lists never scroll: use `usePaged` / `DataTable` (as many rows as fit, page dots) or
  `useGridPaged` (tile grids). `usePaged` measures the first rendered row, so rows that grow in the comfortable density
  still fit.
- Cards size their content to the card (`container-type: size`); a card that sizes to its content inside a grid `auto`
  row or a flex column takes `<Card fit>`. Share a column between cards with flex ratios (`grow-3 basis-0` beside
  `grow-2 basis-0`), never an inline `flex` style.
- A column of cards must hold at every supported size, so its lists page rather than clip:
  - a card that grows and pages its list takes `minRows` (two rows is usual): it never shrinks below that many rows
    plus its header and page dots;
  - a `fit` card that holds a list pages only when its column is short: render `usePaged`'s `reserve` (an empty block
    the height of the rows not shown) below the slice, so the card keeps asking for every row and stays whole where
    there is room (a tile grid pages by row: `rowsOf` in `systems/hvac.tsx`);
  - a card that grows but needs its content whole (stats, a schematic) takes `fit` with `flex-auto`, or `!min-h-min`.
- On a tablet in landscape the system cards drawer may not hold one column: then it opens two columns wide
  (`useWideDrawer` in `shell/`, `.shell-side.is-wide`). It decides from what the cards ask for (a `fit` card its whole
  content, a growing card its minimum), so a second column never opens empty; a card marked `drawer-last` (the fire
  alarms) moves to the end, so it gets the second column to itself.

## 4. Typography

- Geist Sans / Geist Mono, bundled locally. Tabular numerals (`.num`) for every value.
- **One type scale (D1).** UI text: `text-2xs` 11 · `text-xs` 12 · `text-sm` 13 · `text-base` 15 · `text-lg` 18 px at
  1080p; display numerals: `text-display-sm` 26 · `text-display` 32 · `text-display-lg` 40 · `text-display-xl` 48 px.
  The sizes are rem (they follow the fluid UI scale) and the UI steps carry a pixel floor (`--fs-2xs` … `--fs-lg`), so no
  text drops under 11 px even on a 1366×768 laptop (X1). In CSS or inline styles use `var(--fs-*)`. Never a one-off
  size: `npm run lint:type` fails on `text-[…rem]`, `fontSize: "…rem"` and small fixed sizes. Charts take pixels: 11 px
  for axes and legends, 12 px for body text.
- Columns that hold floored labels need a pixel minimum too (`w-[max(4.5rem,72px)]`, the one arbitrary width form
  allowed), or the label truncates on laptops where the rem shrinks but the text does not.
- The type scale (sizes with their pixel floors, and each step's line height) is generated from `tokens.json`'s type
  groups into `tokens.css` (`npm run gen:tokens`); nothing in `globals.css` redefines it.
- Line height and letter spacing are tokens too (`tokens.json` leading, tracking). Each `text-*` step carries its own
  line height; where text needs another, the `leading-*` utilities are `leading-none` (1), `leading-tight` (1.25, stacked
  two-line labels) and `leading-snug` (1.375, wrapped messages), and nothing else. Letter spacing: `tracking-tight`
  (−0.02 em, display numerals), `tracking-normal`, `tracking-wide` (0.025 em, headline status words), `tracking-wider`
  (0.05 em, upper-case 3D tags), `tracking-caps` (0.08 em, micro and caps labels). Tailwind's other steps are cleared,
  so `leading-loose` or `tracking-widest` would draw nothing; the lint names the allowed ones. The stylesheets use the
  same variables (`var(--tracking-caps)`, `var(--leading-none)`).
- Micro labels: `text-2xs`, uppercase, `tracking-caps`, `--ink-3`.
- Key values: large, light weight (`.big`), unit in a smaller `--ink-3` span (`.unit-sfx`, never under 11 px).
- **Diagrams** (single-line, water schematic) are drawn in their own units inside `DiagramFrame`
  (`apps/hmi/src/systems/diagram.tsx`), with labels as `DText`:
  - a label never renders under 11 px: `DText` grows it in diagram units when the drawing is small;
  - the frame asks for the width first: when the docked context panel would leave the diagram under its readable scale
    (`minScale`, 1 px per unit for the dense single-line, 0.94 for the sparse schematic), the panel steps aside into
    its drawer, and comes back when the window grows or the diagram closes;
  - if it is still too small (tablets) it opens zoomed in at the readable scale, anchored at the top-left (the source
    side), and says "Drag to see the rest"; `minor` labels (ratings, notes, the legend) give way only while the whole
    diagram is shown below that scale;
  - wheel or pinch zooms around the pointer, drag pans, the toolbar has −, +, fit; with the diagram focused + and −
    zoom, arrows pan, 0 fits. A drag never becomes a click on what is under the pointer;
  - labels carry a thin halo in the panel colour, so a line running through one never hides it;
  - lay labels out at 10–11 units with room for that size: two labels side by side need their full width apart
    (a feeder shows what it supplies; its rating is in the inspector).

## 5. Controls and commands

- `Button variant="primary"` (the ink pill, label + "+"; class `.btn-ink`) for primary actions; the default `Button`
  for secondary; `variant="danger"` for open / stop / reset.
- Every write shows a pending toast that resolves to confirmed / failed / timeout.
- Critical commands go through the select-before-operate dialog with a visible 30 s expiry.
- Controls are disabled (not hidden) when the role lacks permission, with the reason in the control's tooltip
  (`<Button reason="Supervisor only">`).
- Name the scope of every acknowledge: "Ack alarm", "Ack panel (n)", "Ack page (n)", "Ack all shown (n)". Never a bare
  "Ack" beside another one; a per-row Ack carries an aria-label naming its alarm.
- Feedback by weight: a toast for success and progress; a refusal, failure or timeout also stays **inline** on the
  faceplate (`CommandNotice`) until dismissed or superseded; a confirmation dialog only for select-before-operate. Where
  the HMI can tell a command will be refused (a fire panel reset while detectors sense), it says so before Operate.
- Dialogs close on Esc and open with focus on Cancel. The idle-console dialog ("Confirm it is you") focuses its
  password field (or "Continue as …" for a demo role), offers "Not me: sign out", and repeats the refused command once
  confirmed. Acknowledging never waits for it.
- The banner shows an incident as one line (title, place, active and total alarms, cause-and-effect progress, age)
  with Open, Locate and "Ack incident (n)"; a lone alarm shows as before. Expected consequences never lead the banner.
- The overrides register lists every departure from automatic operation with its way back ("Return to AUTO",
  "Unshelve", "Re-enable", "Enable"); the top-bar chip (hand icon and count, neutral, never a priority colour) is visible
  on every screen while any override is in place. A refused action from the register stays inline in its rail.
- Forecasts read as a sentence in `--p3-text` where the value lives ("Falling: low-low in about 17 min", "full load in
  about 12 min") and disappear when the trend does; never a countdown that ticks every second. Autonomy figures say
  their assumption ("at this load", "if WAPDA failed now", "overhead alone").
- KPI tiles are neutral; a value that misses its target turns `--p3-text`, and each tile names its target.
- Recommended actions come from the live plant and the user's role: the first command the user may run is the ink
  button; the rest are plain buttons; navigation ("Open single-line diagram") and Locate come last.

## 6. Components

The design system's components live in `apps/hmi/src/ui/` and are imported from `@/ui` (`ui/index.ts`); their styles
are `ui/components.css`, which `globals.css` imports after the tokens. Each follows its card in the design system, in
both themes and both densities:

- Actions: `Button` (secondary, primary, ghost, danger; sm, md, lg; pressed, loading; `reason` puts a disabled control's
  reason in its tooltip, `hint` and `shortcut` give it a tooltip; it is `type="button"` unless told otherwise) ·
  `IconButton` (always labelled; its tooltip is the label and the shortcut; xs–lg, `pressed`, `loading` while a
  command is in flight, `reason`; `icon-btn-power` is the round on/off look, ink-filled while on, which `PowerButton`
  binds to a point) · `LinkButton` (a tag or a reading in running
  text that selects or opens what it names).
- Inputs: `SegmentedControl` · `Switch` · `Checkbox` · `Radio` · `TextField` · `Select` (groups, search, typeahead) ·
  `Stepper` (`pending` while a write awaits its read-back) · `Slider` · `DateRangePicker` with `Calendar`. Given a
  `point`, an input binds to it (`usePointControl`): it shows the value, writes through `writePoint` with a pending state
  until the read-back, and is read-only when the role or the point's quality says so.
- Display: `Card` (micro title, expand ⤢ to a workspace; `fit`; `minRows` for a growing card that pages, see §3) · `Tile` (`tone` p1–p4 or fault colours the edge, `tint`
  the fill as well; `selected` is the ink edge of the one being inspected, `checked` the accent of one picked for a group
  action; a button when it has `onClick`, or `role="button"` when it holds buttons of its own; `glass` over the 3D view)
  · `Value` (stale dims, bad shows `----` on the hatch) · `Stat` · `Kv` · `StateChip` (`size="lg"` for a faceplate's
  headline state) · `PriorityMark` · `Led` · `EmptyState` · `Kbd` · `Spinner` · `Skeleton` · `Progress`.
- Meters and data: `Bar` · `AnalogBar` (value with pre-alarm / alarm markers) · `BandBar` (value against its normal
  band: the band shaded, a marker at the value, colour only outside the band, so a drift is seen before it alarms;
  clinical rooms) · `Gauge` · `Ring` · `Sparkline` · `DataTable` (as many `row-h` rows as fit, page dots below; sort,
  filters, selection, empty state) · `ListRow` (one line of a list, `row-h` tall: a button when it has `onClick`;
  `selected`, `tone`, `disabled`, and `dense` for short rows in a tight panel, which keep the touch height when they take
  a tap) · `PageDots` · `FilterChips` · `AlarmRow`.
- Navigation and overlays: `Tabs` · `Dialog` (select-before-operate, with its expiry; `dismiss` sets what closes it, all,
  Esc only or nothing; `initialFocus`; `form` makes Enter submit; `extraActions`) · `Drawer` · `Toast` · `Notice` ·
  `Tooltip` · `HoverCard`.
- Tone helpers (`ui/tone.ts`): `cx()` joins class names; `toneOfColor()` turns `var(--p2)` (or `var(--p2-text)`) into a
  tone; `TONE_TEXT`, `TONE_FILL`, `TONE_SOFT` and `TONE_BORDER` map a tone to whole class names. Tailwind only finds
  class names written out in full, so never build one (`text-${tone}-text`).

Every screen imports its components from `@/ui` and nowhere else (`lint:ds` rule `ui-import`; `@/ui/EChart` and
`@/ui/BrandMark` are imported directly so the chart library loads only where a chart is drawn). The older wrapper
modules were retired on 2026-12-01: `ui/primitives.tsx` is gone, and `systems/kit.tsx`, `systems/controls.tsx` and
`systems/shared.tsx` hold app logic only (`useApi`, `WsLayout`, `RailCard`, `AlarmCard`, `PointRows`, `ContextShell` …),
never a component that renames another's props. A control bound to a point (`Switch`, `SegmentedControl`, `Slider`,
`Stepper`, `PowerButton`) takes its accessible name from the point when no `label` is given. A one-line empty message is
`<EmptyState variant="text">`. The old alias class names (`.btn-ink`, `.btn.on`, `.seg button.on`, `.field.invalid`) were
removed on 2026-12-01: a pressed button is `pressed`, a chosen segment `aria-checked`, a chosen tab `aria-selected`.

- Overlays (tooltips, menus, the calendar, dialogs) render into `<body>` and carry the theme and density of the
  sub-tree they open from (`useScope`), so they match a preview or gallery column in the other theme.
- Esc closes the innermost layer only: a tooltip, menu, calendar or dialog handles it, and marks it handled, before a
  drawer behind it does.
- A component class must not share its name with a Tailwind utility (`ring`, `border`, `shadow` …), or Tailwind adds
  the utility's styles to it; the status ring is `.status-ring` for that reason.
- **Gallery:** `/ui` (development builds only) shows every component with its variants and states, dark and light side
  by side; `?theme=dark` or `?theme=light` shows one, `?density=comfortable` the touch density.

3D labels: room names on a cut-open floor are drawn by the GPU (`scene/RoomLabels.tsx`): one pre-rendered texture in the
page's font, size, colour and halo (redrawn when the theme or the UI scale changes), quads at their exact pixel size,
one draw call per floor. Where two names would overlap, the larger room keeps its name. Labels a person clicks or that
follow the pointer (floor badges, the hovered or selected room) stay in HTML. X-ray (G3) is the only time the shell is
transparent: it is a ghost without shadows or picking, and only rooms in alarm are drawn inside it.

A console connected to the standby gateway (S7) shows a one-line notice under the alarm banner, in the accent colour,
saying it is a live view only and where control is; nothing else changes, so the operator keeps their bearings.

Registers follow the same discipline: in the work-order register only **overdue** takes a colour (P3 text and tint);
open, started, on hold and done stay neutral, and the priority shows as its shape. In the on-call outbox a message is
neutral whether held or sent; only a failed delivery is coloured. A clinical room out of band takes the colour of the
alarm it would raise (P2 for too warm and lost isolation pressure, P3 for too cold and humidity), on its value, its
tile edge and its 3D pin; in band, its pin is a small dim dot.

## 7. Themes

One token set drives dark (default) and light: `apps/hmi/src/styles/tokens.json`, the design system's tokens in three
layers (primitives → semantic names such as `panel`, `ink`, `p1-text`, `heat` → component values). `npm run gen:tokens`
(`tools/gen-tokens.ts`) writes `apps/hmi/src/styles/tokens.css`, which `globals.css` imports: CSS variables for each
theme on `[data-theme="dark"]` and `[data-theme="light"]`, and the Tailwind utilities (`bg-panel`, `text-p1-text`,
`rounded-sm`, `shadow-elev-2`, `ease-standard`, `h-control-md`, `z-modal`, `duration-fast`). Never edit tokens.css by
hand; `npm run gen:tokens -- --check` fails when it is out of date. Tailwind's radius scale is the system's: `rounded-xs`
0.25rem (chips), `rounded-sm` 0.375rem (controls), `rounded-md` 0.5rem (cards), `rounded-lg` 0.75rem (dialogs).

Density follows the pointer: `<html data-density>` is set before first paint (`app/layout.tsx`), `comfortable` on a
coarse pointer (touch) and `compact` otherwise; `bms.density` in local storage overrides it (for a Settings → Display
choice to come). Size tokens with a `comfortable` value in tokens.json are re-declared under
`[data-density="comfortable"]`: `control-sm`, `control-md` and `control-lg` become `control-touch` (`max(44px, 2.75rem)`),
`row-h` becomes `control-touch` and `banner-h` grows to hold it, and the root type size keeps its 13.5 px floor.
Components never test the pointer themselves. A layout that must differ on touch uses the `comfortable:` variant
(`comfortable:grid-cols-2`, defined in `globals.css`), and a sub-tree may carry its own `data-theme` and `data-density`
(the gallery does).

Add colours as tokens, never as literal hex values in components. Charts read tokens through `chartTheme()`; the 3D
palette (`scene/palette.ts`) reads the `scene-*` and semantic colours from CSS at runtime, so an alarm is the same colour
in the 3D view and in the UI. The AHU 3D view's materials are `scene-ahu-*`, disabled, offline and dead rooms are
`scene-room-*`, the floor view's HVAC plant is `scene-plant-*`, and the hemisphere light, night sky, pins, fire smoke,
offline devices and facade sign have their own `scene-*` tokens. The only colour literals outside `src/styles` are the
renderer's physical constants in `scene/physical.ts` (daylight white, no-emission black, the low sun's warmth,
moonlight), which don't change with the theme and mean nothing on screen. `panel-glass` is the translucent panel over
the 3D view.

Surfaces step from the screen up: `bg` → `bg-2` → `panel` → `panel-2`. In light the screen (`bg`, #e1e1dd) sits a clear
step below the cards (`panel`, 1.2:1) so a card reads as lifted without a shadow (audit F23); separation comes from that
step and the `line` border, never from a shadow on a card in flow. The light text and fill colours are tuned to just
pass AA on that darker screen (the alarm banner's tints lie on it), so lightening `panel` or darkening `bg` further means
re-tuning them: run `npm run lint:contrast` after any surface change.

## 8. Motion and touch

UI transitions 200–300 ms, camera flights ~1 s. The 3D view renders on demand (G1): every display frame while the
operator interacts, the camera flies or floors move; 10–30 fps while something animates (call `markMotion(fps)` from a
`useFrame` that animates: square-wave blinks need 10, smooth pulses 20–30); 4 fps otherwise. Read
`window.__bmsFrames` twice a second apart to see the rate. Exterior beacons stand over each open incident (priority
shape and colour; pulsing only while it is active and unacknowledged; an outline once it has cleared but still awaits
acknowledgement) and fly to the incident on click. `prefers-reduced-motion` stops pulse and flow animations and makes
camera moves instant; the unacknowledged-alarm blink becomes a slow fade instead of stopping, because it is a state cue.
Click targets are at least 24×24 px on desktop (page dots: 20×24 on a 24 px pitch). In the comfortable density every
touch target is at least 44×44 px: controls are `control-touch` tall and at least as wide, and rows and tappable tiles
are as tall. Small targets keep their look while an invisible hit area grows them: xs icon buttons (the pager arrows,
tile corners), link buttons, label-less checkboxes, switches, the drawer handles, a card header's buttons (so headers
stay short), and `.touch-hit` (the 3D view's floor and incident labels). Page dots sit on a 24 px pitch, so on touch theirs reaches 44 px in height only, and the pager's
arrows are the way to page. Nothing depends on hover alone. Every operator action has a keyboard shortcut (README), and
new P1/P2 alarms are announced to screen readers through a live region.

## 9. Writing screens

Every screen follows these since migration phase 3. Since 2026-12-01 `npm run lint` checks what a script can: the type
scale (`lint:type`), token contrast (`lint:contrast`), the rules below (`lint:ds`: no `!` on classes, no raw
`opacity-<n>`, no Tailwind palette colours, only the allowed arbitrary values, `@/ui` inputs, no `rowRem` on tables, no
`title` attributes, only the token `leading-*` / `tracking-*` steps, and no CSS outside `@layer` in `globals.css` /
`components.css`, no hex colours outside `src/styles` and `scene/physical.ts`) and that `tokens.css` is current.
`rounded-full` is the `radius-full` token (999 px). There is no known debt (the renderer colours and Tailwind
leading/tracking were cleared on 2026-12-01). For debt a rule must tolerate for a while, `scripts/ds-baseline.json`
holds a ratchet: a file may go down, never up; after cleaning one, `npm run lint:ds -- --update`. A line that must break a rule carries
`lint-ds-ignore` with its reason.

**Visual regression.** `/ui/snapshot` (development builds) records the computed styles of every screen at the five
supported sizes in both themes into `tests/style/<label>/`; `npm run style:diff -- <before> <after>` lists what changed,
grouped by class and property. Record a label before a styling change and one after, keep that tab in front while it
runs, and read live-data changes (a level, a forecast line, an alarm) for what they are. The baseline of 2026-12-01 is
`tests/style/baseline-2026-12-01`.

- **Components, not markup.** Actions are `Button`, `IconButton` or `LinkButton`; list lines are `ListRow`; tiles are
  `Tile`; form controls are the `@/ui` inputs; a choice of views is `SegmentedControl` (the 3D view modes, with
  `iconLabels="lg"` so a laptop shows icons only) or `Tabs` (`panelId` links the tabs to the panel they show, as on
  the sign-in page). The floor stack is `ListRow`s. A raw `<button>` is only for a system class with its own look
  (`.dock-item`, `.fchip`, the 3D labels, the sign-in tour steps, role cards and show-password eye).
- **A button in a form needs `type="submit"`**: `Button` is `type="button"` unless told otherwise.
- **Tooltips, not `title`.** Use `Tooltip`, or `hint` on a `Button`; a disabled control's reason goes in `reason`.
  A tooltip is for pointer users only: anything a screen reader needs (a column's full name, what a cell means) is in
  the markup too (`sr-only` text or `aria-label`).
- **Headings and names.** The shell's `h1` (screen-reader only) names the view; `Card`, `Dialog` and `Drawer` titles
  are `h2`, so a screen reader can jump card to card. Every control has an accessible name: `Switch` and
  `SegmentedControl` take `label` (the row label they sit beside), or the point's name when bound to one. `DataTable`
  requires `label` ("Active alarms"). A `DataTable` with `onSelect` is a `grid` and one Tab stop: the arrow keys, Home and
  End move between rows, Page Up / Page Down turn the page, Enter or Space selects. A table drawn by hand (the
  cause-and-effect matrix) carries `role="table"`, rows, column and row headers. The shell's side panels are named
  regions ("Context", "System cards"); the 3D canvases are `role="img"` with a name (the floor stack, lists and cards
  carry the same information as controls); a decorative canvas is `aria-hidden`.
- **Drawers and Escape.** Opened from its handle, a side drawer takes focus; Escape inside closes it and returns focus
  to the handle. Escape closes the innermost layer first (a tooltip, a menu, then the drawer), so a focused control
  showing its tooltip needs two presses. Side drawers are non-modal: focus is not trapped.
- **Dim with a token, not opacity.** Muted text is `text-ink-3` (4.5:1); `opacity-*` on text fails contrast (a zero
  count at 35 % was 2.9:1). Opacity is for decoration beside it and for disabled entries, through the token utilities `opacity-disabled` and
  `opacity-stale` (never a raw `opacity-55`).
- **Icons** are lucide components with `className="ic"` (`ic-xs`, `ic-md`, `ic-lg`), which sets the rem size and the
  1.75 stroke; never `size={n}`. A diagram's `strokeWidth` is drawing, not an icon.
- **Tokens for everything:** colours (`bg-panel-2`, `text-p2-text`, `border-line-2`), radius (`rounded-xs` …
  `rounded-lg`), elevation (`shadow-elev-1` … `shadow-elev-3`), layers (`z-canvas`, `z-canvas-ui`, `z-overlay`,
  `z-drawer`, `z-floating`, `z-popover`, `z-toast`, `z-modal`, `z-critical`, `z-tooltip`) and motion (`duration-fast`,
  `ease-standard`).
- **No arbitrary values** except layout calculations: grid templates (`grid-cols-[auto_minmax(0,1fr)]`, the
  schedule's `grid-cols-[2.6rem_repeat(7,minmax(0,1fr))]`, the KPI tiles' `grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))]`,
  the incidents' `grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]`), floored sizes `[max(rem,px)]` and `h-[100dvh]`.
- **Inline styles only for values computed from data:** a tank's level, a bar's width, a schedule block's position, a
  chart series colour, a lamp's dimming mix. Never a fixed colour, size or font.
- **A plain utility overrides a component** (`min-h-24`, `py-1.5`, `justify-start`): `globals.css` and
  `ui/components.css` sit in Tailwind's `base` and `components` layers, below `utilities`, so no `!` is needed (the 82
  `!` overrides written before were removed on 2026-12-01; a style diff of every route showed no change). Never add an unlayered rule: it would outrank
  every utility again (a raw `<button>`'s `text-*` classes were silently ignored that way). A card's `minRows` height is
  applied inline, so `min-h-0` on the card cannot cancel it; `.big` keeps line-height 1 beside a `text-*` size, and a
  `leading-*` class changes it. A button that is a row (a label that fills it) takes `justify-start`; its label
  shrinks and ends in an ellipsis when space runs out.
- **Crowded rows wrap; controls never squeeze.** A row that holds a label and a control (a toggle, a stepper, a
  segmented control, a button) is `flex-wrap`, so on a narrow panel the control drops below its label instead of
  being clipped or cut to an ellipsis. Keys that share a row keep their whole labels (`!min-w-max`) and wrap; an icon
  button never shrinks. A segmented control that is still too wide shrinks every option and ends each label in an
  ellipsis, so no option disappears.
- **Responsive:** prefer container queries (`@container` with `@max-3xs:` short labels) and the `comfortable:` variant to
  viewport breakpoints. Fourteen `sm:` … `xl:` breakpoints remain in the top bar, banner, workspace tabs and 3D toolbar;
  they stay (decided 2026-12-01): the `bp-*` tokens are for reference only, since media queries cannot read CSS variables.
- **3D renderer colours** come from tokens through `scene/palette.ts` (`pal.*`); a new one is a `scene-*` token in
  tokens.json plus its `Palette3D` entry. Light and shading constants are `scene/physical.ts`.
