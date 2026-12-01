"use client";
// Inputs (design system cards): SegmentedControl, Switch, Checkbox, Radio, TextField, Select, Stepper, Slider,
// DateRangePicker. Controls bound to a plant point take `point` and write through the gateway; they show the requested
// value as pending until the gateway confirms or refuses it.
import { Calendar as CalendarIcon, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Minus, Plus, Power, Search, type LucideIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { writePoint } from "@/data/commands";
import { IconButton } from "./Button";
import { useScope } from "./hooks";
import { usePointControl } from "./point";
import { Tooltip } from "./Tooltip";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------------------------------------------------------------- SegmentedControl
export interface SegOption<T extends string = string> {
  value: T;
  label: ReactNode;
  icon?: LucideIcon;
  /** true, or the reason it can't be chosen (shown in a tooltip) */
  disabled?: boolean | string;
}
export interface SegmentedControlProps<T extends string = string> {
  /** the group's accessible name ("Mode"); bound to a point, it defaults to the point's name */
  label?: string;
  value?: T;
  options?: SegOption<T>[];
  onChange?: (v: T) => void;
  size?: "sm" | "md";
  /** segments share the width equally */
  fill?: boolean;
  /** binds to a writable enum point; options default to the point's values */
  point?: string;
  /** display labels for a point's values */
  labels?: Record<string, ReactNode>;
  disabled?: boolean;
  reason?: string;
  /** "lg": options with an icon show only the icon below the lg breakpoint, with the label as name and tooltip (a
   * toolbar over the 3D view that must stay small on a laptop) */
  iconLabels?: "lg";
  className?: string;
}

export function SegmentedControl<T extends string = string>({ label, value, options, onChange, size = "md", fill, point, labels, disabled, reason, iconLabels, className }: SegmentedControlProps<T>) {
  const pc = usePointControl(point);
  const bound = Boolean(point);
  label ??= pc.def?.name ?? "";
  const opts: SegOption<T>[] = options ?? ((pc.def?.enum ?? []) as T[]).map((v) => ({ value: v, label: labels?.[v] ?? v }));
  const current = bound ? (String(pc.value ?? "") as T) : value;
  const off = Boolean(disabled) || (bound && !pc.writable);
  const why = reason ?? (bound ? pc.reason : undefined);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const focusable = opts.some((o) => o.value === current) ? current : opts.find((o) => !o.disabled)?.value;

  const move = (from: number, dir: 1 | -1) => {
    for (let k = 1; k <= opts.length; k++) {
      const i = (from + dir * k + opts.length) % opts.length;
      if (!opts[i].disabled) return refs.current[i]?.focus();
    }
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = refs.current.findIndex((b) => b === document.activeElement);
    if (i < 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      move(i, 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      move(i, -1);
    }
  };
  const choose = (o: SegOption<T>) => {
    if (off || o.disabled || o.value === current) return;
    if (bound) pc.write(o.value);
    else onChange?.(o.value);
  };

  const group = (
    <div role="radiogroup" aria-label={label || undefined} aria-disabled={off || undefined} className={cx("seg", size === "sm" && "seg-sm", fill && "seg-fill", off && "is-disabled", className)} onKeyDown={onKey}>
      {opts.map((o, i) => {
        const on = o.value === current;
        const waiting = bound && pc.pending === o.value && !on;
        const optOff = off || Boolean(o.disabled);
        const collapse = iconLabels && o.icon && typeof o.label === "string";
        const btn = (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-busy={waiting || undefined}
            aria-disabled={optOff || undefined}
            aria-label={collapse ? (o.label as string) : undefined}
            tabIndex={o.value === focusable ? 0 : -1}
            onClick={() => choose(o)}
          >
            {waiting ? <span className="spinner" aria-hidden /> : o.icon ? <o.icon className="ic" aria-hidden /> : null}
            <span className={cx("seg-label", collapse && "hidden lg:inline")}>{o.label}</span>
          </button>
        );
        if (collapse && typeof o.disabled !== "string") return <Tooltip key={o.value} content={o.label} describe={false}>{btn}</Tooltip>;
        return typeof o.disabled === "string" ? (
          <Tooltip key={o.value} content={o.disabled}>
            {btn}
          </Tooltip>
        ) : (
          btn
        );
      })}
    </div>
  );
  return off && why ? <Tooltip content={why}>{group}</Tooltip> : group;
}

// ---------------------------------------------------------------- Switch
export interface SwitchProps {
  /** visible label (showLabel) or the aria-label when the row already names it; bound to a point, it defaults to the
   * point's name */
  label?: string;
  checked?: boolean;
  onChange?: (v: boolean) => void;
  showLabel?: boolean;
  /** binds to a writable on/off point: the knob moves at once and the track waits until the plant confirms */
  point?: string;
  disabled?: boolean;
  reason?: string;
  className?: string;
}

export function Switch({ label, checked, onChange, showLabel = false, point, disabled, reason, className }: SwitchProps) {
  const pc = usePointControl(point);
  label ??= pc.def?.name ?? "";
  const bound = Boolean(point);
  const waiting = bound && pc.pending !== undefined;
  const on = bound ? Boolean(waiting ? pc.pending : pc.value) : Boolean(checked);
  const off = Boolean(disabled) || (bound && (!pc.writable || pc.quality === "bad"));
  const why = reason ?? (bound ? pc.reason : undefined);
  const sw = (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={showLabel ? undefined : label || undefined}
      aria-busy={waiting || undefined}
      aria-disabled={off || undefined}
      className={cx("switch", className)}
      onClick={() => {
        if (off) return;
        if (bound) pc.write(!on);
        else onChange?.(!on);
      }}
    />
  );
  const body = showLabel ? (
    <label className="switch-row">
      {sw}
      <span>{label}</span>
    </label>
  ) : (
    sw
  );
  return off && why ? <Tooltip content={why}>{body}</Tooltip> : body;
}

// ---------------------------------------------------------------- PowerButton
/** Round on/off button bound to a writable point (IconButton, power look): pressed while on, a spinner while the
 * command is in flight, and the reason in its tooltip when it can't be used. */
export function PowerButton({ point }: { point: string }) {
  const pc = usePointControl(point);
  const waiting = pc.pending !== undefined;
  const on = Boolean(waiting ? pc.pending : pc.value);
  return (
    <IconButton
      icon={Power}
      size="lg"
      className="icon-btn-power"
      label={on ? "Switch off" : "Switch on"}
      pressed={on}
      loading={waiting}
      disabled={!pc.writable || pc.quality === "bad"}
      reason={pc.reason}
      onClick={() => pc.write(!on)}
    />
  );
}

// ---------------------------------------------------------------- Checkbox and Radio
export interface CheckboxProps {
  label: ReactNode;
  /** "mixed" for a parent whose children are partly checked */
  checked: boolean | "mixed";
  onChange: (v: boolean) => void;
  disabled?: boolean;
  reason?: string;
  invalid?: boolean;
  name?: string;
  value?: string;
  className?: string;
}

export function Checkbox({ label, checked, onChange, disabled, reason, invalid, name, value, className }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  const on = checked === true;
  const mixed = checked === "mixed";
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed;
  }, [mixed]);
  const box = (
    <label className={cx("check", on && "is-on", mixed && "is-mixed", disabled && "is-disabled", invalid && "is-error", className)}>
      <input ref={ref} type="checkbox" className="check-input" checked={on} disabled={disabled} name={name} value={value} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.checked)} />
      <span className="check-box" aria-hidden>
        {on ? <Check className="ic" /> : mixed ? <Minus className="ic" /> : null}
      </span>
      <span>{label}</span>
    </label>
  );
  return disabled && reason ? <Tooltip content={reason}>{box}</Tooltip> : box;
}

export interface RadioProps {
  label: ReactNode;
  checked: boolean;
  onChange: () => void;
  /** shared by the radios of one group */
  name: string;
  value: string;
  disabled?: boolean;
  className?: string;
}

export function Radio({ label, checked, onChange, name, value, disabled, className }: RadioProps) {
  return (
    <label className={cx("check", checked && "is-on", disabled && "is-disabled", className)}>
      <input type="radio" className="check-input" checked={checked} disabled={disabled} name={name} value={value} onChange={() => onChange()} />
      <span className="check-box check-radio" aria-hidden />
      <span>{label}</span>
    </label>
  );
}

// ---------------------------------------------------------------- TextField
export interface TextFieldProps extends Omit<ComponentPropsWithRef<"input">, "size" | "onChange" | "value"> {
  label: string;
  hideLabel?: boolean;
  value: string;
  onChange: (v: string) => void;
  /** md in toolbars and filters, lg (default) in forms and dialogs */
  size?: "md" | "lg";
  icon?: LucideIcon;
  /** a trailing button inside the field (show password, clear) */
  action?: { icon: LucideIcon; label: string; onClick: () => void; pressed?: boolean };
  help?: ReactNode;
  /** replaces the help and marks the field invalid */
  error?: ReactNode;
}

export function TextField({ label, hideLabel, value, onChange, size = "lg", icon: Icon, action, help, error, id, className, disabled, type = "text", ...rest }: TextFieldProps) {
  const auto = useId();
  const fid = id ?? auto;
  const msg = `${fid}-msg`;
  return (
    <div className={cx("field-wrap", className)}>
      <label htmlFor={fid} className={hideLabel ? "sr-only" : "field-label"}>
        {label}
      </label>
      <div className={cx("field", size === "md" && "field-md", Boolean(error) && "is-error", disabled && "is-disabled")}>
        {Icon && <Icon className="ic" aria-hidden />}
        <input id={fid} type={type} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error || help ? msg : undefined} {...rest} />
        {action && (
          <button type="button" className="field-btn" aria-label={action.label} aria-pressed={action.pressed} onClick={action.onClick}>
            <action.icon className="ic" aria-hidden />
          </button>
        )}
      </div>
      {error ? (
        <div id={msg} className="field-error" role="alert">
          <CircleAlert className="ic" aria-hidden />
          {error}
        </div>
      ) : help ? (
        <div id={msg} className="field-help">
          {help}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- floating list placement (Select, calendar)
function useAnchoredPosition(open: boolean, anchor: React.RefObject<HTMLElement | null>, minWidth?: boolean) {
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open || !anchor.current) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = anchor.current!.getBoundingClientRect();
      const vh = window.innerHeight;
      const below = vh - r.bottom - 8;
      const above = r.top - 8;
      const up = below < 220 && above > below;
      setPos({ position: "fixed", left: Math.max(8, Math.min(r.left, window.innerWidth - 200)), minWidth: minWidth ? r.width : undefined, top: up ? undefined : r.bottom + 4, bottom: up ? vh - r.top + 4 : undefined, maxHeight: Math.max(160, (up ? above : below) - 4) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchor, minWidth]);
  return pos;
}

function useOutside(open: boolean, refs: React.RefObject<HTMLElement | null>[], onOutside: () => void) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!refs.some((r) => r.current?.contains(t))) onOutside();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  });
}

// ---------------------------------------------------------------- Select
export interface SelectOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** options sharing a group get a micro heading */
  group?: string;
  disabled?: boolean;
}
export interface SelectProps<T extends string = string> {
  label: string;
  hideLabel?: boolean;
  value: T | null | undefined;
  onChange: (v: T) => void;
  options: SelectOption<T>[];
  size?: "md" | "lg";
  placeholder?: string;
  help?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  reason?: string;
  /** a filter field at the top for long lists (devices, rooms) */
  searchable?: boolean;
  className?: string;
}

export function Select<T extends string = string>({ label, hideLabel, value, onChange, options, size = "lg", placeholder = "Choose…", help, error, disabled, reason, searchable, className }: SelectProps<T>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const pos = useAnchoredPosition(open, trigger, true);
  const scope = useScope(trigger, open);
  const textOf = (o: SelectOption<T>) => (typeof o.label === "string" ? o.label : String(o.value));
  const shown = useMemo(() => (searchable && query ? options.filter((o) => textOf(o).toLowerCase().includes(query.toLowerCase())) : options), [options, query, searchable]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = options.find((o) => o.value === value);

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    if (refocus) trigger.current?.focus();
  };
  const openList = () => {
    if (disabled) return;
    setOpen(true);
    setActive(Math.max(0, shown.findIndex((o) => o.value === value)));
  };
  useOutside(open, [trigger, list], () => close(false));
  const placed = pos !== null; // the menu renders once it has a position
  useEffect(() => {
    if (open && placed && searchable) search.current?.focus();
  }, [open, placed, searchable]);
  useEffect(() => {
    if (open && placed && active >= 0) list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, placed, active]);
  useEffect(() => {
    if (active >= shown.length) setActive(shown.length ? 0 : -1);
  }, [shown.length, active]);

  const step = (dir: 1 | -1) => {
    if (!shown.length) return;
    let i = active;
    for (let k = 0; k < shown.length; k++) {
      i = (i + dir + shown.length) % shown.length;
      if (!shown[i].disabled) break;
    }
    setActive(i);
  };
  const pick = (o: SelectOption<T>) => {
    if (o.disabled) return;
    onChange(o.value);
    close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      step(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      step(-1);
    } else if (e.key === "Home" && !searchable) {
      e.preventDefault();
      setActive(shown.findIndex((o) => !o.disabled));
    } else if (e.key === "End" && !searchable) {
      e.preventDefault();
      for (let i = shown.length - 1; i >= 0; i--) if (!shown[i].disabled) return setActive(i);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[active]) pick(shown[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      close(false);
    } else if (!searchable && e.key.length === 1) {
      const ch = e.key.toLowerCase();
      for (let k = 1; k <= shown.length; k++) {
        const i = (active + k) % shown.length;
        if (!shown[i].disabled && textOf(shown[i]).toLowerCase().startsWith(ch)) return setActive(i);
      }
    }
  };

  const optId = (i: number) => `${id}-o${i}`;
  let lastGroup: string | undefined;
  const items: ReactNode[] = [];
  shown.forEach((o, i) => {
    if (o.group !== lastGroup && o.group) {
      if (lastGroup !== undefined) items.push(<div key={`s${i}`} className="menu-sep" role="presentation" />);
      items.push(
        <div key={`g${i}`} className="menu-heading" role="presentation">
          {o.group}
        </div>,
      );
    }
    lastGroup = o.group;
    const sel = o.value === value;
    items.push(
      <div key={o.value} id={optId(i)} data-i={i} role="option" aria-selected={sel} aria-disabled={o.disabled || undefined} className={cx("menu-item", i === active && "is-active", sel && "is-selected", o.disabled && "is-disabled")} onPointerMove={() => !o.disabled && setActive(i)} onClick={() => pick(o)}>
        <span className="truncate">{o.label}</span>
        {sel && <Check className="ic menu-check" aria-hidden />}
      </div>,
    );
  });

  const listId = `${id}-list`;
  const msg = `${id}-msg`;
  const field = (
    <button
      ref={trigger}
      type="button"
      className={cx("field", size === "md" && "field-md", Boolean(error) && "is-error", disabled && "is-disabled")}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={error || help ? msg : undefined}
      aria-invalid={error ? true : undefined}
      aria-activedescendant={open && !searchable && active >= 0 ? optId(active) : undefined}
      aria-disabled={disabled || undefined}
      onClick={() => (open ? close() : openList())}
      onKeyDown={onKey}
    >
      <span className={cx("field-value", !current && "is-placeholder")}>{current ? current.label : placeholder}</span>
      <ChevronDown className="ic field-chev" aria-hidden />
    </button>
  );
  return (
    <div className={cx("field-wrap", className)}>
      <span id={`${id}-label`} className={hideLabel ? "sr-only" : "field-label"}>
        {label}
      </span>
      {disabled && reason ? <Tooltip content={reason}>{field}</Tooltip> : field}
      {error ? (
        <div id={msg} className="field-error" role="alert">
          <CircleAlert className="ic" aria-hidden />
          {error}
        </div>
      ) : help ? (
        <div id={msg} className="field-help">
          {help}
        </div>
      ) : null}
      {open &&
        pos &&
        createPortal(
          <div ref={list} {...scope} className="menu" style={pos}>
            {searchable && (
              <div className="menu-search">
                <div className="field field-md">
                  <Search className="ic" aria-hidden />
                  <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} placeholder="Filter" aria-label={`Filter ${label.toLowerCase()}`} aria-controls={listId} aria-activedescendant={active >= 0 ? optId(active) : undefined} />
                </div>
              </div>
            )}
            <div id={listId} role="listbox" aria-labelledby={`${id}-label`}>
              {items.length ? items : <div className="menu-empty">No matches</div>}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------- Stepper
export interface StepperProps {
  /** the writable set point, or several written together (a group of units); or use value / onChange */
  point?: string | string[];
  value?: number;
  onChange?: (v: number) => void;
  /** what it sets ("Set point"): names the − / + buttons and the command */
  label: string;
  step?: number;
  min?: number;
  max?: number;
  decimals?: number;
  unit?: string;
  /** sm in rails */
  size?: "sm" | "md";
  disabled?: boolean;
  reason?: string;
  /** show the limits under the value */
  hint?: boolean;
  /** unbound: the value is waiting to be written (accent, as a bound stepper shows its pending write) */
  pending?: boolean;
}

export function Stepper({ point, value, onChange, label, step = 0.5, min, max, decimals, unit, size = "md", disabled, reason, hint = false, pending }: StepperProps) {
  const ids = point === undefined ? [] : Array.isArray(point) ? point : [point];
  const bound = ids.length > 0;
  const pc = usePointControl(ids[0]);
  const lo = min ?? pc.def?.min ?? 16;
  const hi = max ?? pc.def?.max ?? 30;
  const d = decimals ?? pc.def?.decimals ?? 1;
  const u = unit ?? pc.def?.unit ?? "°C";
  const [local, setLocal] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const v = bound ? pc.value : (value ?? null);
  const cur = local ?? (typeof v === "number" ? v : NaN);
  useEffect(() => {
    if (local !== null && typeof v === "number" && Math.abs(v - local) < 0.01) setLocal(null);
  }, [v, local]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const off = Boolean(disabled) || (bound && !pc.writable);
  const why = reason ?? (bound ? pc.reason : undefined);
  // commits after a short pause, so a few presses become one command
  const bump = (delta: number) => {
    const nv = Math.max(lo, Math.min(hi, Math.round(((Number.isNaN(cur) ? (lo + hi) / 2 : cur) + delta) / step) * step));
    if (!bound) return onChange?.(nv);
    setLocal(nv);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      ids.forEach((id, i) => void writePoint(id, nv, i === 0 ? `${label} → ${nv} ${u}${ids.length > 1 ? ` (${ids.length} units)` : ""}` : undefined));
    }, 700);
  };
  const small = size === "sm";
  const lower = label.toLowerCase();
  return (
    <div className="flex flex-col items-center gap-1">
      <div className="stepper" role="group" aria-label={label}>
        <IconButton icon={Minus} label={`Lower ${lower}`} bordered size={small ? "sm" : "md"} disabled={off || cur <= lo} reason={off ? why : undefined} onClick={() => bump(-step)} />
        <span
          className="stepper-value"
          role="spinbutton"
          tabIndex={off ? -1 : 0}
          aria-label={label}
          aria-valuenow={Number.isNaN(cur) ? undefined : cur}
          aria-valuemin={lo}
          aria-valuemax={hi}
          aria-valuetext={Number.isNaN(cur) ? "no reading" : `${cur.toFixed(d)} ${u}`}
          onKeyDown={(e) => {
            if (off) return;
            if (e.key === "ArrowUp") {
              e.preventDefault();
              bump(step);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              bump(-step);
            }
          }}
        >
          <span className={cx("big num", small ? "text-display-sm" : "text-display", bound && pc.quality === "stale" && "q-stale", (local !== null || pending) && "text-accent-text")}>{Number.isNaN(cur) ? "--" : cur.toFixed(d)}</span>
          <span className="unit">{u}</span>
        </span>
        <IconButton icon={Plus} label={`Raise ${lower}`} bordered size={small ? "sm" : "md"} disabled={off || cur >= hi} reason={off ? why : undefined} onClick={() => bump(step)} />
      </div>
      {hint && (
        <span className="stepper-hint num">
          {off && why ? why : `${lo.toFixed(d)}–${hi.toFixed(d)} ${u}`}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Slider
export interface SliderProps {
  /** the accessible name; bound to a point, it defaults to the point's name ("Level" without one) */
  label?: string;
  /** binds to a writable point; writes when released */
  point?: string;
  value?: number;
  onChange?: (v: number) => void;
  /** unbound: called with the value when the thumb is released (a pointer up or a key up) */
  onCommit?: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  reason?: string;
  className?: string;
}

export function Slider({ label, point, value, onChange, onCommit, min, max, step = 1, unit = "%", disabled, reason, className }: SliderProps) {
  const pc = usePointControl(point);
  label ??= pc.def?.name ?? "Level";
  const bound = Boolean(point);
  const lo = min ?? pc.def?.min ?? 0;
  const hi = max ?? pc.def?.max ?? 100;
  const [local, setLocal] = useState<number | null>(null);
  const base = bound ? (typeof pc.value === "number" ? pc.value : 0) : (value ?? 0);
  const cur = local ?? base;
  const off = Boolean(disabled) || (bound && !pc.writable);
  const why = reason ?? (bound ? pc.reason : undefined);
  const commit = () => {
    if (!bound) return onCommit?.(cur);
    if (local === null) return;
    pc.write(local);
    setTimeout(() => setLocal(null), 1500);
  };
  const pct = hi > lo ? ((cur - lo) / (hi - lo)) * 100 : 0;
  const body = (
    <div className={cx("slider", className)}>
      <input
        type="range"
        className="range"
        min={lo}
        max={hi}
        step={step}
        value={cur}
        disabled={off}
        aria-label={label}
        aria-valuetext={`${Math.round(cur)}${unit}`}
        style={{ "--val": `${pct}%` } as React.CSSProperties}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (bound) setLocal(n);
          else onChange?.(n);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
      />
      <span className="slider-v text-sm">
        {Math.round(cur)}
        {unit}
      </span>
    </div>
  );
  return off && why ? <Tooltip content={why}>{body}</Tooltip> : body;
}

// ---------------------------------------------------------------- DateRangePicker
export type RangePreset = "1h" | "6h" | "24h" | "7d" | "30d";
export type DateRange = { preset: RangePreset } | { from: number; to: number };
const PRESET_LABEL: Record<RangePreset, string> = { "1h": "1 h", "6h": "6 h", "24h": "24 h", "7d": "7 d", "30d": "30 d" };
const PRESET_MS: Record<RangePreset, number> = { "1h": 3_600_000, "6h": 21_600_000, "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 };
const DAY = 86_400_000;

/** The time window a range stands for, ending now for a preset. */
export function rangeBounds(r: DateRange, now = Date.now()): { from: number; to: number } {
  return "preset" in r ? { from: now - PRESET_MS[r.preset], to: now } : r;
}

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const dayLabel = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export interface DateRangePickerProps {
  value: DateRange;
  onChange: (v: DateRange) => void;
  presets?: RangePreset[];
  /** longest custom range, in days (limited by what the historian keeps) */
  maxDays?: number;
  label?: string;
  size?: "sm" | "md";
}

export function DateRangePicker({ value, onChange, presets = ["1h", "6h", "24h", "7d", "30d"], maxDays = 31, label = "Time range", size = "sm" }: DateRangePickerProps) {
  const custom = !("preset" in value);
  const [draft, setDraft] = useState<{ from: number; to: number }>(() => (custom ? (value as { from: number; to: number }) : { from: startOfDay(Date.now() - 6 * DAY), to: startOfDay(Date.now()) + DAY - 1 }));
  const [editing, setEditing] = useState<"from" | "to" | null>(null);
  const tooLong = draft.to - draft.from > maxDays * DAY;
  const apply = (next: { from: number; to: number }) => {
    const r = next.from <= next.to ? next : { from: next.to, to: next.from };
    setDraft(r);
    if (r.to - r.from <= maxDays * DAY) onChange(r);
  };
  return (
    <div className="daterange">
      <SegmentedControl<RangePreset | "custom">
        label={label}
        size={size}
        value={custom ? "custom" : (value as { preset: RangePreset }).preset}
        options={[...presets.map((p) => ({ value: p, label: PRESET_LABEL[p] })), { value: "custom" as const, label: "Custom" }]}
        onChange={(v) => (v === "custom" ? apply(draft) : onChange({ preset: v }))}
      />
      {custom && (
        <>
          <DateButton label="From" day={draft.from} open={editing === "from"} onOpen={(o) => setEditing(o ? "from" : null)} range={draft} onPick={(t) => apply({ from: startOfDay(t), to: draft.to })} />
          <span className="text-xs text-ink-3">to</span>
          <DateButton label="To" day={draft.to} open={editing === "to"} onOpen={(o) => setEditing(o ? "to" : null)} range={draft} onPick={(t) => apply({ from: draft.from, to: startOfDay(t) + DAY - 1 })} />
          {tooLong && (
            <span className="field-error" role="alert">
              <CircleAlert className="ic" aria-hidden />
              Up to {maxDays} days
            </span>
          )}
        </>
      )}
    </div>
  );
}

function DateButton({ label, day, open, onOpen, range, onPick }: { label: string; day: number; open: boolean; onOpen: (o: boolean) => void; range: { from: number; to: number }; onPick: (t: number) => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPosition(open, btn);
  const scope = useScope(btn, open);
  useOutside(open, [btn, pop], () => onOpen(false));
  useEffect(() => {
    if (!open) return;
    // Escape closes the innermost layer only: capture phase, marked handled, so a drawer behind stays open
    const k = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onOpen(false);
        btn.current?.focus();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [open, onOpen]);
  return (
    <>
      <button ref={btn} type="button" className="field field-md" aria-label={`${label}: ${dayLabel(day)}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => onOpen(!open)}>
        <CalendarIcon className="ic" aria-hidden />
        <span className="field-value num">{dayLabel(day)}</span>
      </button>
      {open &&
        pos &&
        createPortal(
          <div ref={pop} {...scope} style={pos} role="dialog" aria-label={`Choose the ${label.toLowerCase()} date`}>
            <Calendar
              month={day}
              range={range}
              onPick={(t) => {
                onPick(t);
                onOpen(false);
                btn.current?.focus();
              }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}

const DOW = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export function Calendar({ month, range, onPick }: { month: number; range?: { from: number; to: number }; onPick: (t: number) => void }) {
  const [view, setView] = useState(() => {
    const d = new Date(month);
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  });
  const first = new Date(view);
  const lead = (first.getDay() + 6) % 7; // weeks start on Monday
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - lead);
  const today = startOfDay(Date.now());
  const shift = (n: number) => setView(new Date(first.getFullYear(), first.getMonth() + n, 1).getTime());
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i).getTime());
  const from = range ? startOfDay(range.from) : -1;
  const to = range ? startOfDay(range.to) : -1;
  return (
    <div className="cal">
      <div className="cal-head">
        <IconButton icon={ChevronLeft} label="Previous month" size="sm" onClick={() => shift(-1)} />
        <span>{first.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>
        <IconButton icon={ChevronRight} label="Next month" size="sm" onClick={() => shift(1)} disabled={view >= new Date(new Date(today).getFullYear(), new Date(today).getMonth(), 1).getTime()} />
      </div>
      <div className="cal-grid" role="grid">
        {DOW.map((d) => (
          <span key={d} className="cal-dow" role="columnheader">
            {d}
          </span>
        ))}
        {days.map((t) => {
          const out = new Date(t).getMonth() !== first.getMonth();
          const future = t > today;
          return (
            <button key={t} type="button" role="gridcell" disabled={future} aria-selected={t === from || t === to} aria-label={dayLabel(t)} className={cx("cal-day", out && "is-out", t === today && "is-today", t > from && t < to && "is-range", t === from && "is-start", t === to && "is-end")} onClick={() => onPick(t)}>
              {new Date(t).getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
