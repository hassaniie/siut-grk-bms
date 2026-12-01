// Building blocks for the device models in the floor view: a few primitives placed in a model's own frame and merged
// into one geometry per part, so every device of a model draws as one instanced mesh per part (body, details, state,
// moving part, effect).
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type V3 = [number, number, number];
export interface At {
  at?: V3;
  rot?: V3;
  /** Euler order of `rot` (XYZ by default; ZYX turns about x first, then z) */
  order?: THREE.EulerOrder;
  scale?: V3;
}

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const p = new THREE.Vector3();
const s = new THREE.Vector3();
function place<G extends THREE.BufferGeometry>(g: G, o: At = {}): G {
  const [rx, ry, rz] = o.rot ?? [0, 0, 0];
  e.set(rx, ry, rz, o.order ?? "XYZ");
  const [x, y, z] = o.at ?? [0, 0, 0];
  const [sx, sy, sz] = o.scale ?? [1, 1, 1];
  m4.compose(p.set(x, y, z), q.setFromEuler(e), s.set(sx, sy, sz));
  g.applyMatrix4(m4);
  return g;
}

/** box: width (x), height (y), depth (z) */
export const box = (w: number, h: number, d: number, o?: At) => place(new THREE.BoxGeometry(w, h, d), o);
/** box with rounded edges of radius r */
export const rbox = (w: number, h: number, d: number, r: number, o?: At) => place(new RoundedBoxGeometry(w, h, d, 2, r), o);
/** cylinder along y */
export const cyl = (rTop: number, rBottom: number, h: number, o?: At, seg = 20) => place(new THREE.CylinderGeometry(rTop, rBottom, h, seg), o);
export const disc = (r: number, h: number, o?: At, seg = 24) => cyl(r, r, h, o, seg);
/** the upper half of a sphere, flat face down */
export const dome = (r: number, o?: At, seg = 18) => place(new THREE.SphereGeometry(r, seg, 7, 0, Math.PI * 2, 0, Math.PI / 2), o);
/** a ring in the x–y plane (turn it about x to lay it flat) */
export const torus = (r: number, tube: number, o?: At, seg = 28) => place(new THREE.TorusGeometry(r, tube, 6, seg), o);

/** n fan blades around the z axis through the origin (turn the result to suit the fan) */
export function blades(n: number, len: number, width: number, thick: number, pitch = 0.4): THREE.BufferGeometry[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return place(new THREE.BoxGeometry(len, width, thick), { at: [(Math.cos(a) * len) / 2, (Math.sin(a) * len) / 2, 0], rot: [pitch, 0, a], order: "ZYX" });
  });
}

/** merge parts into one geometry: position and normal only, non-indexed (the primitives differ in index and uv) */
export function merge(...parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const norm = parts.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (k !== "position" && k !== "normal") n.deleteAttribute(k);
    return n;
  });
  const out = mergeGeometries(norm, false);
  if (!out) throw new Error("device model parts could not be merged");
  out.computeBoundingSphere();
  return out;
}

/** place a merged part (used to move a whole model part, e.g. a pole under a horn) */
export const moved = (g: THREE.BufferGeometry, o: At) => place(g, o);

/**
 * Material for the effects (air streams, alarm halos, sound rings): unlit and transparent, with a per-instance opacity
 * (instance attribute `fxAlpha`) on top of the per-instance colour, and a vertex alpha when the geometry has one (the
 * fading air stream). Additive on the dark theme; normal blending on the light theme, where additive light vanishes.
 */
export function fxMaterial(dark: boolean, vertexAlpha = false): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
    vertexColors: vertexAlpha,
    blending: dark ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float fxAlpha;\nvarying float vFxAlpha;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFxAlpha = fxAlpha;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vFxAlpha;")
      .replace("#include <opaque_fragment>", "diffuseColor.a *= vFxAlpha;\n#include <opaque_fragment>");
  };
  m.customProgramCacheKey = () => `fx-alpha-${vertexAlpha ? 1 : 0}`;
  return m;
}
