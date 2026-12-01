"use client";
// Tooltip (design system card): one short line next to its trigger, on hover after 500 ms or at once on keyboard
// focus; hides on leave, blur, press and Esc; flips to stay on screen. Replaces title= attributes, which keyboard and
// touch users never see.
import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useScope } from "./hooks";

export type Placement = "top" | "bottom" | "left" | "right";

const SHOW_DELAY = 500; // ms, the card's hover delay
const GAP = 6; // px between the trigger and the tooltip
const EDGE = 8; // px kept clear of the screen edge

interface TooltipProps {
  content: ReactNode;
  /** a keyboard shortcut shown in a key cap after the text ("M") */
  shortcut?: string;
  placement?: Placement;
  /** link the tooltip to the trigger as its description (false for an icon button, whose label already says it) */
  describe?: boolean;
  children: ReactElement;
}

type TriggerProps = Record<string, unknown> & {
  ref?: unknown;
  onPointerEnter?: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
  onFocus?: (e: React.FocusEvent<HTMLElement>) => void;
  onBlur?: (e: React.FocusEvent<HTMLElement>) => void;
  "aria-describedby"?: string;
};

export function Tooltip({ content, shortcut, placement = "top", describe = true, children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const tip = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const scope = useScope(trigger, open);

  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setPos(null);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    if (!open || !trigger.current || !tip.current) return;
    const r = trigger.current.getBoundingClientRect();
    const t = tip.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fits: Record<Placement, boolean> = {
      top: r.top - t.height - GAP >= EDGE,
      bottom: r.bottom + t.height + GAP <= vh - EDGE,
      left: r.left - t.width - GAP >= EDGE,
      right: r.right + t.width + GAP <= vw - EDGE,
    };
    const order: Placement[] = [placement, ...(["top", "bottom", "right", "left"] as Placement[]).filter((p) => p !== placement)];
    const p = order.find((o) => fits[o]) ?? placement;
    let left: number;
    let top: number;
    if (p === "top" || p === "bottom") {
      left = r.left + r.width / 2 - t.width / 2;
      top = p === "top" ? r.top - t.height - GAP : r.bottom + GAP;
    } else {
      top = r.top + r.height / 2 - t.height / 2;
      left = p === "left" ? r.left - t.width - GAP : r.right + GAP;
    }
    setPos({ left: Math.max(EDGE, Math.min(vw - t.width - EDGE, left)), top: Math.max(EDGE, Math.min(vh - t.height - EDGE, top)) });
  }, [open, placement, content]);

  useEffect(() => {
    if (!open) return;
    // Escape dismisses the tooltip first (the innermost layer), then whatever is behind it
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      hide();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, [open]);

  if (!isValidElement(children) || content === null || content === undefined || content === "" || content === false) return children;
  const props = children.props as TriggerProps;
  const setRef = (el: HTMLElement | null) => {
    trigger.current = el;
    const r = props.ref;
    if (typeof r === "function") r(el);
    else if (r && typeof r === "object") (r as { current: HTMLElement | null }).current = el;
  };
  const describedBy = [props["aria-describedby"], describe && open ? id : null].filter(Boolean).join(" ") || undefined;
  const child = cloneElement(children as ReactElement<TriggerProps>, {
    ref: setRef,
    onPointerEnter: (e) => {
      props.onPointerEnter?.(e);
      if (e.pointerType === "mouse") show(SHOW_DELAY);
    },
    onPointerLeave: (e) => {
      props.onPointerLeave?.(e);
      hide();
    },
    onPointerDown: (e) => {
      props.onPointerDown?.(e);
      hide();
    },
    onFocus: (e) => {
      props.onFocus?.(e);
      if (e.currentTarget.matches(":focus-visible")) show(0);
    },
    onBlur: (e) => {
      props.onBlur?.(e);
      hide();
    },
    "aria-describedby": describedBy,
  });
  return (
    <>
      {child}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div ref={tip} {...scope} role="tooltip" id={id} className="tooltip" style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
            {content}
            {shortcut && <kbd className="kbd">{shortcut}</kbd>}
          </div>,
          document.body,
        )}
    </>
  );
}
