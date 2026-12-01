"use client";
// Visual-regression capture (design-system phase 5). Each screen loads in a hidden frame of the exact size, theme and
// density; once it has settled, the computed style of every element that has a class (and every control) is recorded.
// Elements are keyed by their position in the tree, so the same screen can be compared run to run with
// `npm run style:diff -- <before> <after>`. Styles are stored once in a table and referenced by number, so a size and
// theme stays around a megabyte. Live values change between runs: style:diff groups changes so those are easy to tell
// apart from a styling change.
import { useState } from "react";
import { SYSTEMS } from "@bms/shared";
import { WORKSPACES } from "@/systems/workspaces";
import { Button, Checkbox, Progress, TextField } from "@/ui";

export const SIZES = [
  { name: "1920x1080", w: 1920, h: 1080, density: "compact" },
  { name: "1440x900", w: 1440, h: 900, density: "compact" },
  { name: "1366x768", w: 1366, h: 768, density: "compact" },
  { name: "1180x820", w: 1180, h: 820, density: "comfortable" },
  { name: "820x1180", w: 820, h: 1180, density: "comfortable" },
] as const;
const THEMES = ["dark", "light"] as const;
export const PROPS = ["color", "backgroundColor", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textTransform", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginLeft", "borderTopColor", "borderTopWidth", "borderTopLeftRadius", "display", "opacity", "justifyContent", "alignItems", "gap", "minHeight", "minWidth", "maxWidth", "flexGrow", "textAlign", "whiteSpace", "cursor", "outlineStyle", "outlineWidth", "outlineColor", "boxShadow", "position", "overflow", "height"] as const;

/** every screen: the systems (whole building and a floor), their workspaces, the tools and the gallery */
function routes(): string[] {
  const sys = SYSTEMS.map((s) => s.id);
  const ws = Object.entries(WORKSPACES).flatMap(([group, list]) => list.map((w) => (group === "tool" ? `/?tool=${w.id.slice(5)}` : `/?sys=${group}&ws=${w.id}`)));
  return ["/?sys=overview", ...sys.map((s) => `/?sys=${s}`), ...sys.map((s) => `/?sys=${s}&floor=GF`), ...ws, "/ui"];
}

interface Capture {
  props: readonly string[];
  styles: string[];
  classes: string[];
  /** route → [tree path, class index, style index][] */
  routes: Record<string, [string, number, number][]>;
}

function capture(doc: Document, win: Window, into: Capture, sIndex: Map<string, number>, cIndex: Map<string, number>): [string, number, number][] {
  const out: [string, number, number][] = [];
  const id = (m: Map<string, number>, list: string[], v: string) => {
    let i = m.get(v);
    if (i === undefined) m.set(v, (i = list.push(v) - 1));
    return i;
  };
  const walk = (el: Element, path: string) => {
    Array.from(el.children).forEach((c, i) => {
      const p = `${path}/${c.tagName.toLowerCase()}${i}`;
      const cls = c.getAttribute("class") ?? "";
      if (cls || /^(BUTTON|INPUT|SELECT|TEXTAREA|A|H1|H2)$/.test(c.tagName)) {
        const cs = win.getComputedStyle(c);
        out.push([p, id(cIndex, into.classes, cls.slice(0, 200)), id(sIndex, into.styles, PROPS.map((k) => cs[k]).join("|"))]);
      }
      if (c.tagName !== "svg" && c.tagName !== "CANVAS") walk(c, p);
    });
  };
  walk(doc.body, "");
  return out;
}

export default function StyleSnapshot() {
  const [label, setLabel] = useState(() => `baseline-${new Date().toISOString().slice(0, 10)}`);
  const [sizes, setSizes] = useState<string[]>(SIZES.map((s) => s.name));
  const [themes, setThemes] = useState<string[]>([...THEMES]);
  const [state, setState] = useState<{ running: boolean; done: number; total: number; now: string; log: string[] }>({ running: false, done: 0, total: 0, now: "", log: [] });
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const run = async () => {
    const rs = routes();
    const jobs = SIZES.filter((s) => sizes.includes(s.name)).flatMap((s) => THEMES.filter((t) => themes.includes(t)).map((t) => ({ s, t })));
    const keep = { theme: localStorage.getItem("bms.theme"), density: localStorage.getItem("bms.density") };
    const log: string[] = [];
    setState({ running: true, done: 0, total: jobs.length * rs.length, now: "", log });
    let done = 0;
    try {
      for (const { s, t } of jobs) {
        // the frames read theme and density from storage as they load (the head script in layout.tsx)
        localStorage.setItem("bms.theme", t);
        localStorage.setItem("bms.density", s.density);
        const cap: Capture = { props: PROPS, styles: [], classes: [], routes: {} };
        const sIndex = new Map<string, number>(), cIndex = new Map<string, number>();
        for (const r of rs) {
          setState((x) => ({ ...x, now: `${t} ${s.name} ${r}` }));
          const f = document.createElement("iframe");
          f.style.cssText = `position:fixed;left:-${s.w + 100}px;top:0;width:${s.w}px;height:${s.h}px;border:0`;
          f.src = r;
          document.body.appendChild(f);
          await new Promise((res) => (f.onload = res));
          await new Promise((res) => setTimeout(res, 4000));
          try {
            cap.routes[r] = capture(f.contentDocument!, f.contentWindow!, cap, sIndex, cIndex);
          } catch (e) {
            log.push(`${t} ${s.name} ${r}: ${String(e)}`);
          }
          f.src = "about:blank";
          await new Promise((res) => setTimeout(res, 300));
          f.remove();
          setState((x) => ({ ...x, done: ++done }));
        }
        const res = await fetch("/ui/snapshot/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label, name: `${t}-${s.name}`, data: cap }) });
        log.push(res.ok ? `${t} ${s.name}: ${((await res.json()) as { saved: string; bytes: number }).saved}` : `${t} ${s.name}: save failed (${res.status})`);
        setState((x) => ({ ...x, log: [...log] }));
      }
    } finally {
      for (const [k, v] of [["bms.theme", keep.theme], ["bms.density", keep.density]] as const) {
        if (v === null) localStorage.removeItem(k);
        else localStorage.setItem(k, v);
      }
      setState((x) => ({ ...x, running: false, now: "" }));
    }
  };

  const total = routes().length;
  return (
    <main className="h-full overflow-auto bg-bg p-6 text-ink">
      <div className="panel mx-auto flex max-w-2xl flex-col gap-4 p-4">
        <h1 className="text-lg font-medium">Style snapshot</h1>
        <p className="text-sm text-ink-2">
          Records the computed styles of all {total} screens at each chosen size and theme into <span className="num">tests/style/{label}/</span>. Compare two
          labels with <span className="num">npm run style:diff -- before after</span>. Keep this tab in front while it runs (a hidden tab is throttled):
          about 5 s a screen, so {total} × {sizes.length * themes.length} screens take some {Math.round((total * sizes.length * themes.length * 5) / 60)} min.
        </p>
        <TextField label="Label (folder name)" value={label} onChange={setLabel} disabled={state.running} />
        <fieldset className="flex flex-wrap gap-4" disabled={state.running}>
          <legend className="micro mb-1">Sizes</legend>
          {SIZES.map((s) => <Checkbox key={s.name} label={`${s.name} · ${s.density}`} checked={sizes.includes(s.name)} onChange={() => toggle(sizes, setSizes, s.name)} />)}
        </fieldset>
        <fieldset className="flex flex-wrap gap-4" disabled={state.running}>
          <legend className="micro mb-1">Themes</legend>
          {THEMES.map((t) => <Checkbox key={t} label={t} checked={themes.includes(t)} onChange={() => toggle(themes, setThemes, t)} />)}
        </fieldset>
        <div className="flex items-center gap-3">
          <Button variant="primary" loading={state.running} disabled={!/^[\w.-]{1,64}$/.test(label) || !sizes.length || !themes.length} onClick={run}>
            Record
          </Button>
          {state.total > 0 && <span className="num text-sm text-ink-2">{state.done} / {state.total}</span>}
        </div>
        {state.total > 0 && <Progress value={(state.done / state.total) * 100} label="Screens recorded" />}
        {state.now && <div className="num truncate text-xs text-ink-3" role="status">{state.now}</div>}
        {state.log.length > 0 && <ul className="num space-y-1 text-xs text-ink-2">{state.log.map((l) => <li key={l}>{l}</li>)}</ul>}
      </div>
    </main>
  );
}
