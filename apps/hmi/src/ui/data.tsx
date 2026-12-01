"use client";
// Data (design system cards): DataTable (pages instead of scrolling), PageDots, FilterChips, AlarmRow.
import { ArrowDown, ArrowUp, Ban, ChevronLeft, ChevronRight, Wrench } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from "react";
import type { Alarm, Priority } from "@bms/shared";
import { ago } from "@/lib/format";
import { Button, IconButton } from "./Button";
import { EmptyState, PriorityMark, type EmptyStateProps } from "./display";
import { rootPx, useSize } from "./hooks";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------------------------------------------------------------- PageDots
export interface PageDotsProps {
  page: number;
  pages: number;
  onPage: (n: number) => void;
}

/**
 * Up to five dots for the pages of a list, with previous / next and the position ("2/5"); three from ten pages, where
 * the position says more than dots and its wider number must still fit a rail. Hidden for one page.
 */
export function PageDots({ page, pages, onPage }: PageDotsProps) {
  if (pages <= 1) return null;
  const show = Math.min(pages, pages > 9 ? 3 : 5);
  const start = Math.max(0, Math.min(page - 2, pages - show));
  return (
    <div className="page-dots">
      <IconButton icon={ChevronLeft} label="Previous page" size="xs" disabled={page === 0} onClick={() => onPage(page - 1)} />
      {Array.from({ length: show }, (_, k) => start + k).map((i) => (
        <button key={i} type="button" className="page-dot" onClick={() => onPage(i)} aria-label={`Page ${i + 1} of ${pages}`} aria-current={i === page ? "page" : undefined}>
          <span />
        </button>
      ))}
      <IconButton icon={ChevronRight} label="Next page" size="xs" disabled={page >= pages - 1} onClick={() => onPage(page + 1)} />
      <span className="page-count" aria-hidden>
        {page + 1}/{pages}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- FilterChips
export interface FilterOption<T extends string = string> {
  value: T;
  label: ReactNode;
  count?: number;
}

/** Single-choice filter chips with counts (Fire · HVAC · …). */
export function FilterChips<T extends string = string>({ value, options, onChange, label }: { value: T; options: FilterOption<T>[]; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="filter-chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className="fchip" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="n">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- DataTable
export interface Column<T> {
  key: string;
  label: ReactNode;
  /** a grid track: rem, max(rem, px) for floored labels, or minmax(0,1fr) for the flexible column */
  width: string;
  align?: "start" | "end" | "center";
  render: (row: T) => ReactNode;
  className?: string;
  sortable?: boolean;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** the selected row's key: accent-soft */
  selected?: string | null;
  onSelect?: (row: T) => void;
  /** what to show with no rows: text, or EmptyState props */
  empty?: ReactNode | EmptyStateProps;
  /** row height in rem (by default row-h, which is taller in the comfortable density) */
  rowRem?: number;
  dense?: boolean;
  sort?: { key: string; dir: "asc" | "desc" };
  onSort?: (key: string) => void;
  /** FilterChips above the table */
  filters?: { value: string; options: FilterOption[]; onChange: (v: string) => void };
  /** the table's accessible name ("Active alarms"): screen readers announce it on entering the table */
  label: string;
  /** after the page dots (export, add) */
  footer?: ReactNode;
  /** "214 rows"; false to hide */
  count?: ((n: number) => ReactNode) | false;
}

const ALIGN: Record<NonNullable<Column<unknown>["align"]>, string> = { start: "", end: "r", center: "text-center" };
const isEmptyProps = (e: unknown): e is EmptyStateProps => !!e && typeof e === "object" && !("$$typeof" in (e as object)) && ("title" in (e as object) || "body" in (e as object));

/** Records in fixed-height rows that page instead of scrolling: as many rows as fit, page dots below. */
export function DataTable<T>({ columns, rows, rowKey, selected, onSelect, empty = "No records", rowRem, dense, sort, onSort, filters, label, footer, count }: DataTableProps<T>) {
  const [ref, size] = useSize<HTMLDivElement>();
  const [page, setPage] = useState(0);
  // Rows are row-h tall (as the header row is) unless rowRem says otherwise. row-h depends on the density, so the header
  // is measured after each render: a density switch changes no size the table observes.
  const head = useRef<HTMLDivElement>(null);
  const [rowPx, setRowPx] = useState(0);
  useLayoutEffect(() => {
    const px = rowRem ? rowRem * rootPx() : (head.current?.getBoundingClientRect().height ?? 0);
    if (px > 0 && Math.abs(px - rowPx) > 0.25) setRowPx(px);
  });
  const per = Math.max(1, Math.floor(size.h / (rowPx || (rowRem ?? 2.25) * rootPx())));
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const p = Math.min(page, pages - 1);
  useEffect(() => {
    if (page !== p) setPage(p);
  }, [p, page]);
  const slice = useMemo(() => rows.slice(p * per, p * per + per), [rows, p, per]);
  const tpl = columns.map((c) => c.width).join(" ");
  const rowStyle: CSSProperties = { gridTemplateColumns: tpl, ...(rowRem ? { height: `${rowRem}rem` } : {}) };
  // A selectable table is one Tab stop (the grid pattern): the selected row, else the first, takes focus; the arrow keys,
  // Home and End move between the rows of the page and Page Up / Page Down turn the page.
  const pendingFocus = useRef<"first" | "last" | null>(null);
  const focusRow = (i: number) => ref.current?.querySelectorAll<HTMLElement>("[role=row]")[i]?.focus();
  useEffect(() => {
    if (!pendingFocus.current) return;
    focusRow(pendingFocus.current === "first" ? 0 : slice.length - 1);
    pendingFocus.current = null;
  });
  const tabRow = onSelect ? Math.max(0, slice.findIndex((r) => rowKey(r) === selected)) : -1;
  const onKey = (r: T, i: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    const turn = (to: number, at: "first" | "last") => {
      if (to < 0 || to >= pages || to === p) return;
      pendingFocus.current = at;
      setPage(to);
    };
    if (e.key === "Enter" || e.key === " ") onSelect?.(r);
    else if (e.key === "ArrowDown") (i < slice.length - 1 ? focusRow(i + 1) : turn(p + 1, "first"));
    else if (e.key === "ArrowUp") (i > 0 ? focusRow(i - 1) : turn(p - 1, "last"));
    else if (e.key === "Home") focusRow(0);
    else if (e.key === "End") focusRow(slice.length - 1);
    else if (e.key === "PageDown") turn(p + 1, "first");
    else if (e.key === "PageUp") turn(p - 1, "first");
    else return;
    e.preventDefault();
  };
  const countText = count === false ? null : (count ?? ((n: number) => `${n.toLocaleString()} ${n === 1 ? "row" : "rows"}`))(rows.length);
  return (
    <div className="dt">
      {filters && (
        <div className="mb-2 flex-none">
          <FilterChips value={filters.value} options={filters.options} onChange={filters.onChange} label={label ? `Filter ${label.toLowerCase()}` : undefined} />
        </div>
      )}
      {/* the filters and the page dots sit outside the table: a table holds only rows */}
      <div className="dt-grid" role={onSelect ? "grid" : "table"} aria-label={label} aria-rowcount={rows.length + 1}>
      <div ref={head} className="trow head" role="row" aria-rowindex={1} style={{ gridTemplateColumns: tpl }}>
        {columns.map((c) => {
          const sorted = sort?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined;
          return (
            <div key={c.key} role="columnheader" aria-sort={c.sortable ? (sorted ?? "none") : undefined} className={cx(c.align && ALIGN[c.align], c.className)}>
              {c.sortable && onSort ? (
                <button type="button" onClick={() => onSort(c.key)}>
                  {c.label}
                  {sorted === "ascending" ? <ArrowUp className="ic" aria-hidden /> : sorted === "descending" ? <ArrowDown className="ic" aria-hidden /> : null}
                </button>
              ) : (
                c.label
              )}
            </div>
          );
        })}
      </div>
      <div ref={ref} className="dt-body" role="rowgroup">
        {!rows.length
          ? isEmptyProps(empty)
            ? <EmptyState {...empty} />
            : <div className="grid h-full place-items-center px-4 text-center text-xs text-ink-3">{empty as ReactNode}</div>
          : slice.map((r, i) => {
              const k = rowKey(r);
              return (
                <div
                  key={k}
                  role="row"
                  aria-rowindex={p * per + i + 2}
                  aria-selected={onSelect ? selected === k : undefined}
                  tabIndex={onSelect ? (i === tabRow ? 0 : -1) : undefined}
                  onClick={onSelect ? () => onSelect(r) : undefined}
                  onKeyDown={onSelect ? onKey(r, i) : undefined}
                  className={cx("trow", onSelect && "is-clickable", selected === k && "is-selected", dense && "is-dense")}
                  style={rowStyle}
                >
                  {columns.map((c) => (
                    <div key={c.key} role={onSelect ? "gridcell" : "cell"} className={cx(c.align && ALIGN[c.align], c.className)}>
                      {c.render(r)}
                    </div>
                  ))}
                </div>
              );
            })}
      </div>
      </div>
      <div className="dt-foot">
        {countText && <span className="micro">{countText}</span>}
        <div className="flex-1">
          <PageDots page={p} pages={pages} onPage={setPage} />
        </div>
        {footer}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- ListRow
export interface ListRowProps extends Omit<HTMLAttributes<HTMLElement>, "onClick" | "children"> {
  /** opens or selects what the row shows */
  onClick?: () => void;
  selected?: boolean;
  /** an abnormal row: the soft tint of its tone (a zone in alarm) */
  tone?: "p1" | "p2" | "p3" | "p4" | "fault";
  /** a clickable row that can't be picked now (a sixth pen when five are drawn) */
  disabled?: boolean;
  /** a short summary list in a context panel (DALI lines, lamp failures): control-xs tall in either density, so the
   *  panel keeps its layout on a tablet; paged lists and tables keep row-h */
  dense?: boolean;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}

/** One row of a short or paged list (devices, groups, zones): the DataTable row look without the table. At least row-h
 *  tall, so paged lists count it exactly (usePaged measures it); a button when it opens or selects something. */
export function ListRow({ onClick, selected, tone, disabled, dense, className, children, ref, ...rest }: ListRowProps) {
  const cls = cx("list-row", onClick && "is-clickable", selected && "is-selected", dense && "is-dense", tone && `tone-${tone}`, className);
  return onClick ? (
    <button ref={ref as Ref<HTMLButtonElement>} type="button" className={cls} aria-pressed={selected} disabled={disabled} onClick={onClick} {...rest}>
      {children}
    </button>
  ) : (
    <div ref={ref as Ref<HTMLDivElement>} className={cls} {...rest}>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- AlarmRow
export interface AlarmRowProps {
  alarm: Alarm;
  /** device tag and room, shown after the message */
  place?: ReactNode;
  /** the time ages are counted from (the simulation clock) */
  now: number;
  onOpen?: () => void;
  /** shown while the alarm is unacknowledged */
  onAck?: () => void;
  /** place on its own line (taller rows in cards) instead of after the message */
  stacked?: boolean;
  className?: string;
}

/** One alarm: priority mark, message and place, age, and its own Ack. Maintenance and disablement items are quiet. */
export function AlarmRow({ alarm: a, place, now, onOpen, onAck, stacked, className }: AlarmRowProps) {
  const unack = a.state === "UNACK_ACTIVE" || a.state === "UNACK_RTN";
  if (a.category) {
    return (
      <div className={cx("alarm-row is-maint", className)}>
        {a.category === "maintenance" ? <Wrench className="ic" aria-hidden /> : <Ban className="ic" aria-hidden />}
        <span className="msg">{a.message}</span>
        <span className="micro">{a.wo ?? (a.category === "maintenance" ? "Maintenance" : "Disabled")}</span>
        <span />
      </div>
    );
  }
  const state = a.state === "UNACK_ACTIVE" ? "unack" : a.state === "UNACK_RTN" ? "rtn-unack" : "acked";
  const text = (
    <>
      <b>{a.message}</b>
      {place && (stacked ? <span className="place">{place}</span> : <span className="place"> · {place}</span>)}
    </>
  );
  return (
    <div className={cx("alarm-row", !unack && "is-acked", stacked && "is-stacked", onOpen && "is-clickable", className)}>
      <PriorityMark priority={a.priority as Priority} state={state} size="sm" />
      {onOpen ? (
        <button type="button" className="msg alarm-open" onClick={onOpen}>
          {text}
        </button>
      ) : (
        <span className="msg">{text}</span>
      )}
      <span className="age">{ago(a.activeAt, now)}</span>
      {unack && onAck ? (
        <Button size="sm" aria-label={`Acknowledge: ${a.message}`} onClick={onAck}>
          Ack
        </Button>
      ) : (
        <span />
      )}
    </div>
  );
}
