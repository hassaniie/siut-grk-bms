import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/**
 * Durable history (S9). The live 12-hour buffer stays in memory for fast trends; everything also goes to an on-disk
 * store so trends and reports survive a restart and reach back weeks and years:
 * - `raw`: each point's value when it changes by more than its display resolution, and at least every 15 minutes
 *   (exception reporting with a heartbeat, as plant historians do), kept 31 days;
 * - `h1`: hourly average, minimum and maximum of every point, from the complete 30-second samples, kept 5 years.
 * This is the layout of the TimescaleDB schema in sql/timescale.sql (a `raw` hypertable and an hourly continuous
 * aggregate): a site that runs PostgreSQL moves to it without changing what the HMI asks for.
 * The store is SQLite, built into Node (no database server to run); its file lives in the gateway's data folder.
 */
export interface StoreStats {
  kind: "sqlite" | "postgres";
  /** where: the SQLite file, or the PostgreSQL host and database (never the password) */
  where: string;
  bytes: number;
  rawRows: number;
  hourRows: number;
  since: number | null;
  /** TimescaleDB features in use (hypertables, compression, retention policies) */
  timescale?: boolean;
}
export interface Sample {
  key: string;
  v: number;
  res: number;
}
export interface HourInput {
  key: string;
  avg: number;
  min: number;
  max: number;
  n: number;
}
/** is the store keeping up: a database that is down buffers what it cannot write (S9) */
export interface StoreHealth {
  state: "ok" | "buffering" | "down";
  detail?: string;
  queued?: number;
  dropped?: number;
}
/**
 * Where history goes. The built-in SQLite store answers at once; the PostgreSQL store over the network. The historian
 * (History) uses only this interface, and serialises its writes so a rewind and the next sample never overtake.
 */
export interface HistoryBackend {
  readonly kind: "sqlite" | "postgres";
  record(t: number, samples: Sample[]): Promise<number>;
  rollupHour(hourStart: number, rows: HourInput[]): Promise<void>;
  rewind(t: number): Promise<void>;
  raw(key: string, from: number, to: number): Promise<{ t: number; v: number }[]>;
  hourly(key: string, from: number, to: number): Promise<HourRow[]>;
  first(key: string): Promise<number | null>;
  prune(now: number): Promise<void>;
  stats(): Promise<StoreStats>;
  health(): StoreHealth;
  close(): Promise<void>;
}
export interface HourRow {
  t: number;
  avg: number;
  min: number;
  max: number;
}

export const RAW_DAYS = 31;
export const HOUR_YEARS = 5;
const HEARTBEAT_MS = 15 * 60_000;

/** the built-in store: SQLite, synchronous underneath */
export class HistoryStore implements HistoryBackend {
  readonly kind = "sqlite" as const;
  private db: DatabaseSync;
  private ids = new Map<string, number>();
  private last = new Map<number, { v: number; t: number }>();
  private firstAt = new Map<number, number | null>();
  private q: Record<"pid" | "addPid" | "raw" | "h1" | "rawRange" | "rawBefore" | "hourRange" | "first", StatementSync>;

  constructor(readonly file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = normal;
      create table if not exists pts (id integer primary key autoincrement, key text not null unique);
      create table if not exists raw (pid integer not null, t integer not null, v real, primary key (pid, t)) without rowid;
      create table if not exists h1 (pid integer not null, t integer not null, avg real, min real, max real, n integer, primary key (pid, t)) without rowid;
    `);
    this.q = {
      pid: this.db.prepare("select id from pts where key = ?"),
      addPid: this.db.prepare("insert or ignore into pts (key) values (?)"),
      raw: this.db.prepare("insert or replace into raw (pid, t, v) values (?, ?, ?)"),
      h1: this.db.prepare("insert or replace into h1 (pid, t, avg, min, max, n) values (?, ?, ?, ?, ?, ?)"),
      rawRange: this.db.prepare("select t, v from raw where pid = ? and t >= ? and t < ? order by t"),
      rawBefore: this.db.prepare("select t, v from raw where pid = ? and t < ? order by t desc limit 1"),
      hourRange: this.db.prepare("select t, avg, min, max from h1 where pid = ? and t >= ? and t < ? order by t"),
      first: this.db.prepare("select min(t) as t from raw where pid = ?"),
    };
  }

  /** the stable number of a point (registry indices move when devices are added; point ids do not) */
  private pid(key: string): number {
    let id = this.ids.get(key);
    if (id !== undefined) return id;
    this.q.addPid.run(key);
    id = Number((this.q.pid.get(key) as { id: number }).id);
    this.ids.set(key, id);
    return id;
  }

  /**
   * One sample of every historised point: a row is written for a point whose value moved by more than `res` (its
   * display resolution; enums and booleans on any change) since its last row, or whose last row is 15 minutes old.
   */
  async record(t: number, samples: Sample[]): Promise<number> {
    return this.recordSync(t, samples);
  }
  recordSync(t: number, samples: Sample[]): number {
    let n = 0;
    this.db.exec("begin");
    try {
      for (const s of samples) {
        if (!Number.isFinite(s.v)) continue;
        const pid = this.pid(s.key);
        const prev = this.last.get(pid);
        if (prev && Math.abs(s.v - prev.v) < Math.max(s.res, 1e-9) && t - prev.t < HEARTBEAT_MS && t > prev.t) continue;
        this.q.raw.run(pid, Math.round(t), s.v);
        this.last.set(pid, { v: s.v, t });
        if (!this.firstAt.get(pid)) this.firstAt.delete(pid);
        n++;
      }
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
    return n;
  }

  /** an hour's average, minimum and maximum per point */
  async rollupHour(hourStart: number, rows: HourInput[]): Promise<void> {
    this.db.exec("begin");
    try {
      for (const r of rows) if (r.n > 0 && Number.isFinite(r.avg)) this.q.h1.run(this.pid(r.key), Math.round(hourStart), r.avg, r.min, r.max, r.n);
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }

  /** the clock went back (a demo time jump, a corrected clock): what was recorded "after" it is withdrawn */
  async rewind(t: number): Promise<void> {
    this.db.prepare("delete from raw where t > ?").run(Math.round(t));
    this.db.prepare("delete from h1 where t > ?").run(Math.round(t));
    this.last.clear();
    this.firstAt.clear();
  }

  /** a point's rows in [from, to), led by the last row before `from` (the value in force when the range starts) */
  async raw(key: string, from: number, to: number): Promise<{ t: number; v: number }[]> {
    const pid = this.ids.get(key) ?? (this.q.pid.get(key) as { id: number } | undefined)?.id;
    if (pid === undefined) return [];
    const before = this.q.rawBefore.get(pid, Math.round(from)) as { t: number; v: number } | undefined;
    const rows = this.q.rawRange.all(pid, Math.round(from), Math.round(to)) as { t: number; v: number }[];
    return before ? [before, ...rows] : rows;
  }
  async hourly(key: string, from: number, to: number): Promise<HourRow[]> {
    const pid = this.ids.get(key) ?? (this.q.pid.get(key) as { id: number } | undefined)?.id;
    if (pid === undefined) return [];
    return this.q.hourRange.all(pid, Math.round(from), Math.round(to)) as unknown as HourRow[];
  }
  /** when the store's record of a point begins (null: nothing yet) */
  async first(key: string): Promise<number | null> {
    const pid = this.ids.get(key) ?? (this.q.pid.get(key) as { id: number } | undefined)?.id;
    if (pid === undefined) return null;
    if (this.firstAt.has(pid)) return this.firstAt.get(pid)!;
    const t = (this.q.first.get(pid) as { t: number | null }).t;
    this.firstAt.set(pid, t ?? null);
    return t ?? null;
  }

  /** drop raw rows older than 31 days and hourly rows older than 5 years */
  async prune(now: number): Promise<void> {
    this.db.prepare("delete from raw where t < ?").run(Math.round(now - RAW_DAYS * 86400_000));
    this.db.prepare("delete from h1 where t < ?").run(Math.round(now - HOUR_YEARS * 365 * 86400_000));
    this.firstAt.clear();
  }

  async stats(): Promise<StoreStats> {
    const count = (sql: string) => Number((this.db.prepare(sql).get() as { n: number }).n);
    let bytes = 0;
    try {
      for (const f of [this.file, `${this.file}-wal`]) if (fs.existsSync(f)) bytes += fs.statSync(f).size;
    } catch {
      /* size unknown */
    }
    const since = (this.db.prepare("select min(t) as t from raw").get() as { t: number | null }).t;
    return { kind: "sqlite", where: this.file, bytes, rawRows: count("select count(*) as n from raw"), hourRows: count("select count(*) as n from h1"), since: since ?? null };
  }
  health(): StoreHealth {
    return { state: "ok" };
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

/**
 * Bucket averages of a step series (a value holds until the next row): time-weighted within each bucket. A bucket
 * before the first row, or after `until`, is null.
 */
export function stepBuckets(rows: { t: number; v: number }[], t0: number[], step: number, until: number, enumLike: boolean): (number | null)[] {
  const out: (number | null)[] = [];
  let i = 0;
  for (const b of t0) {
    const e = Math.min(b + step, until);
    if (!rows.length || e <= rows[0].t || b >= until) {
      out.push(null);
      continue;
    }
    // i: the last row at or before the bucket's start (the value in force), or the first row
    while (i + 1 < rows.length && rows[i + 1].t <= b) i++;
    let acc = 0, dur = 0, lastV = NaN;
    for (let k = i; k < rows.length; k++) {
      const s0 = Math.max(b, rows[k].t);
      if (s0 >= e) break;
      const s1 = Math.min(e, k + 1 < rows.length ? rows[k + 1].t : e);
      if (s1 > s0) {
        acc += rows[k].v * (s1 - s0);
        dur += s1 - s0;
        lastV = rows[k].v;
      }
    }
    out.push(dur > 0 ? (enumLike ? lastV : acc / dur) : null);
  }
  return out;
}
