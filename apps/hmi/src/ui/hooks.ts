"use client";
// Layout hooks shared by the components: measuring, and paging lists into the rows that fit (screens never scroll).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

/** Measure an element (for paging and compact variants). */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/** The root font size in px (the fluid UI scale). */
export const rootPx = () => (typeof window === "undefined" ? 16 : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

/** Theme and density attributes of a themed sub-tree (the component gallery's columns, previews). */
export type Scope = { "data-theme"?: string; "data-density"?: string };

/** The sub-tree an element sits in, when it isn't the page: an overlay portalled to <body> carries these attributes, so
 *  a tooltip, menu or dialog opened from a dark preview on a light page is dark too. */
export function scopeOf(el: Element | null | undefined): Scope {
  const out: Scope = {};
  if (!el) return out;
  const t = el.closest("[data-theme]");
  if (t && t !== document.documentElement) out["data-theme"] = t.getAttribute("data-theme") ?? undefined;
  const d = el.closest("[data-density]");
  if (d && d !== document.documentElement) out["data-density"] = d.getAttribute("data-density") ?? undefined;
  return out;
}

/** scopeOf the anchor, read when the overlay opens (before paint). */
export function useScope(anchor: RefObject<Element | null>, open: boolean): Scope {
  const [scope, setScope] = useState<Scope>({});
  useLayoutEffect(() => {
    if (open) setScope(scopeOf(anchor.current));
  }, [open, anchor]);
  return scope;
}


/**
 * Paginate a list into however many fixed-height rows fit (no scrolling anywhere). `rowRem` is the expected row height;
 * the first rendered row is measured after each render and wins, so rows that grow (touch-sized controls in the
 * comfortable density, a floored label) still page exactly.
 */
export function usePaged<T>(items: T[], rowRem: number, reserveRem = 0) {
  const [ref, size] = useSize<HTMLDivElement>();
  const [page, setPage] = useState(0);
  const [rowPx, setRowPx] = useState(0);
  useLayoutEffect(() => {
    if (!items.length) return;
    const h = ref.current?.firstElementChild?.getBoundingClientRect().height ?? 0;
    if (h > 0 && Math.abs(h - rowPx) > 0.5) setRowPx(h);
  });
  const per = Math.max(1, Math.floor((size.h - reserveRem * rootPx()) / (rowPx || rowRem * rootPx())));
  const pages = Math.max(1, Math.ceil(items.length / per));
  const p = Math.min(page, pages - 1);
  useEffect(() => {
    if (page !== p) setPage(p);
  }, [p, page]);
  const slice = useMemo(() => items.slice(p * per, p * per + per), [items, p, per]);
  // the height of the rows not shown: a list that renders it below its slice keeps asking for every row, so a card
  // that sizes to its content stays full height where there is room and pages only when its column squeezes it
  const reserve = (items.length - slice.length) * (rowPx || rowRem * rootPx());
  return { ref, slice, page: p, pages, setPage, per, size, reserve };
}
