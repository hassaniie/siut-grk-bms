import type { Alarm, Priority } from "@bms/shared";
import type { AlarmRecord } from "./alarms";

/**
 * Alarm-system KPIs (F4), measured the way ISA-18.2 and EEMUA 191 judge an alarm system: how many alarms an operator
 * gets per 10 minutes (target 1 or fewer), how often that becomes a flood (more than 10), what stands (active over
 * 24 h), what chatters (3 or more activations of one alarm within 10 minutes), the alarms that cause most of the
 * load, and how long alarms wait for acknowledgement and take to clear. Maintenance and disablement items are not
 * operator alarms and are left out.
 */
export interface AlarmKpis {
  from: number;
  to: number;
  /** activations in the range */
  total: number;
  perTenMin: { avg: number; peak: number };
  floods: { windows: number; pctTime: number };
  standing: number;
  chattering: { id: string; message: string; device: string; activations: number }[];
  top: { id: string; code?: string; message: string; device: string; activations: number; share: number }[];
  /** share of the top 10 in all activations */
  topShare: number;
  byPriority: Record<Priority, number>;
  ackSeconds: { median: number | null; mean: number | null; p1Median: number | null; p1Within60: number | null };
  clearMinutes: { median: number | null; mean: number | null };
  /** bucketed series for a chart: the busiest 10-minute window in each bucket */
  series: { t: number; n: number }[];
  bucketMin: number;
}

const TEN = 10 * 60_000;
const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

/** `isAlert`: maintenance and disablement items to leave out (records from before an alarm was re-categorised included) */
export function alarmKpis(history: AlarmRecord[], active: Alarm[], from: number, to: number, now: number, isAlert: (a: Alarm) => boolean = (a) => Boolean(a.category)): AlarmKpis {
  const all: (Alarm & { closedAt?: number })[] = [...history, ...active].filter((a) => !isAlert(a) && a.activeAt >= from && a.activeAt <= to);
  const nBins = Math.max(1, Math.ceil((to - from) / TEN));
  const bins = new Array<number>(nBins).fill(0);
  let total = 0;
  for (const a of all) {
    const i = Math.min(nBins - 1, Math.floor((a.activeAt - from) / TEN));
    bins[i] += Math.max(1, a.count);
    total += Math.max(1, a.count);
  }
  const flooded = bins.filter((n) => n > 10).length;

  // chattering: one alarm activated 3 or more times within 10 minutes
  const times = new Map<string, { a: Alarm; t: number[] }>();
  for (const a of all) {
    const e = times.get(a.id) ?? { a, t: [] };
    for (let k = 0; k < Math.max(1, a.count); k++) e.t.push(a.activeAt);
    times.set(a.id, e);
  }
  const chattering: AlarmKpis["chattering"] = [];
  for (const [id, e] of times) {
    const t = e.t.sort((x, y) => x - y);
    let hit = false;
    for (let i = 2; i < t.length && !hit; i++) hit = t[i] - t[i - 2] <= TEN;
    if (hit) chattering.push({ id, message: e.a.message, device: e.a.device, activations: t.length });
  }

  const ranked = [...times.entries()].map(([id, e]) => ({ id, code: e.a.code, message: e.a.message, device: e.a.device, activations: e.t.length })).sort((x, y) => y.activations - x.activations);
  const top = ranked.slice(0, 10).map((x) => ({ ...x, share: total ? Math.round((x.activations / total) * 1000) / 10 : 0 }));
  const byPriority = { 1: 0, 2: 0, 3: 0, 4: 0 } as Record<Priority, number>;
  for (const a of all) byPriority[a.priority] += Math.max(1, a.count);

  const ack = all.filter((a) => a.ackAt && a.ackAt >= a.activeAt).map((a) => (a.ackAt! - a.activeAt) / 1000);
  const p1Ack = all.filter((a) => a.priority === 1 && a.ackAt && a.ackAt >= a.activeAt).map((a) => (a.ackAt! - a.activeAt) / 1000);
  const clear = all.filter((a) => a.rtnAt && a.rtnAt >= a.activeAt).map((a) => (a.rtnAt! - a.activeAt) / 60_000);

  // chart: the busiest 10-minute window per bucket (10 min over a day, 1 h over a week, 6 h over a month)
  const bucketMin = to - from <= 2 * 86400_000 ? 10 : to - from <= 10 * 86400_000 ? 60 : 360;
  const per = bucketMin / 10;
  const series: AlarmKpis["series"] = [];
  for (let i = 0; i < nBins; i += per) series.push({ t: from + i * TEN, n: Math.max(...bins.slice(i, i + per)) });

  return {
    from,
    to,
    total,
    perTenMin: { avg: Math.round((total / nBins) * 100) / 100, peak: Math.max(0, ...bins) },
    floods: { windows: flooded, pctTime: Math.round((flooded / nBins) * 1000) / 10 },
    standing: active.filter((a) => !isAlert(a) && a.state !== "UNACK_RTN" && a.state !== "SHELVED" && now - a.activeAt > 86400_000).length,
    chattering,
    top,
    topShare: total ? Math.round((top.reduce((s, x) => s + x.activations, 0) / total) * 1000) / 10 : 0,
    byPriority,
    ackSeconds: { median: r1(median(ack)), mean: r1(mean(ack)), p1Median: r1(median(p1Ack)), p1Within60: p1Ack.length ? Math.round((p1Ack.filter((s) => s <= 60).length / p1Ack.length) * 100) : null },
    clearMinutes: { median: r1(median(clear)), mean: r1(mean(clear)) },
    series,
    bucketMin,
  };
}
