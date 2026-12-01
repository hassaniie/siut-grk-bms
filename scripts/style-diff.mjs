#!/usr/bin/env node
// Compares two style snapshots (tests/style/<label>/, recorded at /ui/snapshot in a dev build).
//   npm run style:diff -- <before> <after>           every size and theme both labels have
//   npm run style:diff -- <before> <after> --all     list every change pattern, not the top 40 per file
// An element is compared when it sits at the same place in the tree with the same classes. Changes are grouped by
// class and property, so one styling change shows as one line however many elements it touches. Live values (a level,
// a forecast line appearing, an alarm clearing) also change styles: read them as such.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tests/style");
const [a, b] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const all = process.argv.includes("--all");
if (!a || !b) {
  console.error("usage: npm run style:diff -- <before label> <after label>");
  console.error(`labels: ${fs.existsSync(dir) ? fs.readdirSync(dir).join(", ") : "none yet (record one at /ui/snapshot)"}`);
  process.exit(2);
}
const read = (label, file) => JSON.parse(fs.readFileSync(path.join(dir, label, file), "utf8"));
const files = fs.readdirSync(path.join(dir, a)).filter((f) => fs.existsSync(path.join(dir, b, f)));
if (!files.length) {
  console.error(`no size and theme recorded in both ${a} and ${b}`);
  process.exit(2);
}
let changedTotal = 0;
for (const f of files) {
  const A = read(a, f), B = read(b, f);
  const groups = new Map();
  let compared = 0, changed = 0;
  for (const [route, rows] of Object.entries(A.routes)) {
    const other = new Map((B.routes[route] ?? []).map(([p, c, s]) => [p, [B.classes[c], B.styles[s]]]));
    for (const [p, c, s] of rows) {
      const o = other.get(p);
      const cls = A.classes[c];
      if (!o || o[0] !== cls) continue;
      compared++;
      if (o[1] === A.styles[s]) continue;
      const x = A.styles[s].split("|"), y = o[1].split("|");
      const diffs = A.props.map((prop, i) => (x[i] !== y[i] ? `${prop}: ${x[i]} → ${y[i]}` : null)).filter(Boolean);
      if (!diffs.length) continue;
      changed++;
      const key = `${cls.split(" ").slice(0, 6).join(" ")} :: ${diffs.join("; ")}`;
      const g = groups.get(key) ?? { n: 0, routes: new Set() };
      g.n++;
      g.routes.add(route);
      groups.set(key, g);
    }
  }
  changedTotal += changed;
  console.log(`\n${f.replace(".json", "")}: ${changed} of ${compared} elements changed, ${groups.size} patterns`);
  const list = [...groups].sort((p, q) => q[1].n - p[1].n);
  for (const [k, g] of all ? list : list.slice(0, 40)) console.log(`  ${g.n}× [${[...g.routes].slice(0, 2).join(" ")}${g.routes.size > 2 ? ` +${g.routes.size - 2}` : ""}] ${k}`);
  if (!all && list.length > 40) console.log(`  … ${list.length - 40} more (--all)`);
}
process.exit(changedTotal ? 1 : 0);
