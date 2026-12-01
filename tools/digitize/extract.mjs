// Extract vector line segments (with width/colour) from a PDF page using pdf.js operator lists.
// usage: node extract.mjs <pdf> <page1based> <out.json>
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import fs from "node:fs";

const [, , file, pageNo = "1", out = "out.json"] = process.argv;
const data = new Uint8Array(fs.readFileSync(file));
const doc = await pdfjs.getDocument({ data, disableFontFace: true }).promise;
const page = await doc.getPage(Number(pageNo));
const ops = await page.getOperatorList();
const OPS = pdfjs.OPS;

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
let st = { ctm: [1, 0, 0, 1, 0, 0], lw: 1, sc: "#000000", fc: "#000000" };
const stack = [];
const segs = []; // [x1,y1,x2,y2,lw,color,kind] kind: 0 line,1 curve-chord
const fills = []; // {pts:[[x,y]...], color}
const curves = []; // [x0,y0,x1,y1,x2,y2,x3,y3,color]
const colorOf = (a) => {
  if (typeof a[0] === "string") return a[0];
  if (a.length >= 3) return "#" + [a[0], a[1], a[2]].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  return String(a);
};
const tp = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

for (let i = 0; i < ops.fnArray.length; i++) {
  const fn = ops.fnArray[i];
  const a = ops.argsArray[i];
  switch (fn) {
    case OPS.save:
      stack.push({ ...st, ctm: [...st.ctm] });
      break;
    case OPS.restore:
      st = stack.pop() || st;
      break;
    case OPS.transform:
      st.ctm = mul(st.ctm, a);
      break;
    case OPS.setLineWidth:
      st.lw = a[0];
      break;
    case OPS.setStrokeRGBColor:
      st.sc = colorOf(a);
      break;
    case OPS.setFillRGBColor:
      st.fc = colorOf(a);
      break;
    case OPS.constructPath: {
      const pathOp = a[0];
      const d = a[1][0];
      if (!d) break;
      const isStroke = [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(pathOp);
      const isFill = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(pathOp);
      if (!isStroke && !isFill) break;
      const lw = st.lw * scaleOf(st.ctm);
      let cur = null, start = null;
      const poly = [];
      let k = 0;
      while (k < d.length) {
        const c = d[k++];
        if (c === 0) {
          cur = tp(st.ctm, d[k], d[k + 1]); k += 2; start = cur; poly.push(cur);
        } else if (c === 1) {
          const p = tp(st.ctm, d[k], d[k + 1]); k += 2;
          if (isStroke && cur) segs.push([cur[0], cur[1], p[0], p[1], lw, st.sc, 0]);
          cur = p; poly.push(p);
        } else if (c === 2) {
          const p1 = tp(st.ctm, d[k], d[k + 1]), p2 = tp(st.ctm, d[k + 2], d[k + 3]), p3 = tp(st.ctm, d[k + 4], d[k + 5]); k += 6;
          // flatten cubic into 6 chords
          if (cur && isStroke) curves.push([cur[0], cur[1], p1[0], p1[1], p2[0], p2[1], p3[0], p3[1], st.sc].map((v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
          if (cur) {
            let prev = cur;
            for (let t = 1; t <= 6; t++) {
              const u = t / 6, v = 1 - u;
              const x = v * v * v * cur[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0];
              const y = v * v * v * cur[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1];
              if (isStroke) segs.push([prev[0], prev[1], x, y, lw, st.sc, 1]);
              prev = [x, y]; poly.push(prev);
            }
          }
          cur = p3;
        } else if (c === 3) {
          const p1 = tp(st.ctm, d[k], d[k + 1]), p2 = tp(st.ctm, d[k + 2], d[k + 3]); k += 4;
          if (isStroke && cur) segs.push([cur[0], cur[1], p2[0], p2[1], lw, st.sc, 1]);
          cur = p2; poly.push(p2);
        } else if (c === 4) {
          if (isStroke && cur && start) segs.push([cur[0], cur[1], start[0], start[1], lw, st.sc, 0]);
          cur = start;
        } else {
          break;
        }
      }
      if (isFill && poly.length > 2) fills.push({ pts: poly, color: st.fc });
      break;
    }
  }
}

// stats
const byW = {}, byC = {};
for (const s of segs) {
  const w = s[4].toFixed(2);
  byW[w] = (byW[w] || 0) + 1;
  byC[s[5]] = (byC[s[5]] || 0) + 1;
}
const view = page.view;
fs.writeFileSync(out, JSON.stringify({ view, segs: segs.map((s) => [+s[0].toFixed(2), +s[1].toFixed(2), +s[2].toFixed(2), +s[3].toFixed(2), +s[4].toFixed(3), s[5], s[6]]), fills, curves }));
console.log("segments", segs.length, "fills", fills.length, "view", view);
console.log("widths", Object.entries(byW).sort((a, b) => b[1] - a[1]).slice(0, 15));
console.log("colors", Object.entries(byC).sort((a, b) => b[1] - a[1]).slice(0, 15));
console.log("fillColors", Object.entries(fills.reduce((m, f) => ((m[f.color] = (m[f.color] || 0) + 1), m), {})).slice(0, 10));
