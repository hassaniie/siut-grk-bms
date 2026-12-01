import pg from "pg";
import type { HistoryBackend, HourInput, HourRow, Sample, StoreHealth, StoreStats } from "./store";
import { HOUR_YEARS, RAW_DAYS } from "./store";

/**
 * The historian on PostgreSQL, with TimescaleDB when the server has it (S9). Same layout and behaviour as the built-in
 * SQLite store (store.ts), in a schema of its own (`bms`) so it can share a database:
 * - bms.raw: values on change (by more than the display resolution) with a 15-minute heartbeat;
 * - bms.h1: hourly average, minimum and maximum, from the complete 30-second samples (written by the gateway);
 * - bms.pts: stable numbers for point ids.
 * With TimescaleDB both tables are hypertables, raw is compressed after 7 days, and retention policies keep raw 31 days
 * and hourly 5 years. Without it, plain tables with time indexes, pruned by the gateway.
 *
 * The database being unreachable never stops the gateway: rows wait in memory (500,000 by default, several hours) and
 * are written when it answers again; past the limit the oldest are dropped and counted. The historian's state is a
 * point of the "BMS gateway" device, alarmed when history is not reaching the database (SY-301).
 */
const HEARTBEAT_MS = 15 * 60_000;
const BATCH = 5000;
/** the database answers but our tables are not there (a rebuilt server, a restore, someone dropped them) */
const schemaGone = (e: unknown) => ["42P01", "3F000"].includes((e as { code?: string }).code ?? "");

/** where a connection string points, without its password */
export function describePg(url: string) {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return "postgres";
  }
}

export interface PgStoreOpts {
  maxQueue?: number;
  poolSize?: number;
  /** set false where the gateway's database user may not create extensions or policies (a DBA ran sql/timescale.sql) */
  manageTimescale?: boolean;
  log?: (msg: string) => void;
}

export class PgHistoryStore implements HistoryBackend {
  readonly kind = "postgres" as const;
  readonly where: string;
  timescale = false;
  private pool: pg.Pool;
  private ids = new Map<string, number>();
  private last = new Map<string, { v: number; t: number }>();
  private firstAt = new Map<string, number | null>();
  private rawQ: { key: string; t: number; v: number }[] = [];
  private hourQ: { key: string; t: number; r: HourInput }[] = [];
  private schemaOk = false;
  private migrating: Promise<void> | null = null;
  private state: StoreHealth["state"] = "buffering";
  private detail = "connecting";
  private dropped = 0;
  private log: (msg: string) => void;

  constructor(url: string, private opts: PgStoreOpts = {}) {
    this.where = describePg(url);
    this.log = opts.log ?? ((m) => console.log(`[bms-gateway] historian: ${m}`));
    this.pool = new pg.Pool({ connectionString: url, max: opts.poolSize ?? 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30_000, application_name: "bms-gateway" });
    // an idle connection dropped by the server: noted, and the next request reconnects
    this.pool.on("error", (e) => this.fail(e));
  }

  private fail(e: unknown) {
    this.detail = (e as Error).message;
    this.state = this.rawQ.length || this.hourQ.length ? "buffering" : "down";
    // after an outage the database may not be the one we left (restarted empty, restored from a backup): point numbers
    // are looked up again, and the tables are created again when they are gone
    this.ids.clear();
    this.firstAt.clear();
    if (schemaGone(e)) this.schemaOk = false;
  }

  /** the schema, created once (and tried again after a failure) */
  private async ensure() {
    if (this.schemaOk) return;
    this.migrating ??= this.migrate().finally(() => (this.migrating = null));
    await this.migrating;
  }
  private async migrate() {
    const c = await this.pool.connect();
    try {
      await c.query(`create schema if not exists bms`);
      await c.query(`create table if not exists bms.pts (id serial primary key, key text not null unique)`);
      await c.query(`create table if not exists bms.raw (pid int not null, t timestamptz not null, v double precision, primary key (pid, t))`);
      await c.query(`create table if not exists bms.h1 (pid int not null, t timestamptz not null, avg double precision, min double precision, max double precision, n int, primary key (pid, t))`);
      // TimescaleDB: already enabled by a DBA, or enabled here when the user may
      const enabled = (await c.query(`select 1 from pg_extension where extname = 'timescaledb'`)).rowCount;
      if (enabled) this.timescale = true;
      else if (this.opts.manageTimescale !== false && (await c.query(`select 1 from pg_available_extensions where name = 'timescaledb'`)).rowCount) {
        try {
          await c.query(`create extension if not exists timescaledb`);
          this.timescale = true;
        } catch (e) {
          this.log(`TimescaleDB is installed but could not be enabled (${(e as Error).message}); plain tables are used. A DBA can run sql/timescale.sql.`);
        }
      }
      if (this.timescale && this.opts.manageTimescale !== false) {
        for (const sql of [
          `select create_hypertable('bms.raw', 't', chunk_time_interval => interval '1 day', if_not_exists => true, migrate_data => true)`,
          `select create_hypertable('bms.h1', 't', chunk_time_interval => interval '30 days', if_not_exists => true, migrate_data => true)`,
          `alter table bms.raw set (timescaledb.compress, timescaledb.compress_segmentby = 'pid', timescaledb.compress_orderby = 't')`,
          `select add_compression_policy('bms.raw', interval '7 days', if_not_exists => true)`,
          `select add_retention_policy('bms.raw', interval '${RAW_DAYS} days', if_not_exists => true)`,
          `select add_retention_policy('bms.h1', interval '${HOUR_YEARS} years', if_not_exists => true)`,
        ]) {
          try {
            await c.query(sql);
          } catch (e) {
            this.log(`${sql.slice(0, 60)}…: ${(e as Error).message}`);
          }
        }
      }
      if (!this.timescale) {
        await c.query(`create index if not exists bms_raw_t on bms.raw (t)`);
        await c.query(`create index if not exists bms_h1_t on bms.h1 (t)`);
      }
      this.schemaOk = true;
      this.log(`connected to ${this.where}${this.timescale ? " (TimescaleDB)" : " (PostgreSQL, no TimescaleDB)"}`);
    } finally {
      c.release();
    }
  }

  /** numbers for point ids, created as needed */
  private async pids(keys: string[]) {
    // a map of its own for this batch: the cache may be cleared meanwhile (a dropped connection)
    const out = new Map<string, number>();
    const missing: string[] = [];
    for (const k of keys) {
      const id = this.ids.get(k);
      if (id === undefined) missing.push(k);
      else out.set(k, id);
    }
    if (missing.length) {
      await this.pool.query(`insert into bms.pts (key) select unnest($1::text[]) on conflict (key) do nothing`, [missing]);
      const r = await this.pool.query<{ id: number; key: string }>(`select id, key from bms.pts where key = any($1::text[])`, [missing]);
      for (const row of r.rows) {
        this.ids.set(row.key, row.id);
        out.set(row.key, row.id);
      }
    }
    return out;
  }
  private async pidOf(key: string) {
    if (this.ids.has(key)) return this.ids.get(key)!;
    const r = await this.pool.query<{ id: number }>(`select id from bms.pts where key = $1`, [key]);
    if (r.rows[0]) this.ids.set(key, r.rows[0].id);
    return r.rows[0]?.id ?? null;
  }

  /** what is waiting, written in batches; on failure it stays queued for the next attempt */
  private async flush(again = true): Promise<void> {
    if (!this.rawQ.length && !this.hourQ.length) return;
    try {
      await this.ensure();
      while (this.rawQ.length) {
        const batch = this.rawQ.slice(0, BATCH);
        const ids = await this.pids([...new Set(batch.map((r) => r.key))]);
        await this.pool.query(
          `insert into bms.raw (pid, t, v) select * from unnest($1::int[], $2::timestamptz[], $3::float8[]) on conflict (pid, t) do update set v = excluded.v`,
          [batch.map((r) => ids.get(r.key)), batch.map((r) => new Date(r.t)), batch.map((r) => r.v)],
        );
        this.rawQ.splice(0, batch.length);
      }
      while (this.hourQ.length) {
        const batch = this.hourQ.slice(0, BATCH);
        const ids = await this.pids([...new Set(batch.map((r) => r.key))]);
        await this.pool.query(
          `insert into bms.h1 (pid, t, avg, min, max, n) select * from unnest($1::int[], $2::timestamptz[], $3::float8[], $4::float8[], $5::float8[], $6::int[])
           on conflict (pid, t) do update set avg = excluded.avg, min = excluded.min, max = excluded.max, n = excluded.n`,
          [batch.map((r) => ids.get(r.key)), batch.map((r) => new Date(r.t)), batch.map((r) => r.r.avg), batch.map((r) => r.r.min), batch.map((r) => r.r.max), batch.map((r) => r.r.n)],
        );
        this.hourQ.splice(0, batch.length);
      }
      if (this.state !== "ok" && this.detail !== "connecting") {
        // back after an outage: the next sample writes every point's value, so the database has the whole picture again
        // even when it is not the one we left (rebuilt empty, restored from a backup)
        this.last.clear();
        this.log(`writing again (${this.where})`);
      }
      this.state = "ok";
      this.detail = "";
    } catch (e) {
      const gone = schemaGone(e);
      if (gone) this.log(`the history tables are missing on ${this.where}; creating them again`);
      else if (this.state === "ok") this.log(`database not reachable, holding history in memory: ${(e as Error).message}`);
      this.fail(e);
      if (gone && again) return this.flush(false);
    }
  }
  private trim() {
    const max = this.opts.maxQueue ?? 500_000;
    if (this.rawQ.length > max) {
      const n = this.rawQ.length - max;
      this.rawQ.splice(0, n);
      this.dropped += n;
    }
  }

  async record(t: number, samples: Sample[]): Promise<number> {
    let n = 0;
    for (const s of samples) {
      if (!Number.isFinite(s.v)) continue;
      const prev = this.last.get(s.key);
      if (prev && Math.abs(s.v - prev.v) < Math.max(s.res, 1e-9) && t - prev.t < HEARTBEAT_MS && t > prev.t) continue;
      this.rawQ.push({ key: s.key, t: Math.round(t), v: s.v });
      this.last.set(s.key, { v: s.v, t });
      if (this.firstAt.get(s.key) === null) this.firstAt.delete(s.key);
      n++;
    }
    this.trim();
    await this.flush();
    return n;
  }

  async rollupHour(hourStart: number, rows: HourInput[]): Promise<void> {
    for (const r of rows) if (r.n > 0 && Number.isFinite(r.avg)) this.hourQ.push({ key: r.key, t: Math.round(hourStart), r });
    await this.flush();
  }

  async rewind(t: number): Promise<void> {
    this.rawQ = this.rawQ.filter((r) => r.t <= t);
    this.hourQ = this.hourQ.filter((r) => r.t <= t);
    this.last.clear();
    this.firstAt.clear();
    try {
      await this.ensure();
      await this.pool.query(`delete from bms.raw where t > $1`, [new Date(t)]);
      await this.pool.query(`delete from bms.h1 where t > $1`, [new Date(t)]);
    } catch (e) {
      this.fail(e);
    }
  }

  async raw(key: string, from: number, to: number): Promise<{ t: number; v: number }[]> {
    await this.ensure();
    const id = await this.pidOf(key);
    if (id === null) return [];
    const r = await this.pool.query<{ t: Date; v: number }>(
      `select t, v from (
         (select t, v from bms.raw where pid = $1 and t < $2 order by t desc limit 1)
         union all
         (select t, v from bms.raw where pid = $1 and t >= $2 and t < $3)
       ) x order by t`,
      [id, new Date(from), new Date(to)],
    );
    return r.rows.map((x) => ({ t: x.t.getTime(), v: Number(x.v) }));
  }

  async hourly(key: string, from: number, to: number): Promise<HourRow[]> {
    await this.ensure();
    const id = await this.pidOf(key);
    if (id === null) return [];
    const r = await this.pool.query<{ t: Date; avg: number; min: number; max: number }>(`select t, avg, min, max from bms.h1 where pid = $1 and t >= $2 and t < $3 order by t`, [id, new Date(from), new Date(to)]);
    return r.rows.map((x) => ({ t: x.t.getTime(), avg: Number(x.avg), min: Number(x.min), max: Number(x.max) }));
  }

  async first(key: string): Promise<number | null> {
    if (this.firstAt.has(key)) return this.firstAt.get(key)!;
    await this.ensure();
    const id = await this.pidOf(key);
    if (id === null) {
      this.firstAt.set(key, null);
      return null;
    }
    const r = await this.pool.query<{ t: Date | null }>(`select min(t) as t from bms.raw where pid = $1`, [id]);
    const t = r.rows[0]?.t ? r.rows[0].t.getTime() : null;
    this.firstAt.set(key, t);
    return t;
  }

  /** TimescaleDB's retention policies do this on their own; plain PostgreSQL is pruned here */
  async prune(now: number): Promise<void> {
    if (this.timescale) return;
    try {
      await this.ensure();
      await this.pool.query(`delete from bms.raw where t < $1`, [new Date(now - RAW_DAYS * 86400_000)]);
      await this.pool.query(`delete from bms.h1 where t < $1`, [new Date(now - HOUR_YEARS * 365 * 86400_000)]);
      this.firstAt.clear();
    } catch (e) {
      this.fail(e);
    }
  }

  async stats(): Promise<StoreStats> {
    await this.ensure();
    // row counts: TimescaleDB's estimate or the planner's, exact while the tables are small
    const est = this.timescale
      ? await this.pool.query<{ r: string; h: string }>(`select approximate_row_count('bms.raw') as r, approximate_row_count('bms.h1') as h`)
      : await this.pool.query<{ r: string; h: string }>(`select greatest(0, (select reltuples from pg_class where oid = 'bms.raw'::regclass))::bigint as r, greatest(0, (select reltuples from pg_class where oid = 'bms.h1'::regclass))::bigint as h`);
    let rawRows = Number(est.rows[0]?.r ?? 0), hourRows = Number(est.rows[0]?.h ?? 0);
    if (rawRows < 100_000) rawRows = Number((await this.pool.query<{ n: string }>(`select count(*) as n from bms.raw`)).rows[0].n);
    if (hourRows < 100_000) hourRows = Number((await this.pool.query<{ n: string }>(`select count(*) as n from bms.h1`)).rows[0].n);
    const size = this.timescale
      ? await this.pool.query<{ b: string }>(`select coalesce(hypertable_size('bms.raw'), 0) + coalesce(hypertable_size('bms.h1'), 0) as b`)
      : await this.pool.query<{ b: string }>(`select pg_total_relation_size('bms.raw') + pg_total_relation_size('bms.h1') as b`);
    const since = (await this.pool.query<{ t: Date | null }>(`select min(t) as t from bms.raw`)).rows[0]?.t;
    return { kind: "postgres", where: this.where, bytes: Number(size.rows[0]?.b ?? 0), rawRows, hourRows, since: since ? since.getTime() : null, timescale: this.timescale };
  }

  health(): StoreHealth {
    return { state: this.state, detail: this.detail || undefined, queued: this.rawQ.length + this.hourQ.length, dropped: this.dropped || undefined };
  }

  async close(): Promise<void> {
    await this.flush().catch(() => undefined);
    await this.pool.end().catch(() => undefined);
  }
}
