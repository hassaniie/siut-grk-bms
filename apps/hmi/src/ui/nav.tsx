"use client";
// Tabs (design system card): a workspace's views, in the SegmentedControl look with tab semantics.
import type { LucideIcon } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  /** a count (alarms in that view) */
  badge?: ReactNode;
}

export interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** the tab list's accessible name ("HVAC views") */
  label: string;
  /** Esc closes the workspace */
  onClose?: () => void;
  /** the id of the panel the tabs show: each tab gets the id `${panelId}-tab-${tab.id}` (for the panel's
   * aria-labelledby) and aria-controls it */
  panelId?: string;
  /** while a choice can't change (signing in) */
  disabled?: boolean;
  className?: string;
}

/** Arrow keys move between tabs and show them; Home and End go to the ends; Esc closes. */
export function Tabs({ tabs, value, onChange, label, onClose, panelId, disabled, className }: TabsProps) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const i = tabs.findIndex((t) => t.id === value);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    else if (e.key === "Escape" && onClose) {
      e.preventDefault();
      onClose();
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div className={`tabs ${disabled ? "is-disabled " : ""}${className ?? ""}`} role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map((t, i) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={panelId ? `${panelId}-tab-${t.id}` : undefined}
            aria-controls={panelId}
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(t.id)}
          >
            {t.icon && <t.icon className="ic" aria-hidden />}
            {t.label}
            {t.badge !== undefined && t.badge !== null && <span className="tab-badge">{t.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
