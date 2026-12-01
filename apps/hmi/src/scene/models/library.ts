// The device models of the floor view, built in code from simple shapes (no downloaded assets), in metres at symbol
// size: large enough to read from the floor view (a smoke detector is about 0.38 m across, three times real), simple
// enough that a whole floor of them stays cheap.
//
// Frames: a ceiling model is built face up (base at y = 0, its face towards +y) because the floor view looks down
// into the cut-away rooms; a wall model has its back on the z = 0 plane, faces +z and stands on y = 0, so it can sit
// on the cut wall facing into the room; floor and ground models stand on y = 0.
//
// Parts: `body` is lit like the clay building and tinted per device (dimmed when off, accent when selected); `dark`
// holds recesses and grilles; `state` is the part that carries the device's state colour (LED, louvre, diffuser, lens,
// speaker cap); `move` turns (fan blades) or swings (a louvre); `fx` is the effect drawn while active.
import * as THREE from "three";
import { blades, box, cyl, dome, disc, merge, moved, rbox, torus, type V3 } from "./kit";

export type ModelKey =
  | "split" | "efInline" | "efAxial" | "cav" | "env" | "dp"
  | "smoke" | "heat" | "mcp" | "sounder" | "panel"
  | "lightPanel" | "downlight" | "batten" | "occ" | "lux"
  | "speaker" | "horn" | "rack";
export type Mount = "ceiling" | "wall" | "floor" | "ground";
export type FxKind = "air" | "halo" | "rings";

export interface ModelDef {
  body: THREE.BufferGeometry;
  dark?: THREE.BufferGeometry;
  state?: THREE.BufferGeometry;
  move?: {
    geo: THREE.BufferGeometry;
    pivot: V3;
    axis: V3;
    /** spin: turns while the device runs; flap: swings open by `max` radians */
    kind: "spin" | "flap";
    max?: number;
    /** drawn in the state colour (a louvre) rather than the detail colour (fan blades) */
    tinted?: boolean;
  };
  fx?: { kind: FxKind; geo: THREE.BufferGeometry };
  mount: Mount;
  /** ceiling models: height above the cut wall tops in the floor view (m) */
  lift?: number;
}

const PI = Math.PI;
const flat: V3 = [PI / 2, 0, 0]; // turns a ring (x–y plane) or a disc (y axis) to face +z / lie flat

/** two fading sheets of air from a split AC's louvre, angled down into the room (vertex alpha 1 → 0) */
function airStream(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [];
  const sheet = (ang: number, len: number, w0: number, w1: number, a0: number) => {
    const y0 = 0.035, z0 = 0.27, y1 = y0 - Math.sin(ang) * len, z1 = z0 + Math.cos(ang) * len;
    pos.push(-w0, y0, z0, w0, y0, z0, w1, y1, z1, -w0, y0, z0, w1, y1, z1, -w1, y1, z1);
    col.push(1, 1, 1, a0, 1, 1, 1, a0, 1, 1, 1, 0, 1, 1, 1, a0, 1, 1, 1, 0, 1, 1, 1, 0);
  };
  sheet(0.45, 1.5, 0.42, 0.8, 1);
  sheet(0.85, 1.25, 0.36, 0.62, 0.7);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
/** a flat ring on the floor, for the alarm halo (r 0.42–0.56 m before scaling) */
function haloRing(): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(0.42, 0.56, 48);
  g.rotateX(-PI / 2);
  return g;
}
/** a thin flat ring of radius 1, scaled out for sound rings */
function soundRing(): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(0.93, 1, 48);
  g.rotateX(-PI / 2);
  return g;
}

function build(): Record<ModelKey, ModelDef> {
  return {
    // ---------------- HVAC ----------------
    // wall-mounted split AC indoor unit: body, front panel, air outlet slot, display, louvre that swings open
    split: {
      body: merge(rbox(1.0, 0.3, 0.24, 0.05, { at: [0, 0.15, 0.12] }), box(0.94, 0.16, 0.012, { at: [0, 0.205, 0.243] })),
      dark: box(0.86, 0.045, 0.03, { at: [0, 0.06, 0.232] }),
      state: box(0.08, 0.026, 0.012, { at: [0.34, 0.205, 0.252] }),
      move: { geo: box(0.84, 0.06, 0.012, { at: [0, 0.06, 0.254] }), pivot: [0, 0.09, 0.254], axis: [1, 0, 0], kind: "flap", max: -1.0, tinted: true },
      fx: { kind: "air", geo: airStream() },
      mount: "wall",
    },
    // inline duct fan in the ceiling void (duct along x): casing, flanges, duct stubs, terminal box, LED on top,
    // blades turning at the open end
    efInline: {
      body: merge(
        cyl(0.2, 0.2, 0.5, { rot: [0, 0, PI / 2], at: [0, 0.21, 0] }),
        torus(0.21, 0.025, { rot: [0, PI / 2, 0], at: [0.25, 0.21, 0] }),
        torus(0.21, 0.025, { rot: [0, PI / 2, 0], at: [-0.25, 0.21, 0] }),
        cyl(0.16, 0.16, 0.18, { rot: [0, 0, PI / 2], at: [0.36, 0.21, 0] }),
        cyl(0.16, 0.16, 0.18, { rot: [0, 0, PI / 2], at: [-0.36, 0.21, 0] }),
      ),
      dark: merge(box(0.12, 0.1, 0.06, { at: [0, 0.21, 0.23] }), disc(0.15, 0.01, { rot: [0, 0, PI / 2], at: [0.452, 0.21, 0] })),
      state: disc(0.035, 0.012, { at: [0, 0.415, 0] }),
      move: { geo: moved(merge(...blades(4, 0.14, 0.05, 0.01)), { rot: [0, PI / 2, 0], at: [0.462, 0.21, 0] }), pivot: [0.462, 0.21, 0], axis: [1, 0, 0], kind: "spin" },
      mount: "ceiling",
      lift: 0.15,
    },
    // axial (propeller) wall fan: wall plate, cowl ring, finger guard, hub, blades turning, LED in a corner
    efAxial: {
      body: merge(
        box(0.62, 0.62, 0.05, { at: [0, 0.31, 0.025] }),
        torus(0.255, 0.03, { at: [0, 0.31, 0.07] }),
        box(0.5, 0.016, 0.016, { at: [0, 0.31, 0.1] }),
        box(0.016, 0.5, 0.016, { at: [0, 0.31, 0.1] }),
        disc(0.05, 0.05, { rot: flat, at: [0, 0.31, 0.08] }),
      ),
      dark: disc(0.25, 0.01, { rot: flat, at: [0, 0.31, 0.052] }),
      state: disc(0.022, 0.01, { rot: flat, at: [0.25, 0.56, 0.055] }),
      move: { geo: moved(merge(...blades(5, 0.22, 0.08, 0.01)), { at: [0, 0.31, 0.075] }), pivot: [0, 0.31, 0.075], axis: [0, 0, 1], kind: "spin" },
      mount: "wall",
    },
    // CAV box with reheat: casing, round inlet with a collar, actuator and LED on top, dark outlet face
    cav: {
      body: merge(
        box(0.7, 0.3, 0.42, { at: [0, 0.15, 0] }),
        cyl(0.11, 0.11, 0.22, { rot: [0, 0, PI / 2], at: [-0.46, 0.15, 0] }),
        torus(0.115, 0.018, { rot: [0, PI / 2, 0], at: [-0.37, 0.15, 0] }),
      ),
      dark: merge(box(0.12, 0.1, 0.1, { at: [-0.18, 0.35, 0.1] }), box(0.01, 0.22, 0.34, { at: [0.355, 0.15, 0] })),
      state: disc(0.028, 0.012, { at: [-0.18, 0.406, 0.1] }),
      mount: "ceiling",
      lift: 0.15,
    },
    // room conditions sensor: wall plate with a small display
    env: {
      body: rbox(0.2, 0.2, 0.05, 0.015, { at: [0, 0.1, 0.025] }),
      state: box(0.13, 0.07, 0.008, { at: [0, 0.12, 0.053] }),
      mount: "wall",
    },
    // room pressure monitor: wall plate with a round gauge
    dp: {
      body: rbox(0.24, 0.28, 0.05, 0.015, { at: [0, 0.14, 0.025] }),
      dark: torus(0.075, 0.012, { at: [0, 0.16, 0.055] }),
      state: disc(0.07, 0.008, { rot: flat, at: [0, 0.16, 0.053] }),
      mount: "wall",
    },

    // ---------------- Fire ----------------
    // smoke detector: base, low dome, smoke-entry slot ring, LED
    smoke: {
      body: merge(disc(0.19, 0.03, { at: [0, 0.015, 0] }), dome(0.15, { at: [0, 0.03, 0], scale: [1, 0.5, 1] })),
      dark: torus(0.152, 0.011, { rot: flat, at: [0, 0.04, 0] }),
      state: dome(0.032, { at: [0.1, 0.06, 0.06] }),
      fx: { kind: "halo", geo: haloRing() },
      mount: "ceiling",
    },
    // heat detector: base, short body, exposed sensor cage (posts, cap, thermistor bead), LED
    heat: {
      body: merge(
        disc(0.19, 0.03, { at: [0, 0.015, 0] }),
        cyl(0.13, 0.16, 0.05, { at: [0, 0.055, 0] }),
        ...[0, 1, 2, 3].map((i) => cyl(0.009, 0.009, 0.06, { at: [Math.cos((i * PI) / 2) * 0.05, 0.11, Math.sin((i * PI) / 2) * 0.05] }, 6)),
        disc(0.065, 0.012, { at: [0, 0.145, 0] }),
      ),
      dark: merge(dome(0.024, { at: [0, 0.08, 0] }), torus(0.06, 0.008, { rot: flat, at: [0, 0.082, 0] })),
      state: dome(0.03, { at: [0.115, 0.075, 0.03] }),
      fx: { kind: "halo", geo: haloRing() },
      mount: "ceiling",
    },
    // manual call point: square box, dark frame, the "break glass" window (state) and its LED
    mcp: {
      body: rbox(0.3, 0.3, 0.09, 0.015, { at: [0, 0.15, 0.045] }),
      dark: box(0.23, 0.23, 0.008, { at: [0, 0.14, 0.09] }),
      state: merge(box(0.2, 0.2, 0.012, { at: [0, 0.14, 0.096] }), disc(0.016, 0.01, { rot: flat, at: [0.1, 0.27, 0.093] })),
      fx: { kind: "halo", geo: haloRing() },
      mount: "wall",
    },
    // ceiling sounder-beacon: base, drum with grille rings, strobe lens
    sounder: {
      body: merge(disc(0.17, 0.03, { at: [0, 0.015, 0] }), cyl(0.14, 0.15, 0.07, { at: [0, 0.065, 0] })),
      dark: merge(torus(0.146, 0.008, { rot: flat, at: [0, 0.055, 0] }), torus(0.142, 0.008, { rot: flat, at: [0, 0.08, 0] })),
      state: dome(0.085, { at: [0, 0.1, 0] }),
      fx: { kind: "rings", geo: soundRing() },
      mount: "ceiling",
    },
    // fire panel / loop controller: wall cabinet, display bezel and display, a row of indicator lamps
    panel: {
      body: rbox(0.5, 0.65, 0.16, 0.02, { at: [0, 0.325, 0.08] }),
      dark: merge(box(0.34, 0.18, 0.01, { at: [0, 0.47, 0.161] }), ...[0, 1, 2, 3].map((i) => box(0.035, 0.035, 0.01, { at: [-0.12 + i * 0.08, 0.3, 0.161] }))),
      state: box(0.3, 0.14, 0.008, { at: [0, 0.47, 0.168] }),
      mount: "wall",
    },

    // ---------------- Lighting ----------------
    // 600×600 recessed LED panel: frame and diffuser
    lightPanel: {
      body: box(0.6, 0.035, 0.6, { at: [0, 0.0175, 0] }),
      state: box(0.54, 0.01, 0.54, { at: [0, 0.04, 0] }),
      mount: "ceiling",
      lift: 0.05,
    },
    // round downlight: trim ring and diffuser
    downlight: {
      body: disc(0.15, 0.03, { at: [0, 0.015, 0] }),
      state: disc(0.115, 0.01, { at: [0, 0.035, 0] }),
      mount: "ceiling",
      lift: 0.05,
    },
    // surface batten (long side along x): body and diffuser
    batten: {
      body: box(1.2, 0.07, 0.13, { at: [0, 0.035, 0] }),
      state: box(1.12, 0.012, 0.09, { at: [0, 0.075, 0] }),
      mount: "ceiling",
      lift: 0.05,
    },
    // PIR occupancy sensor: base and lens dome, with a small LED
    occ: {
      body: merge(disc(0.075, 0.02, { at: [0, 0.01, 0] }), dome(0.055, { at: [0, 0.02, 0] })),
      state: dome(0.016, { at: [0.058, 0.02, 0] }),
      mount: "ceiling",
      lift: 0.12,
    },
    // daylight sensor: flat disc with a small dark lens
    lux: {
      body: disc(0.065, 0.018, { at: [0, 0.009, 0] }),
      dark: dome(0.03, { at: [0, 0.018, 0] }),
      mount: "ceiling",
      lift: 0.12,
    },

    // ---------------- PA ----------------
    // ceiling speaker: trim ring, dark grille with two rings, centre cap
    speaker: {
      body: merge(disc(0.2, 0.025, { at: [0, 0.0125, 0] }), torus(0.075, 0.006, { rot: flat, at: [0, 0.036, 0] }), torus(0.125, 0.006, { rot: flat, at: [0, 0.036, 0] })),
      dark: disc(0.17, 0.01, { at: [0, 0.03, 0] }),
      state: disc(0.045, 0.014, { at: [0, 0.04, 0] }),
      mount: "ceiling",
    },
    // outdoor horn speaker on a pole (4.3 m, the 14 ft the drawings give), facing +z: driver, bell, rim
    horn: {
      body: merge(
        cyl(0.035, 0.035, 4.2, { at: [0, 2.1, 0] }, 10),
        box(0.06, 0.06, 0.25, { at: [0, 4.2, 0.1] }),
        cyl(0.08, 0.08, 0.16, { rot: flat, at: [0, 4.27, 0.18] }),
        cyl(0.26, 0.07, 0.42, { rot: flat, at: [0, 4.27, 0.47] }),
      ),
      dark: disc(0.24, 0.01, { rot: flat, at: [0, 4.27, 0.675] }),
      state: torus(0.255, 0.018, { at: [0, 4.27, 0.68] }),
      mount: "ground",
    },
    // PA system rack against the wall: cabinet, dark front, rack units, status display
    rack: {
      body: merge(box(0.6, 1.2, 0.5, { at: [0, 0.6, 0.25] }), ...[0, 1, 2, 3, 4].map((i) => box(0.5, 0.11, 0.012, { at: [0, 0.3 + i * 0.15, 0.512] }))),
      dark: box(0.54, 1.1, 0.01, { at: [0, 0.62, 0.503] }),
      state: box(0.18, 0.05, 0.01, { at: [0.1, 1.07, 0.52] }),
      mount: "floor",
    },
  };
}

let lib: Record<ModelKey, ModelDef> | null = null;
/** the model library, built on first use (in the browser) and shared by every floor */
export function models(): Record<ModelKey, ModelDef> {
  return (lib ??= build());
}
