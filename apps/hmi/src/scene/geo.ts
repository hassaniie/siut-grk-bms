import * as THREE from "three";
import type { Pt } from "@bms/shared";
import { CENTER_FT, FT } from "@bms/shared";

/** plan feet -> world metres. x east, +y up, z south (north = -z). */
export const X = (x: number) => (x - CENTER_FT[0]) * FT;
export const Z = (y: number) => -(y - CENTER_FT[1]) * FT;
export const H = (ft: number) => ft * FT;
export const w3 = (x: number, y: number, zft = 0) => new THREE.Vector3(X(x), H(zft), Z(y));

/** Shape in plan space; mesh must be rotated -PI/2 about X (shape y = -world z). */
export function shapeOf(poly: Pt[], holes: Pt[][] = []): THREE.Shape {
  const s = new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(X(x), (y - CENTER_FT[1]) * FT)));
  for (const h of holes) s.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(X(x), (y - CENTER_FT[1]) * FT))));
  return s;
}
export const rect = (r: [number, number, number, number]): Pt[] => [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];

/** horizontal slab (top at y=0) of thickness t metres */
export function slabGeometry(poly: Pt[], holes: Pt[][] = [], t = 0.3): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shapeOf(poly, holes), { depth: t, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, -t, 0);
  return g;
}
export function flatGeometry(poly: Pt[]): THREE.BufferGeometry {
  const g = new THREE.ShapeGeometry(shapeOf(poly));
  g.rotateX(-Math.PI / 2);
  return g;
}

/**
 * Merge many vertical prisms (quads in plan feet, flat [x0,y0,...,x3,y3]) into one geometry.
 * Each prism: top face + 4 side faces (flat normals). Used for the digitised walls.
 */
export function prismsGeometry(quads: number[][], height: number, base = 0): THREE.BufferGeometry {
  const pos: number[] = [];
  const push = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (const q of quads) {
    const pts: [number, number][] = [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]];
    // ensure CCW in plan (so outward normals are consistent)
    let area = 0;
    for (let i = 0; i < 4; i++) area += pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1];
    if (area < 0) pts.reverse();
    const lo = pts.map(([x, y]) => new THREE.Vector3(X(x), base, Z(y)));
    const hi = pts.map(([x, y]) => new THREE.Vector3(X(x), base + height, Z(y)));
    // top: plan CCW stays CCW when seen from above (screen-up = -Z = +plan y)
    push(hi[0], hi[1], hi[2]);
    push(hi[0], hi[2], hi[3]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      push(lo[i], lo[j], hi[j]);
      push(lo[i], hi[j], hi[i]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Wall ring along a polygon outline (thickness inward, in feet) */
export function ringGeometry(poly: Pt[], tFt: number, height: number, base = 0): THREE.BufferGeometry {
  return prismsGeometry(edgeQuads(poly, tFt), height, base);
}
export function edgeQuads(poly: Pt[], tFt: number): number[][] {
  const ccw = signedArea(poly) > 0;
  const quads: number[][] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (L < 0.05) continue;
    // inward normal
    const nx = (ccw ? -dy : dy) / L, ny = (ccw ? dx : -dx) / L;
    quads.push([a[0], a[1], b[0], b[1], b[0] + nx * tFt, b[1] + ny * tFt, a[0] + nx * tFt, a[1] + ny * tFt]);
  }
  return quads;
}
export function signedArea(p: Pt[]) {
  let a = 0;
  for (let i = 0; i < p.length; i++) a += p[i][0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * p[i][1];
  return a / 2;
}

const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
/** matrix for a unit box placed along a plan edge */
export function boxOnEdge(cx: number, cy: number, zFt: number, angle: number, wFt: number, hFt: number, dFt: number): THREE.Matrix4 {
  tmpP.set(X(cx), H(zFt), Z(cy));
  tmpQ.setFromAxisAngle(UP, angle);
  tmpS.set(H(wFt), H(hFt), H(dFt));
  return tmpM.clone().compose(tmpP, tmpQ, tmpS);
}

export interface Facade {
  walls: number[][];
  glass: THREE.Matrix4[];
  piers: THREE.Matrix4[];
  brickWalls: number[][];
}

/**
 * Procedural façade from the floor outline:
 *  - front (south) edges of the two wings: brick piers with tall glazing (as in the renders)
 *  - courtyard / terrace edges: small square windows (GF) or glazed doors (FF)
 *  - other edges: punched windows
 */
export function buildFacade(outline: Pt[], heightFt: number, floor: "GF" | "FF"): Facade {
  const ccw = signedArea(outline) > 0;
  const walls: number[][] = [], brickWalls: number[][] = [];
  const glass: THREE.Matrix4[] = [], piers: THREE.Matrix4[] = [];
  const T = 0.85; // wall thickness ft
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (L < 0.4) continue;
    const ux = dx / L, uy = dy / L;
    const nx = ccw ? uy : -uy, ny = ccw ? -ux : ux; // outward
    const angle = Math.atan2(uy, ux);
    const quad = [a[0], a[1], b[0], b[1], b[0] - nx * T, b[1] - ny * T, a[0] - nx * T, a[1] - ny * T];
    const front = Math.abs(uy) < 0.05 && Math.max(a[1], b[1]) < 1.5;
    const midX = (a[0] + b[0]) / 2;
    const wing = front && (midX < 75 || midX > 121);
    const court = !front && midX > 73 && midX < 124 && Math.min(a[1], b[1]) > 28 && Math.max(a[1], b[1]) < 45;
    if (wing) brickWalls.push(quad); else walls.push(quad);
    const at = (t: number, off = 0.06) => [a[0] + ux * t + nx * off, a[1] + uy * t + ny * off] as [number, number];
    if (wing && L > 6) {
      // brick piers every ~7 ft with tall glazing between
      const n = Math.max(1, Math.round(L / 7));
      const step = L / n;
      for (let k = 0; k <= n; k++) {
        const [px, py] = at(Math.min(L - 1, Math.max(1, k * step)), 0.5);
        piers.push(boxOnEdge(px, py, heightFt / 2, angle, 1.9, heightFt, 1.6));
      }
      for (let k = 0; k < n; k++) {
        const [gx, gy] = at((k + 0.5) * step);
        glass.push(boxOnEdge(gx, gy, 1 + (heightFt - 2.6) / 2, angle, step - 2.2, heightFt - 2.6, 0.25));
      }
    } else if (court) {
      if (floor === "GF") {
        const n = Math.floor(L / 5);
        for (let k = 0; k < n; k++)
          for (const z of [4.5, 9.5]) {
            const [gx, gy] = at(2.5 + k * 5);
            glass.push(boxOnEdge(gx, gy, z, angle, 2.1, 2.1, 0.25));
          }
      } else {
        const n = Math.floor(L / 8);
        for (let k = 0; k < n; k++) {
          const [gx, gy] = at(4 + k * 8);
          glass.push(boxOnEdge(gx, gy, 4.5, angle, 6, 8.5, 0.25));
        }
      }
    } else if (L > 8) {
      const n = Math.floor((L - 4) / 10);
      const start = (L - (n - 1) * 10) / 2;
      for (let k = 0; k < n; k++) {
        const [gx, gy] = at(start + k * 10);
        glass.push(boxOnEdge(gx, gy, 3 + 2.6, angle, 4, 5.2, 0.25));
      }
    }
  }
  return { walls, glass, piers, brickWalls };
}

/** canvas texture with text (used for the SIUT sign — no font fetching, fully offline) */
export function textTexture(lines: { text: string; size: number; weight?: number }[], w = 1024, h = 512, color = "#1b1d21", bg = "rgba(0,0,0,0)"): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const total = lines.reduce((a, l) => a + l.size * 1.15, 0);
  let y = h / 2 - total / 2;
  for (const l of lines) {
    ctx.font = `${l.weight ?? 600} ${l.size}px ui-sans-serif, system-ui, -apple-system, Helvetica, Arial`;
    y += (l.size * 1.15) / 2;
    ctx.fillText(l.text, w / 2, y);
    y += (l.size * 1.15) / 2;
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
