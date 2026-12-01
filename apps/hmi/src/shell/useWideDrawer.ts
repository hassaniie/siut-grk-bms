"use client";
import { type RefObject, useEffect, useState } from "react";

/** How much of a card's content its boxes hide: the largest vertical overflow of any clipping box inside it. */
function hiddenHeight(card: HTMLElement): number {
  let most = 0;
  for (const el of Array.from(card.querySelectorAll<HTMLElement>("*"))) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const s = getComputedStyle(el);
    if (!/hidden|clip/.test(s.overflowY) || (s.webkitLineClamp && s.webkitLineClamp !== "none")) continue;
    most = Math.max(most, el.scrollHeight - el.clientHeight);
  }
  return most;
}

/**
 * Whether an open drawer should be two columns wide: true when its cards ask for more height than one column has.
 * A card that sizes to its content asks for its full content height (its height plus whatever its boxes clip; a
 * paged list's reserve counts, so a list that pages only because it is squeezed asks for every row); a card that
 * grows from a zero basis asks for its minimum height. That is what the wrapping column breaks on
 * (`.shell-side.is-wide` in globals.css), so a second column never opens empty. Going back to one column needs a
 * margin (a squeezed list shows page dots it won't need at full height), so the drawer never flips back and forth.
 * Checked when the drawer opens, when it resizes, and once a second while open, since live values change what the
 * cards hold.
 */
export function useWideDrawer(ref: RefObject<HTMLElement | null>, open: boolean): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!open || !el) {
      setWide(false);
      return;
    }
    const check = () => {
      const col = el.firstElementChild as HTMLElement | null;
      if (!col) return;
      const cards = Array.from(col.children) as HTMLElement[];
      let need = (parseFloat(getComputedStyle(col).rowGap) || 0) * Math.max(0, cards.length - 1);
      for (const c of cards) {
        const s = getComputedStyle(c);
        const min = parseFloat(s.minHeight) || 0;
        need += s.flexBasis === "auto" ? Math.max(min, c.offsetHeight + hiddenHeight(c)) : Math.max(min, parseFloat(s.flexBasis) || 0);
      }
      const avail = el.clientHeight;
      setWide((w) => (w ? need > avail - 32 : need > avail + 1));
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    const id = window.setInterval(check, 1000);
    return () => {
      ro.disconnect();
      window.clearInterval(id);
    };
  }, [ref, open]);
  return wide;
}
