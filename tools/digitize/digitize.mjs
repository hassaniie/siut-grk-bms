// Floor-plan digitizer: PDF vector segments -> walls (paired lines), door closers (from swing arcs),
// raster flood-fill rooms -> simplified polygons in FEET (origin = SW outer corner of building).
// usage: node digitize.mjs in=p5.json out=gf crop=x0,y0,x1,y1 [color=#333333] [widthFt=200] [res=8]
import fs from "node:fs";
import zlibMod from "node:zlib";
globalThis.__zlib = zlibMod;

const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.split("=")));
const j = JSON.parse(fs.readFileSync(opt.in, "utf8"));
const color = opt.color || "#333333";
const [cx0, cy0, cx1, cy1] = opt.crop.split(",").map(Number);
const RES = Number(opt.res || 8); // px per ft
const inCrop = (x, y) => x >= cx0 && x <= cx1 && y >= cy0 && y <= cy1;
const L = (s) => Math.hypot(s[2] - s[0], s[3] - s[1]);

let raw = j.segs.filter((s) => s[5] === color && s[6] === 0 && inCrop(s[0], s[1]) && inCrop(s[2], s[3]));
const longs = raw.filter((s) => L(s) > Number(opt.bboxMin || 12));
const xs = longs.flatMap((s) => [s[0], s[2]]), ys = longs.flatMap((s) => [s[1], s[3]]);
const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
const widthFt = Number(opt.widthFt || 200);
const S = opt.ptPerFt ? Number(opt.ptPerFt) : (maxX - minX) / widthFt;
const ox = opt.ox ? Number(opt.ox) : minX, oy = opt.oy ? Number(opt.oy) : minY;
const F = (x, y) => [(x - ox) / S, (y - oy) / S];
console.log(`bbox pt x ${minX.toFixed(2)}..${maxX.toFixed(2)} y ${minY.toFixed(2)}..${maxY.toFixed(2)}  ptPerFt=${S.toFixed(4)}  size ft ${((maxX - minX) / S).toFixed(2)} x ${((maxY - minY) / S).toFixed(2)}`);

// segments in feet, dedupe tiny
let segs = raw.map((s) => { const a = F(s[0], s[1]), b = F(s[2], s[3]); return [a[0], a[1], b[0], b[1]]; }).filter((s) => L(s) > 0.15);

// ---------- wall pair detection ----------
const TMIN = Number(opt.tmin || 0.2), TMAX = Number(opt.tmax || 0.85), MINLEN = Number(opt.minlen || 1.0);
const info = segs.map((s, i) => {
  let dx = s[2] - s[0], dy = s[3] - s[1];
  const len = Math.hypot(dx, dy);
  dx /= len; dy /= len;
  // canonical direction (angle in [0,180))
  if (dx < -1e-9 || (Math.abs(dx) < 1e-9 && dy < 0)) { dx = -dx; dy = -dy; }
  const ang = Math.round((Math.atan2(dy, dx) * 180) / Math.PI) % 180;
  const nx = -dy, ny = dx;
  const c = nx * s[0] + ny * s[1];
  const t1 = dx * s[0] + dy * s[1], t2 = dx * s[2] + dy * s[3];
  return { i, len, dx, dy, nx, ny, c, a: Math.min(t1, t2), b: Math.max(t1, t2), ang };
});
const buckets = new Map();
for (const g of info) if (g.len >= MINLEN) { const k = (g.ang + 180) % 180; if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(g); }
for (const arr of buckets.values()) arr.sort((p, q) => p.c - q.c);
const pairs = [];
const isWall = new Uint8Array(segs.length);
const hist = {};
for (const [k, arr] of buckets) {
  const cand = [...arr, ...(buckets.get((k + 1) % 180) || []), ...(buckets.get((k + 179) % 180) || [])].sort((p, q) => p.c - q.c);
  for (const g of arr) {
    // binary search start
    let lo = 0, hi = cand.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cand[m].c < g.c + TMIN) lo = m + 1; else hi = m; }
    for (let m = lo; m < cand.length && cand[m].c <= g.c + TMAX; m++) {
      const h = cand[m];
      if (h.i === g.i) continue;
      // re-project h onto g's direction for robustness
      const ha = g.dx * segs[h.i][0] + g.dy * segs[h.i][1], hb = g.dx * segs[h.i][2] + g.dy * segs[h.i][3];
      const a = Math.max(g.a, Math.min(ha, hb)), b = Math.min(g.b, Math.max(ha, hb));
      const ov = b - a;
      if (ov < Math.max(0.5, 0.25 * Math.min(g.len, h.len))) continue;
      const off = h.c - g.c;
      hist[off.toFixed(2)] = (hist[off.toFixed(2)] || 0) + 1;
      isWall[g.i] = 1; isWall[h.i] = 1;
      // quad between the two lines over the overlap span
      const P = (t, c) => [g.dx * t + g.nx * c, g.dy * t + g.ny * c];
      pairs.push({ q: [P(a, g.c), P(b, g.c), P(b, h.c), P(a, h.c)], t: +off.toFixed(3) });
    }
  }
}
const topOff = Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 12);
console.log("wall pairs", pairs.length, "wall lines", isWall.reduce((a, b) => a + b, 0), "top offsets", JSON.stringify(topOff));

// ---------- doors from arcs ----------
const curves = (j.curves || []).filter((c) => c[8] === color && inCrop(c[0], c[1]) && inCrop(c[6], c[7])).map((c) => {
  const p = [F(c[0], c[1]), F(c[2], c[3]), F(c[4], c[5]), F(c[6], c[7])];
  return p;
});
const doorArcs = [];
for (const p of curves) {
  const [P0, P1, P2, P3] = p;
  const t0 = [P1[0] - P0[0], P1[1] - P0[1]], t3 = [P3[0] - P2[0], P3[1] - P2[1]];
  const n0 = [-t0[1], t0[0]], n3 = [-t3[1], t3[0]];
  const det = n0[0] * -n3[1] - n0[1] * -n3[0];
  if (Math.abs(det) < 1e-9) continue;
  const rx = P3[0] - P0[0], ry = P3[1] - P0[1];
  const u = (rx * -n3[1] - ry * -n3[0]) / det;
  const C = [P0[0] + n0[0] * u, P0[1] + n0[1] * u];
  const r0 = Math.hypot(P0[0] - C[0], P0[1] - C[1]), r3 = Math.hypot(P3[0] - C[0], P3[1] - C[1]);
  if (Math.abs(r0 - r3) > 0.12 * r0) continue;
  const a0 = Math.atan2(P0[1] - C[1], P0[0] - C[0]), a3 = Math.atan2(P3[1] - C[1], P3[0] - C[0]);
  let sw = Math.abs(a3 - a0); if (sw > Math.PI) sw = 2 * Math.PI - sw;
  const r = (r0 + r3) / 2;
  if (r < 1.6 || r > 5.5) continue;
  doorArcs.push({ C, r, a0, a3, sw });
}
// group arcs sharing hinge
const doors = [];
for (const d of doorArcs) {
  const g = doors.find((x) => Math.hypot(x.C[0] - d.C[0], x.C[1] - d.C[1]) < 0.35 && Math.abs(x.r - d.r) < 0.3);
  if (g) g.angles.push(d.a0, d.a3); else doors.push({ C: d.C, r: d.r, angles: [d.a0, d.a3] });
}
const closers = [];
for (const d of doors) {
  // extreme angles around the arc (choose pair with max separation <= 180deg)
  let best = null;
  for (const x of d.angles) for (const y of d.angles) {
    let sep = Math.abs(x - y); if (sep > Math.PI) sep = 2 * Math.PI - sep;
    if (!best || sep > best.sep) best = { x, y, sep };
  }
  if (!best || best.sep < (50 * Math.PI) / 180 || best.sep > (120 * Math.PI) / 180) continue;
  d.sweep = best.sep;
  for (const a of [best.x, best.y]) closers.push([d.C[0], d.C[1], d.C[0] + Math.cos(a) * d.r, d.C[1] + Math.sin(a) * d.r]);
}
console.log("curves", curves.length, "door arcs", doorArcs.length, "doors", doors.filter((d) => d.sweep).length, "closers", closers.length);

// ---------- raster ----------
const extra = opt.extra ? JSON.parse(fs.readFileSync(opt.extra, "utf8")) : { walls: [], cuts: [] };
let W0 = 0, H0 = 0, Wf = 0, Hf = 0;
for (const s of segs) { Wf = Math.max(Wf, s[0], s[2]); Hf = Math.max(Hf, s[1], s[3]); }
const PAD = 2; // ft
const W = Math.ceil((Wf + 2 * PAD) * RES), H = Math.ceil((Hf + 2 * PAD) * RES);
const grid = new Int32Array(W * H); // 0 empty, -1 wall, -2 exterior, >0 region id
const px = (x) => Math.round((x + PAD) * RES), py = (y) => Math.round((y + PAD) * RES);
function line(x0, y0, x1, y1, thick = 1) {
  const X0 = px(x0), Y0 = py(y0), X1 = px(x1), Y1 = py(y1);
  const n = Math.max(Math.abs(X1 - X0), Math.abs(Y1 - Y0), 1);
  for (let k = 0; k <= n; k++) {
    const X = Math.round(X0 + ((X1 - X0) * k) / n), Y = Math.round(Y0 + ((Y1 - Y0) * k) / n);
    for (let dy = -thick; dy <= thick; dy++) for (let dx = -thick; dx <= thick; dx++) {
      const xx = X + dx, yy = Y + dy;
      if (xx >= 0 && yy >= 0 && xx < W && yy < H) grid[yy * W + xx] = -1;
    }
  }
}
function fillQuad(q) {
  const P = q.map(([x, y]) => [px(x), py(y)]);
  const yMin = Math.max(0, Math.min(...P.map((p) => p[1]))), yMax = Math.min(H - 1, Math.max(...P.map((p) => p[1])));
  for (let y = yMin; y <= yMax; y++) {
    const xsI = [];
    for (let k = 0; k < P.length; k++) {
      const [ax, ay] = P[k], [bx, by] = P[(k + 1) % P.length];
      if ((ay <= y && by > y) || (by <= y && ay > y)) xsI.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
    }
    xsI.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xsI.length; k += 2) for (let x = Math.max(0, Math.floor(xsI[k])); x <= Math.min(W - 1, Math.ceil(xsI[k + 1])); x++) grid[y * W + x] = -1;
  }
}
for (const p of pairs) fillQuad(p.q);
segs.forEach((s, i) => { if (isWall[i]) line(s[0], s[1], s[2], s[3], 1); });
// optional: long axis-aligned single lines (casework backs, partitions, railings)
const SINGLES = Number(opt.singles || 0);
if (SINGLES > 0) info.forEach((g) => { if (!isWall[g.i] && g.len >= SINGLES && (g.ang % 90 <= 1 || g.ang % 90 >= 89)) { const s = segs[g.i]; line(s[0], s[1], s[2], s[3], 1); } });
// ---- bridge collinear gaps between wall lines (closes doorways / openings up to BRIDGE ft)
const BRIDGE = Number(opt.bridge || 6.5);
const bridges = [];
{
  const wl = info.filter((g) => isWall[g.i]);
  const groups = new Map();
  for (const g of wl) {
    const key = `${(g.ang + 180) % 180}|${Math.round(g.c / 0.2)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(g);
  }
  for (const arr of groups.values()) {
    arr.sort((p, q) => p.a - q.a);
    let cur = arr[0];
    for (let k = 1; k < arr.length; k++) {
      const nx = arr[k];
      const gap = nx.a - cur.b;
      if (gap > 0.05 && gap <= BRIDGE) {
        const P = (t) => [cur.dx * t + cur.nx * cur.c, cur.dy * t + cur.ny * cur.c];
        const A = P(cur.b), B = P(nx.a);
        bridges.push([A[0], A[1], B[0], B[1]]);
        line(A[0], A[1], B[0], B[1], 1);
      }
      if (nx.b > cur.b) cur = nx;
    }
  }
}
console.log("bridges", bridges.length);
for (const c of closers) line(c[0], c[1], c[2], c[3], 1);
for (const w of extra.walls || []) line(w[0], w[1], w[2], w[3], 1);
// exterior flood
const stack = [];
function flood(seedIdx, val) {
  stack.length = 0; stack.push(seedIdx); let n = 0;
  while (stack.length) {
    const k = stack.pop();
    if (grid[k] !== 0) continue;
    grid[k] = val; n++;
    const x = k % W, y = (k / W) | 0;
    if (x > 0) stack.push(k - 1); if (x < W - 1) stack.push(k + 1);
    if (y > 0) stack.push(k - W); if (y < H - 1) stack.push(k + W);
  }
  return n;
}
// ---- pass A: seal envelope using ALL drawn lines (windows, door arcs, frames) to find the true exterior
const gridB = grid.slice();
grid.fill(0);
const allSegs = j.segs.filter((s) => s[5] === color && inCrop(s[0], s[1]) && inCrop(s[2], s[3])).map((s) => { const a = F(s[0], s[1]), b = F(s[2], s[3]); return [a[0], a[1], b[0], b[1]]; });
for (const p of pairs) fillQuad(p.q);
for (const s of allSegs) line(s[0], s[1], s[2], s[3], Number(opt.thickA || 2));
for (const c of closers) line(c[0], c[1], c[2], c[3], 1);
for (const w of extra.walls || []) line(w[0], w[1], w[2], w[3], 1);
for (const w of extra.seal || []) line(w[0], w[1], w[2], w[3], 1);
// ---- auto-plug envelope leaks: widest (max-bottleneck) path from interior seeds to the border
const plugs = [];
const seeds = (opt.inside || "").split(";").filter(Boolean).map((t) => t.split(",").map(Number));
function clearance() {
  const d = new Int32Array(W * H).fill(-1);
  const q = new Int32Array(W * H); let qh = 0, qt = 0;
  for (let k = 0; k < W * H; k++) if (grid[k] === -1) { d[k] = 0; q[qt++] = k; }
  while (qh < qt) { const k = q[qh++]; const x = k % W, y = (k / W) | 0; const nd = d[k] + 1;
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const kk = yy * W + xx; if (d[kk] === -1) { d[kk] = nd; q[qt++] = kk; } } }
  return d;
}
function pathOut(seedK, d, c) {
  const par = new Int32Array(W * H).fill(-2); const q = new Int32Array(W * H); let qh = 0, qt = 0;
  if (d[seedK] < c) return null; par[seedK] = -1; q[qt++] = seedK;
  while (qh < qt) { const k = q[qh++]; const x = k % W, y = (k / W) | 0;
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { const path = []; let t = k; while (t !== -1) { path.push(t); t = par[t]; } return path.reverse(); }
    for (const kk of [k + 1, k - 1, k + W, k - W]) { if (kk < 0 || kk >= W * H || par[kk] !== -2 || d[kk] < c) continue; par[kk] = k; q[qt++] = kk; } }
  return null;
}
for (const sd of seeds) {
  for (let iter = 0; iter < 40; iter++) {
    const d = clearance();
    const seedK = py(sd[1]) * W + px(sd[0]);
    if (!pathOut(seedK, d, 1)) break;
    let lo = 1, hi = 60; // find max c with a path
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pathOut(seedK, d, m)) lo = m; else hi = m - 1; }
    const path = pathOut(seedK, d, lo);
    // reachable sets at threshold lo+1 from seed (R) and from border (B); bottleneck = path pixels in neither
    const reach = (starts, c) => { const m = new Uint8Array(W * H); const q = []; for (const k of starts) if (d[k] >= c) { m[k] = 1; q.push(k); }
      while (q.length) { const k = q.pop(); for (const kk of [k + 1, k - 1, k + W, k - W]) { if (kk < 0 || kk >= W * H || m[kk] || d[kk] < c) continue; m[kk] = 1; q.push(kk); } } return m; };
    const border = []; for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x); for (let y = 0; y < H; y++) border.push(y * W, y * W + W - 1);
    const Rm = reach([seedK], lo + 1), Bm = reach(border, lo + 1);
    const mid = path.filter((k) => !Rm[k] && !Bm[k]);
    const best = mid.length ? mid[(mid.length / 2) | 0] : path.reduce((a, k) => (d[k] < d[a] ? k : a), path[0]);
    const bx = best % W, by = (best / W) | 0, rad = Math.min(Math.round(3.5 * RES), Math.max(d[best] + 2, Math.ceil(mid.length / 2) + 2));
    for (let yy = by - rad; yy <= by + rad; yy++) for (let xx = bx - rad; xx <= bx + rad; xx++) if (xx >= 0 && yy >= 0 && xx < W && yy < H && (xx - bx) ** 2 + (yy - by) ** 2 <= rad * rad) grid[yy * W + xx] = -1;
    plugs.push([+(bx / RES - PAD).toFixed(2), +(by / RES - PAD).toFixed(2), +(rad / RES).toFixed(2)]);
  }
}
if (plugs.length) console.log("plugs", JSON.stringify(plugs));
for (let x = 0; x < W; x++) { flood(x, -2); flood((H - 1) * W + x, -2); }
for (let y = 0; y < H; y++) { flood(y * W, -2); flood(y * W + W - 1, -2); }
for (const sd of extra.outside || []) { const k = py(sd[1]) * W + px(sd[0]); flood(k, -2); }
const passA = grid.slice();
const ext = new Uint8Array(W * H);
for (let k = 0; k < W * H; k++) ext[k] = grid[k] === -2 ? 1 : 0;
// ---- pass B: rooms from wall pairs + door closers, exterior taken from pass A
grid.set(gridB);
for (let k = 0; k < W * H; k++) if (ext[k] && grid[k] === 0) grid[k] = -2;
// regions
const regions = [];
let id = 0;
for (let k = 0; k < W * H; k++) {
  if (grid[k] !== 0) continue;
  id++;
  const n = flood(k, id);
  regions.push({ id, n, seed: k });
}
const minArea = Number(opt.minArea || 6);
// moore-neighbour tracing
const NB = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
function trace(rid, startK) {
  const isIn = (x, y) => x >= 0 && y >= 0 && x < W && y < H && grid[y * W + x] === rid;
  const N8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const sx = startK % W, sy = (startK / W) | 0;
  let cx = sx, cy = sy, b = 4;
  const pts = [[sx, sy]];
  for (let guard = 0; guard < 2000000; guard++) {
    let found = false;
    for (let t = 1; t <= 8; t++) {
      const d = (b + t) % 8;
      const nx = cx + N8[d][0], ny = cy + N8[d][1];
      if (isIn(nx, ny)) {
        const pd = (b + t - 1) % 8;
        const bx = cx + N8[pd][0], by = cy + N8[pd][1];
        cx = nx; cy = ny;
        b = N8.findIndex(([ax, ay]) => cx + ax === bx && cy + ay === by);
        found = true; break;
      }
    }
    if (!found) break;
    if (cx === sx && cy === sy) break;
    pts.push([cx, cy]);
  }
  return pts;
}
function dp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    let md = -1, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const L2 = Math.hypot(bx - ax, by - ay) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L2;
      if (d > md) { md = d; mi = i; }
    }
    if (md > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function dpClosed(ring, eps) {
  if (ring.length < 4) return ring;
  let m = 0, md = -1;
  for (let i = 1; i < ring.length; i++) { const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]); if (d > md) { md = d; m = i; } }
  const a = dp(ring.slice(0, m + 1), eps), b = dp([...ring.slice(m), ring[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
const toFt = ([x, y]) => [+(x / RES - PAD).toFixed(2), +(y / RES - PAD).toFixed(2)];
const out = [];
for (const r of regions) {
  const area = r.n / (RES * RES);
  if (area < minArea) continue;
  let sumx = 0, sumy = 0, x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  // centroid & bbox by scanning (cheap enough)
  for (let k = 0; k < W * H; k++) if (grid[k] === r.id) { const x = k % W, y = (k / W) | 0; sumx += x; sumy += y; if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  const ring = trace(r.id, r.seed);
  // split ring into a closed polygon and simplify (DP on open chain, then close)
  const simp = dpClosed(ring, Number(opt.eps || 2.5)).map(toFt);
  out.push({
    id: r.id,
    area: +area.toFixed(1),
    c: toFt([sumx / r.n, sumy / r.n]),
    bb: [...toFt([x0, y0]), ...toFt([x1, y1])],
    poly: simp,
  });
}
out.sort((a, b) => b.area - a.area);
// floor outline = boundary of the largest non-exterior component
const saveGrid = grid.slice();
for (let k = 0; k < W * H; k++) grid[k] = saveGrid[k] === -2 ? -2 : 0;
let bestId = 0, bestN = 0, bestK = -1, cid = 500000;
for (let k = 0; k < W * H; k++) if (grid[k] === 0) { cid++; const n = flood(k, cid); if (n > bestN) { bestN = n; bestId = cid; bestK = k; } }
const outline = dpClosed(trace(bestId, bestK), Number(opt.epsOutline || 3)).map(toFt);
grid.set(saveGrid);
const result = {
  meta: { ptPerFt: S, origin: [ox, oy], res: RES, sizeFt: [+((maxX - minX) / S).toFixed(2), +((maxY - minY) / S).toFixed(2)] },
  outline,
  regions: out,
  walls: pairs.map((p) => ({ q: p.q.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]), t: p.t })),
  doors: doors.filter((d) => d.sweep).map((d) => ({ c: d.C.map((v) => +v.toFixed(2)), r: +d.r.toFixed(2) })),
  closers: closers.map((c) => c.map((v) => +v.toFixed(2))),
  bridges: bridges.map((c) => c.map((v) => +v.toFixed(2))),
  plugs,
  lines: segs.map((s) => s.map((v) => +v.toFixed(2))),
};
fs.writeFileSync(`${opt.out}.json`, JSON.stringify(result));
console.log("regions >= minArea:", out.length, "outline pts", outline.length, "-> written", `${opt.out}.json`);
console.log(out.slice(0, 80).map((r) => `#${r.id} ${r.area}ft2 c(${r.c}) bb(${r.bb.join(",")}) n=${r.poly.length}`).join("\n"));


function writePng(file, g, gridLines = true) {
  const zlib = globalThis.__zlib;
  const cr = opt.cropFt ? opt.cropFt.split(",").map(Number) : null; // x0,y0,x1,y1 ft
  const X0 = cr ? Math.max(0, px(cr[0])) : 0, X1 = cr ? Math.min(W, px(cr[2])) : W;
  const Y0 = cr ? Math.max(0, py(cr[1])) : 0, Y1 = cr ? Math.min(H, py(cr[3])) : H;
  const CW = X1 - X0;
  const colors = new Map();
  const rgb = (rid) => { if (!colors.has(rid)) { const h = (rid * 137.508) % 360; const c = (1 - Math.abs(2 * 0.72 - 1)) * 0.75, xh = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = 0.72 - c / 2; let r = 0, gg = 0, b = 0; if (h < 60) [r, gg, b] = [c, xh, 0]; else if (h < 120) [r, gg, b] = [xh, c, 0]; else if (h < 180) [r, gg, b] = [0, c, xh]; else if (h < 240) [r, gg, b] = [0, xh, c]; else if (h < 300) [r, gg, b] = [xh, 0, c]; else [r, gg, b] = [c, 0, xh]; colors.set(rid, [(r + m) * 255, (gg + m) * 255, (b + m) * 255].map(Math.round)); } return colors.get(rid); };
  const rows = [];
  for (let y = Y1 - 1; y >= Y0; y--) {
    const row = Buffer.alloc(1 + CW * 3); row[0] = 0;
    const fy = y / RES - PAD;
    for (let x = X0; x < X1; x++) {
      const v = g[y * W + x];
      let c = v === -1 ? [20, 20, 20] : v === -2 ? [255, 255, 255] : v === 0 ? [255, 0, 255] : rgb(v);
      const fx = x / RES - PAD;
      if (gridLines && v !== -1) {
        const onX = Math.abs(fx - Math.round(fx / 10) * 10) < 0.5 / RES, onY = Math.abs(fy - Math.round(fy / 10) * 10) < 0.5 / RES;
        const big = (onX && Math.round(fx) % 50 === 0) || (onY && Math.round(fy) % 50 === 0);
        if (onX || onY) c = big ? [0, 90, 255] : [120, 170, 255];
      }
      const xo = x - X0;
      row[1 + xo * 3] = c[0]; row[2 + xo * 3] = c[1]; row[3 + xo * 3] = c[2];
    }
    rows.push(row);
  }
  const raw = Buffer.concat(rows);
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (buf) => { let c = -1; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(CW, 0); ihdr.writeUInt32BE(Y1 - Y0, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
  console.log("png", file, CW, Y1 - Y0);
}
if (opt.png) writePng(opt.png, grid);
if (opt.pngA) writePng(opt.pngA, passA);
