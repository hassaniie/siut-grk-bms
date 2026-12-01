#!/usr/bin/env node
// Design-system lint: the rules in docs/HMI-STYLE.md §9 that a script can check, over apps/hmi/src.
// Rules the code meets today fail on any new violation. Known debt, when there is any, is a ratchet: scripts/ds-baseline.json records today's count per file, a file may go down but never
// up, and `--update` rewrites the baseline after the debt shrinks.
//   npm run lint:ds              the check
//   npm run lint:ds -- --update  record the current ratchet counts (only lower them)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = process.env.DS_SRC ?? path.resolve(here, "../apps/hmi/src"); // DS_SRC: check another copy (the lint's own test)
const baselineFile = path.join(here, "ds-baseline.json");
const files = [];
(function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|css)$/.test(f)) files.push(p);
  }
})(src);
const rel = (p) => path.relative(src, p);
const isTsx = (p) => /\.tsx?$/.test(p);
const inUi = (p) => rel(p).startsWith("ui/");
const isGallery = (p) => rel(p).startsWith("app/ui/");
const isScene = (p) => rel(p).startsWith("scene/") || rel(p).startsWith("systems/ahu3d/");

/** string literals on lines that build class names (className, cx(…), bodyClass …) */
const classLiterals = (line) => (/className|cx\(|Class=|bodyClass|Class:/.test(line) ? line.match(/"[^"\n]*"|'[^'\n]*'|`[^`\n]*`/g) ?? [] : []).map((l) => l.replace(/\$\{[^}]*\}/g, " "));
const ALLOWED_ARBITRARY = /^(?:grid-cols|grid-rows)-\[.+\]$|^(?:min-|max-)?[wh]-\[max\((?:[\d.]+rem,\s*[\d.]+px|[\d.]+px,\s*[\d.]+rem)\)\]$|^h-\[100dvh\]$/;

const TYPE_TOKENS = new Set(["leading", "tracking"].flatMap((k) => JSON.parse(fs.readFileSync(path.resolve(here, "../apps/hmi/src/styles/tokens.json"), "utf8"))[k].tokens.map((t) => t.name)));
/** hard rules: [id, applies to file?, per line → messages] */
const RULES = [
  ["important", isTsx, (line) => classLiterals(line).flatMap((l) => [...l.matchAll(/(?:^["'`]|\s)!([a-z@[][\w:./\-[\]%()]*)/g)].map((m) => `\`!${m[1]}\`: a utility overrides a component without ! (both are layered)`))],
  ["raw-opacity", isTsx, (line) => classLiterals(line).flatMap((l) => [...l.matchAll(/(?:^["'`]|\s)(?:[\w-]+:)*opacity-(\d+)\b/g)].filter((m) => m[1] !== "0" && m[1] !== "100").map((m) => `\`opacity-${m[1]}\`: use opacity-disabled / opacity-stale, or text-ink-3 for quieter text`))],
  ["palette-colour", isTsx, (line) => classLiterals(line).flatMap((l) => [...l.matchAll(/\b(?:text|bg|border|ring|fill|stroke|outline)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b/g)].map((m) => `\`${m[0]}\`: Tailwind palette colour; use a token (text-p2-text, bg-panel-2 …)`))],
  ["arbitrary", (p) => isTsx(p) && !isGallery(p), (line) => classLiterals(line).flatMap((l) => [...l.matchAll(/(?:^["'`]|\s)(?:[\w-]+:)*([a-z][\w-]*-\[[^\]\s]+\])/g)].filter((m) => !ALLOWED_ARBITRARY.test(m[1])).map((m) => `\`${m[1]}\`: arbitrary value; only grid templates, [max(rem,px)] floors and h-[100dvh] are allowed`))],
  ["native-input", (p) => isTsx(p) && !inUi(p) && !rel(p).startsWith("app/login/"), (line) => [...line.matchAll(/<(input|select|textarea)\b/g)].map((m) => `<${m[1]}>: use the @/ui inputs (TextField, Select, Slider, Checkbox …)`)],
  ["row-rem", (p) => isTsx(p) && !inUi(p) && !rel(p).endsWith("systems/kit.tsx"), (line) => (/<(?:DataTable|PagedTable)\b[^>]*\browRem=/.test(line) ? ["rowRem: table rows are row-h tall everywhere (dense makes the text smaller)"] : [])],
  // leading-* and tracking-* are the tokens only (tokens.json leading, tracking): any other step generates no CSS at all
  ["leading-tracking", isTsx, (line) => classLiterals(line).flatMap((l) => [...l.matchAll(/(?:^["'`]|\s)(?:[\w@-]+:)*((?:leading|tracking)-[a-z0-9]+)\b/g)].filter((m) => !TYPE_TOKENS.has(m[1])).map((m) => `\`${m[1]}\`: not a token; use ${[...TYPE_TOKENS].join(", ")}`))],
  // colours are tokens (scene-* for the 3D view); scene/physical.ts holds the renderer's light and shading constants
  ["hex-colour", (p) => isTsx(p) && !rel(p).startsWith("styles/") && rel(p) !== "scene/physical.ts", (line) => (/^\s*(\/\/|\*)/.test(line) ? [] : (line.match(/#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?(?:[0-9a-fA-F]{2})?\b(?![\w-])/g) ?? []).map((h) => `\`${h}\`: a colour literal; use a token (a scene-* one in the 3D view, through PALETTES)`))],
  // components come from "@/ui", never from a file inside it (or a wrapper of it); EChart and BrandMark stay out of the
  // index so the chart library loads only where a chart is drawn
  ["ui-import", (p) => isTsx(p) && !inUi(p), (line) => [...line.matchAll(/from "@\/ui\/([\w-]+)"/g)].filter((m) => !["EChart", "BrandMark"].includes(m[1])).map((m) => `import from "@/ui/${m[1]}": import components from "@/ui"`)],
  ["title-attr", (p) => isTsx(p) && !isScene(p), (line) => (/<[a-z][\w.]*\b[^>]*\stitle=["{]/.test(line) && !/<(svg|iframe|abbr)\b/.test(line) ? ["title attribute: use Tooltip, or hint / reason on a Button"] : [])],
];
/** ratchet rules: counted per file, may only go down */
const RATCHET = [
];

const problems = [];
const counts = {};
for (const f of files) {
  const lines = fs.readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (line.includes("lint-ds-ignore")) return;
    for (const [id, applies, check] of RULES) if (applies(f)) for (const msg of check(line)) problems.push(`${rel(f)}:${i + 1}  [${id}] ${msg}`);
    for (const [id, applies, check] of RATCHET) if (applies(f)) { const n = check(line).length; if (n) ((counts[id] ??= {})[rel(f)] = (counts[id][rel(f)] ?? 0) + n); }
  });
}

// unlayered CSS outranks every Tailwind utility: the stylesheets keep their rules inside @layer (base, components)
for (const f of files.filter((p) => /(app\/globals|ui\/components)\.css$/.test(p))) {
  const css = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  let depth = 0, inLayer = 0, i = 0;
  const lineOf = (pos) => css.slice(0, pos).split("\n").length;
  while (i < css.length) {
    const open = css.indexOf("{", i), close = css.indexOf("}", i);
    if (open === -1 && close === -1) break;
    if (open !== -1 && (close === -1 || open < close)) {
      const head = css.slice(css.lastIndexOf("}", open) + 1 > css.lastIndexOf(";", open) + 1 ? css.lastIndexOf("}", open) + 1 : css.lastIndexOf(";", open) + 1, open).trim();
      if (depth === 0) {
        if (/^@layer\b/.test(head)) inLayer = 1;
        else if (!/^(@theme|@utility|@keyframes|@custom-variant|@font-face|@property)\b/.test(head) && !/^(:root|\[data-theme[^\]]*\])(\s*,\s*(:root|\[data-theme[^\]]*\]))*$/.test(head)) {
          problems.push(`${rel(f)}:${lineOf(open)}  [unlayered] \`${head.split("\n").pop().slice(0, 60)}\` sits outside @layer, so it would beat every utility; put it in @layer base or components`);
        }
      }
      depth++;
      i = open + 1;
    } else {
      depth--;
      if (depth === 0) inLayer = 0;
      i = close + 1;
    }
  }
}

let baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : {};
if (process.argv.includes("--update")) {
  const next = {};
  for (const [id] of RATCHET) next[id] = Object.fromEntries(Object.entries(counts[id] ?? {}).sort());
  fs.writeFileSync(baselineFile, JSON.stringify(next, null, 2) + "\n");
  baseline = next;
  console.log(`ds-baseline.json: ${RATCHET.map(([id]) => `${id} ${Object.values(next[id]).reduce((a, b) => a + b, 0)}`).join(", ")}`);
}
const lower = [];
for (const [id] of RATCHET) {
  for (const [file, n] of Object.entries(counts[id] ?? {})) {
    const max = baseline[id]?.[file] ?? 0;
    if (n > max) problems.push(`${file}  [${id}] ${n} found, the baseline allows ${max}: move the new ones to tokens`);
    else if (n < max) lower.push(`${file} ${id} ${max} → ${n}`);
  }
}
if (problems.length) {
  console.error(`Design system: ${problems.length} problem${problems.length > 1 ? "s" : ""}`);
  for (const p of problems) console.error("  " + p);
  process.exit(1);
}
const total = (id) => Object.values(counts[id] ?? {}).reduce((a, b) => a + b, 0);
console.log(`Design system: no violations${RATCHET.length ? ` (debt: ${RATCHET.map(([id]) => `${id} ${total(id)}`).join(", ")})` : ", no known debt"}${lower.length ? `; lower the baseline with --update: ${lower.join("; ")}` : ""}`);
