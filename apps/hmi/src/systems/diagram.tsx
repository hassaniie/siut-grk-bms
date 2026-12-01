"use client";
// Diagrams that stay legible (X1). A single-line diagram or a P&ID is drawn in its own units and scaled into its
// frame, so on a laptop or a tablet every label shrinks with it. The frame measures the scale it draws at and:
// - keeps every label at 11 px or more (`DText` grows a label in diagram units when the scale is small);
// - asks for the width first: when the docked context panel would leave it too small to read, the panel steps
//   aside into its drawer (laptops), and comes back when the window grows or the diagram closes;
// - opens zoomed in, never below the scale its labels were laid out for, so grown labels do not collide (the
//   operator pans for the rest), and fits the whole diagram whenever there is room;
// - hides secondary annotations (ratings, notes, the legend) while the operator looks at the whole diagram at a
//   smaller scale; they come back when zoomed in;
// - zooms with the wheel or a pinch (around the pointer) or the +/− buttons, pans by dragging or with the arrow keys
//   when part of it is out of view, and fits the whole diagram with 0 or the fit button.
import { Maximize2, Minus, Move, Plus } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useView } from "@/state/view";
import { rootPx } from "@/ui/primitives";
import { IconButton } from "@/ui";

/** the smallest text a diagram may show, in screen pixels */
export const MIN_TEXT_PX = 11;
/** diagram labels are laid out at 10–11 units: at this many px per unit or more they need not grow (no collisions) */
const K_LAYOUT = 1.0;
const Z_MAX = 4;

const Scale = createContext(1);
const Detail = createContext(true);
/** px per diagram unit right now (for a diagram's own decisions) */
export const useDiagramScale = () => useContext(Scale);

/**
 * A label in diagram units that never renders under MIN_TEXT_PX on screen. `minor` marks an annotation that
 * gives way (ratings, notes, a legend) while the whole diagram is shown at a scale too small for everything.
 */
export function DText({ x, y, children, size = 11, anchor = "start", weight, color = "var(--ink)", mono, minor }: {
  x: number; y: number; children: ReactNode; size?: number; anchor?: "start" | "middle" | "end"; weight?: number; color?: string; mono?: boolean; minor?: boolean;
}) {
  const k = useContext(Scale);
  const detail = useContext(Detail);
  if (minor && !detail) return null;
  return (
    // a thin halo in the panel colour keeps a label readable where a line runs through it
    <text x={x} y={y} fontSize={Math.max(size, MIN_TEXT_PX / k)} textAnchor={anchor} fontWeight={weight} fill={color} stroke="var(--panel)" strokeWidth={3 / k} strokeLinejoin="round" paintOrder="stroke" style={{ fontFamily: mono ? "var(--font-mono)" : "var(--font-sans)", fontVariantNumeric: "tabular-nums" }}>
      {children}
    </text>
  );
}

interface View {
  /** zoom relative to "fit" (1 = the whole diagram fits the frame) */
  z: number;
  /** centre of the visible part, in diagram units */
  cx: number;
  cy: number;
}

/**
 * `minScale`: px per unit below which the frame opens zoomed in (labels then stay at their laid-out size). 1 suits
 * a dense diagram (13 feeders side by side); a sparse one can let its labels grow a little before it needs to pan.
 */
export function DiagramFrame({ w, h, label, minScale = K_LAYOUT, children }: { w: number; h: number; label: string; minScale?: number; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = box.w && box.h ? Math.min(box.w / w, box.h / h) : 1;

  // Width first: the context panel (21 rem + its gap) steps aside when that is what keeps the diagram readable.
  // Hysteresis (3 %) so a window at the threshold does not flip the layout back and forth.
  useEffect(() => {
    if (!box.w || !box.h) return;
    const rp = rootPx();
    if (window.innerWidth / rp < 70) return; // the panel is a drawer anyway
    const collapsed = useView.getState().ctxCollapsed;
    const panel = 21.5 * rp;
    const docked = Math.min((collapsed ? box.w - panel : box.w) / w, box.h / h);
    const free = Math.min((collapsed ? box.w : box.w + panel) / w, box.h / h);
    const want = free > docked + 0.01 && docked < minScale + (collapsed ? 0.03 : 0);
    if (want !== collapsed) useView.setState({ ctxCollapsed: want });
  }, [box.w, box.h, w, h, minScale]);
  useEffect(() => () => useView.setState({ ctxCollapsed: false }), []);
  /** the zoom that keeps labels at their laid-out size: 1 (fit) when the frame is big enough */
  const zLegible = Math.max(1, minScale / fit);
  // null = automatic: legible zoom, anchored at the top-left (diagrams read from the source side)
  const [view, setView] = useState<View | null>(null);
  const z = view?.z ?? zLegible;
  const k = fit * z;
  const vw = box.w / k, vh = box.h / k; // visible units
  const clampC = (c: number, visible: number, size: number) => (visible >= size ? size / 2 : Math.min(size - visible / 2, Math.max(visible / 2, c)));
  const cx = clampC(view?.cx ?? vw / 2, vw, w);
  const cy = clampC(view?.cy ?? vh / 2, vh, h);
  const overflow = vw < w - 0.5 || vh < h - 0.5;
  // whole diagram at a scale too small for every annotation: show the essentials only
  const detail = k >= minScale - 1e-6; // opened exactly at the threshold counts as enough room

  /** zoom to `nz` keeping the diagram point under screen point (px, py) in place */
  const zoomAt = useCallback((nz: number, px?: number, py?: number) => {
    setView((v) => {
      const z0 = v?.z ?? zLegible;
      const z1 = Math.min(Z_MAX, Math.max(1, nz));
      const k0 = fit * z0, k1 = fit * z1;
      const vw0 = box.w / k0, vh0 = box.h / k0;
      const c0x = clampC(v?.cx ?? vw0 / 2, vw0, w), c0y = clampC(v?.cy ?? vh0 / 2, vh0, h);
      const sx = px ?? box.w / 2, sy = py ?? box.h / 2;
      // diagram point under the pointer, before and after: keep it fixed
      const ux = c0x - vw0 / 2 + sx / k0, uy = c0y - vh0 / 2 + sy / k0;
      const vw1 = box.w / k1, vh1 = box.h / k1;
      return { z: z1, cx: ux - sx / k1 + vw1 / 2, cy: uy - sy / k1 + vh1 / 2 };
    });
  }, [box.w, box.h, fit, zLegible, w, h]);
  const panBy = useCallback((dxPx: number, dyPx: number) => {
    setView((v) => {
      const z0 = v?.z ?? zLegible;
      const k0 = fit * z0;
      const vw0 = box.w / k0, vh0 = box.h / k0;
      const c0x = clampC(v?.cx ?? vw0 / 2, vw0, w), c0y = clampC(v?.cy ?? vh0 / 2, vh0, h);
      return { z: z0, cx: clampC(c0x - dxPx / k0, vw0, w), cy: clampC(c0y - dyPx / k0, vh0, h) };
    });
  }, [box.w, box.h, fit, zLegible, w, h]);

  // wheel and trackpad pinch zoom around the pointer, as on a map (a native listener: React's cannot stop the page)
  const zNow = useRef(z);
  zNow.current = z;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1); // lines or pages → pixels
      // a pinch arrives as small wheel steps with ctrlKey: weigh them more
      zoomAt(zNow.current * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // drag to pan, pinch to zoom; a drag never turns into a click on what is under the pointer
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; dist: number; z: number }>({ moved: false, dist: 0, z: 1 });
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) gesture.current = { moved: false, dist: 0, z };
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { moved: true, dist: Math.hypot(a.x - b.x, a.y - b.y), z };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = pointers.current.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (pointers.current.size === 2) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [a, b] = [...pointers.current.values()];
      const r = host.current!.getBoundingClientRect();
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.current.dist > 0) zoomAt(gesture.current.z * (d / gesture.current.dist), (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      return;
    }
    if (!gesture.current.moved && Math.hypot(dx, dy) < 5) return;
    if (!gesture.current.moved) {
      gesture.current.moved = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (overflow) panBy(dx, dy);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
  };
  const onClickCapture = (e: React.MouseEvent) => {
    if (gesture.current.moved) {
      e.stopPropagation();
      e.preventDefault();
      gesture.current.moved = false;
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 60;
    const keys: Record<string, () => void> = {
      "+": () => zoomAt(z * 1.25), "=": () => zoomAt(z * 1.25), "-": () => zoomAt(z / 1.25), "0": () => setView({ z: 1, cx: w / 2, cy: h / 2 }),
      ArrowLeft: () => panBy(step, 0), ArrowRight: () => panBy(-step, 0), ArrowUp: () => panBy(0, step), ArrowDown: () => panBy(0, -step),
    };
    const f = keys[e.key];
    if (!f || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation(); // the diagram's keys, not the console's shortcuts
    f();
  };
  /** 100 % = the whole diagram in view */
  const pct = Math.round(z * 100);

  return (
    <div
      ref={host}
      className="relative h-full w-full touch-none select-none overflow-hidden rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      style={overflow ? { cursor: "grab" } : undefined}
      tabIndex={0}
      role="group"
      aria-label={`${label}. Zoom ${pct} %. Plus and minus zoom, arrows pan, 0 fits.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={onClickCapture}
      onKeyDown={onKeyDown}
    >
      {box.w > 0 && (
        <svg width={box.w} height={box.h} viewBox={`${cx - vw / 2} ${cy - vh / 2} ${vw} ${vh}`} role="img" aria-label={label} className="block">
          <Scale.Provider value={k}>
            <Detail.Provider value={detail}>{children}</Detail.Provider>
          </Scale.Provider>
        </svg>
      )}
      <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded-sm border border-line bg-panel py-0.5 pl-2 pr-0.5 shadow-elev-1" onPointerDown={(e) => e.stopPropagation()}>
        {overflow && (
          <span className="mr-1 hidden items-center gap-1 text-2xs text-ink-3 sm:flex" aria-hidden>
            <Move className="ic" /> Drag to see the rest
          </span>
        )}
        <span className="num min-w-13 text-right text-2xs text-ink-3" aria-hidden>{pct} %</span>
        <IconButton icon={Minus} label="Zoom out" shortcut="−" disabled={z <= 1.001} onClick={() => zoomAt(z / 1.25)} />
        <IconButton icon={Plus} label="Zoom in" shortcut="+" disabled={z >= Z_MAX - 0.001} onClick={() => zoomAt(z * 1.25)} />
        <IconButton icon={Maximize2} label="Fit the whole diagram" shortcut="0" disabled={z <= 1.001} onClick={() => setView({ z: 1, cx: w / 2, cy: h / 2 })} />
      </div>
    </div>
  );
}
