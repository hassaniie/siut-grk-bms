// Export digitised wall quads (from out/{gf,ff,rf}.json) into packages/shared/src/config/walls.json.
// Quads inside rooms (furniture/casework/equipment outlines) are split off as "fixtures".
// usage: node tools/digitize/export-walls.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const building = JSON.parse(fs.readFileSync(path.join(root, "packages/shared/src/config/building.json"), "utf8"));

const pip = (pt, poly) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const distSeg = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};
const roomPoly = (r) => r.poly || [[r.rect[0], r.rect[1]], [r.rect[2], r.rect[1]], [r.rect[2], r.rect[3]], [r.rect[0], r.rect[3]]];
const deepInside = (pt, poly, margin) => {
  if (!pip(pt, poly)) return false;
  for (let i = 0; i < poly.length; i++) if (distSeg(pt, poly[i], poly[(i + 1) % poly.length]) < margin) return false;
  return true;
};
const nearPoly = (pt, poly, margin) => pip(pt, poly) || poly.some((p, i) => distSeg(pt, p, poly[(i + 1) % poly.length]) < margin);

const out = {};
for (const f of building.floors) {
  const file = path.join(here, "out", `${f.id.toLowerCase()}.json`);
  const dj = JSON.parse(fs.readFileSync(file, "utf8"));
  const rooms = f.rooms.map(roomPoly);
  const extra = [];
  if (f.penthouse) extra.push(f.penthouse);
  if (f.stairHead) extra.push(f.stairHead);
  const walls = [], fixtures = [];
  for (const w of dj.walls) {
    const q = w.q;
    const c = [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
    const len = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
    if (len < 0.25) continue;
    if (!nearPoly(c, f.outline, 1.5)) continue;
    const flat = q.flat().map((v) => +v.toFixed(2));
    // roof: only keep parapet + penthouse/stair-head walls (solar racks are on another layer already)
    const inRoom = rooms.some((p) => deepInside(c, p, 1.0));
    if (inRoom) fixtures.push(flat); else walls.push(flat);
  }
  out[f.id] = { walls, fixtures };
  console.log(f.id, "walls", walls.length, "fixtures", fixtures.length);
}
fs.writeFileSync(path.join(root, "packages/shared/src/config/walls.json"), JSON.stringify(out));
console.log("wrote walls.json", (fs.statSync(path.join(root, "packages/shared/src/config/walls.json")).size / 1024).toFixed(0), "KB");
