#!/usr/bin/env node
// Contrast check (WCAG 2.2 AA) on the design tokens, both themes. Fails when a pair the screens use is under its minimum,
// so a token change that breaks legibility is caught before it ships.
//   text   4.5:1  every text token on every plain surface (bg, bg-2, panel, panel-2, panel-3);
//                 neutral and accent text (ink, ink-2, ink-3, accent-text) also on every tint;
//                 a status's own text on its own tint (p2-text on p2-soft, fault-text on fault-soft)
//   fills  3:1    priority and mode fills, control borders and priority lines on every plain surface
//   filled 4.5:1  the text of a filled control on its fill (pressed and primary buttons, a pressed filter chip)
// A tint (*-soft) is measured composited over what it lies on: a tinted tile, row or chip replaces its own fill, so its
// tint lies on the card (panel); the alarm banner's priority tint lies on the screen (bg).
// Not checked: `light` (the lit-room wash and window glow, a supplementary hue: the dimming level is always shown as a
// number) and the 3D scene-* colours.
//   npm run lint:contrast              the check
//   npm run lint:contrast -- --table   every pair, lowest margin first
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../apps/hmi/src/styles/tokens.json");
const byName = Object.fromEntries(JSON.parse(fs.readFileSync(file, "utf8")).color.tokens.map((t) => [t.name, t.value]));

const TEXT = ["ink", "ink-2", "ink-3", "accent-text", "p1-text", "p2-text", "p3-text", "p4-text", "fault-text", "cool-text", "heat-text", "dry-text", "water-text", "warm-text"];
const NEUTRAL_TEXT = ["ink", "ink-2", "ink-3", "accent-text"];
const FILLS = ["p1", "p2", "p3", "p4", "fault", "accent", "cool", "heat", "water", "ok", "ctl-border", "p1-line", "p2-line", "p3-line", "p4-line"];
const SURFACES = ["bg", "bg-2", "panel", "panel-2", "panel-3"];
const TINTS = ["accent-soft", "p1-soft", "p2-soft", "p3-soft", "p4-soft", "fault-soft"];
const BANNER_TINTS = ["p1-soft", "p2-soft", "p3-soft", "p4-soft"];
const FILLED = [["accent-ink", "accent"], ["ink-inv", "ink"]];

function resolve(name, theme, depth = 0) {
  let v = byName[name];
  if (v && typeof v === "object") v = v[theme];
  if (typeof v === "string" && v.startsWith("{") && depth < 10) return resolve(v.slice(1, -1), theme, depth + 1);
  if (typeof v !== "string") throw new Error(`token ${name} has no ${theme} value`);
  return v;
}
function rgba(s) {
  let m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s.trim());
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(m[2] ? parseInt(m[2], 16) / 255 : 1);
  m = /rgba?\(([^)]+)\)/.exec(s);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  }
  throw new Error(`can't read colour ${s}`);
}
const over = (top, base) => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const lum = (c) => {
  const f = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a, b) => {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const rows = [];
for (const theme of ["dark", "light"]) {
  const col = (n) => rgba(resolve(n, theme));
  const add = (fg, ground, gc, min) => rows.push({ theme, fg, ground, ratio: ratio(col(fg), gc), min });
  for (const s of SURFACES) {
    for (const t of TEXT) add(t, s, col(s), 4.5);
    for (const f of FILLS) add(f, s, col(s), 3);
  }
  for (const tint of TINTS) {
    const ground = over(col(tint), col("panel"));
    const own = tint === "accent-soft" ? [] : [tint.replace("-soft", "-text")];
    for (const t of [...NEUTRAL_TEXT, ...own]) add(t, `${tint} on panel`, ground, 4.5);
  }
  for (const [t, fill] of FILLED) add(t, `${fill} (filled control)`, col(fill), 4.5);
  for (const tint of BANNER_TINTS) {
    const ground = over(col(tint), col("bg"));
    for (const t of [...NEUTRAL_TEXT, tint.replace("-soft", "-text")]) add(t, `${tint} on bg (banner)`, ground, 4.5);
  }
}
const fails = rows.filter((r) => r.ratio < r.min);
if (process.argv.includes("--table")) {
  for (const r of [...rows].sort((a, b) => a.ratio / a.min - b.ratio / b.min)) console.log(`${r.theme.padEnd(5)} ${r.fg.padEnd(12)} on ${r.ground.padEnd(24)} ${r.ratio.toFixed(2)} (min ${r.min})`);
}
if (fails.length) {
  console.error(`Contrast: ${fails.length} token pair${fails.length > 1 ? "s" : ""} under the WCAG AA minimum`);
  for (const r of fails) console.error(`  ${r.theme} ${r.fg} on ${r.ground}: ${r.ratio.toFixed(2)}:1, needs ${r.min}:1`);
  process.exit(1);
}
console.log(`Contrast: all ${rows.length} token pairs meet WCAG AA in both themes`);
