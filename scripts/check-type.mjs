#!/usr/bin/env node
// Type-scale check (D1): the HMI uses the scale's tokens only, so text never drops below 11 px on a laptop.
//   classes: text-2xs · text-xs · text-sm · text-base · text-lg · text-display-sm/-/lg/xl
//   CSS and inline styles: var(--fs-2xs) … var(--fs-lg)
// Flags one-off sizes (text-[0.625rem], fontSize: "0.6875rem", font-size: 0.75rem) and pixel sizes under 11 px
// (charts and canvases take pixels). A line ending in a "lint-type-ignore" comment is skipped (print layouts).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../apps/hmi/src");
const problems = [];
const rules = {
  ts: [
    [/!?text-\[[0-9.]+(?:rem|px|em)\]/g, () => "one-off font-size class; use text-2xs … text-lg or text-display-*"],
    [/fontSize:\s*"[0-9.]+(?:rem|px|em)"/g, () => "one-off inline font size; use var(--fs-*)"],
    [/fontSize:\s*([0-9]+(?:\.[0-9]+)?)\b(?![.\w])/g, (m) => (Number(m[1]) < 11 ? `${m[1]} px is under the 11 px floor` : null)],
  ],
  css: [
    [/font-size:\s*([0-9]*\.?[0-9]+)rem/g, (m) => (Number(m[1]) < 1.125 ? `${m[1]}rem can drop under 11 px; use var(--fs-*)` : null)],
    [/font-size:\s*([0-9]*\.?[0-9]+)px/g, (m) => (Number(m[1]) < 11 ? `${m[1]} px is under the 11 px floor` : null)],
  ],
};
function check(file) {
  const kind = file.endsWith(".css") ? "css" : "ts";
  fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    if (line.includes("lint-type-ignore")) return;
    for (const [re, why] of rules[kind]) {
      for (const m of line.matchAll(re)) {
        const msg = why(m);
        if (msg) problems.push(`${path.relative(process.cwd(), file)}:${i + 1}  ${m[0]}  — ${msg}`);
      }
    }
  });
}
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(tsx?|css)$/.test(e.name)) check(p);
  }
})(root);
if (problems.length) {
  console.error(`Type scale: ${problems.length} one-off font size${problems.length > 1 ? "s" : ""}\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("Type scale: every font size uses the scale's tokens");
