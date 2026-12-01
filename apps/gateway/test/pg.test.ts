import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { describe, expect, it } from "vitest";
import type { DevicesFile } from "@bms/shared";
import { buildRegistry } from "@bms/shared";
import { SimClock } from "../src/core/clock";
import { History } from "../src/core/history";
import { PgHistoryStore } from "../src/core/store-pg";
import { TagDB } from "../src/core/tagdb";
import { exerciseStore } from "./helpers/store-checks";

// A real PostgreSQL engine (PGlite) inside the test process, reached over a local socket by the same `pg` client the
// gateway uses. It checks the plain PostgreSQL path; TimescaleDB's extras (hypertables, compression, retention policies)
// need a TimescaleDB server.
const here = path.dirname(fileURLToPath(import.meta.url));
const devicesFile = JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/shared/src/config/devices.json"), "utf8")) as DevicesFile;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
/** some sandboxes block the loopback: these tests skip themselves there */
const loopbackTcp = async () => {
  const port = await freePort().catch(() => 0);
  if (!port) return false;
  const srv = net.createServer((c) => c.end());
  await new Promise<void>((r) => srv.listen(port, "127.0.0.1", () => r()));
  const ok = await new Promise<boolean>((r) => {
    const c = net.connect(port, "127.0.0.1");
    c.once("connect", () => { c.destroy(); r(true); });
    c.once("error", () => r(false));
    setTimeout(() => r(false), 800);
  });
  srv.close();
  return ok;
};
async function postgres(port: number) {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 4 });
  await server.start();
  return { db, server, stop: async () => { await server.stop(); await db.close(); } };
}
const url = (port: number) => `postgres://postgres@127.0.0.1:${port}/postgres`;

describe("history on PostgreSQL (S9)", () => {
  it("passes the same checks as the built-in store against a real PostgreSQL", async (ctx) => {
    if (!(await loopbackTcp())) return ctx.skip();
    const port = await freePort();
    const pgsrv = await postgres(port);
    const store = new PgHistoryStore(url(port), { poolSize: 2, log: () => undefined });
    try {
      await exerciseStore(store);
      const st = await store.stats();
      expect(st).toMatchObject({ kind: "postgres", where: `127.0.0.1:${port}/postgres`, timescale: false });
      expect(st.rawRows).toBeGreaterThanOrEqual(0);
      // the schema is the gateway's own: a second store on the same database finds it and the same point numbers
      const again = new PgHistoryStore(url(port), { poolSize: 1, log: () => undefined });
      expect(await again.hourly("a", Date.parse("2026-11-25T00:00:00Z"), Date.parse("2026-11-25T01:00:00Z"))).toHaveLength(1);
      await again.close();
    } finally {
      await store.close();
      await pgsrv.stop();
    }
  }, 60_000);

  it("holds history in memory while the database is unreachable, and writes it when the database answers", async (ctx) => {
    if (!(await loopbackTcp())) return ctx.skip();
    const port = await freePort();
    const store = new PgHistoryStore(url(port), { poolSize: 2, log: () => undefined });
    const t0 = Date.parse("2026-11-25T06:00:00Z");
    let pgsrv: Awaited<ReturnType<typeof postgres>> | null = null;
    try {
      await store.record(t0, [{ key: "b", v: 1, res: 0.1 }]);
      await store.record(t0 + 60_000, [{ key: "b", v: 2, res: 0.1 }]);
      expect(store.health()).toMatchObject({ state: "buffering", queued: 2 });
      await expect(store.raw("b", t0, t0 + 3600_000)).rejects.toThrow(); // reads say so; the historian shows a gap meanwhile
      pgsrv = await postgres(port); // the database comes back
      await store.record(t0 + 120_000, [{ key: "b", v: 3, res: 0.1 }]);
      expect(store.health()).toMatchObject({ state: "ok", queued: 0 });
      expect((await store.raw("b", t0, t0 + 3600_000)).map((r) => r.v)).toEqual([1, 2, 3]);
    } finally {
      await store.close();
      await pgsrv?.stop();
    }
  }, 60_000);

  it("creates its tables again when the database comes back without them (a rebuilt server)", async (ctx) => {
    if (!(await loopbackTcp())) return ctx.skip();
    const port = await freePort();
    let pgsrv = await postgres(port);
    const store = new PgHistoryStore(url(port), { poolSize: 2, log: () => undefined });
    const t0 = Date.parse("2026-11-25T06:00:00Z");
    try {
      await store.record(t0, [{ key: "c", v: 1, res: 0.1 }, { key: "d", v: 5, res: 0.1 }]);
      expect(store.health()).toMatchObject({ state: "ok", queued: 0 });
      await pgsrv.stop(); // the server goes away ...
      await store.record(t0 + 60_000, [{ key: "c", v: 2, res: 0.1 }]);
      expect(store.health()).toMatchObject({ state: "buffering", queued: 1 });
      pgsrv = await postgres(port); // ... and comes back empty
      await store.record(t0 + 120_000, [{ key: "c", v: 3, res: 0.1 }]);
      expect(store.health()).toMatchObject({ state: "ok", queued: 0 });
      // what was held in memory is written; what the old server had went with it
      expect((await store.raw("c", t0, t0 + 3600_000)).map((r) => r.v)).toEqual([2, 3]);
      expect(await store.raw("d", t0, t0 + 3600_000)).toEqual([]);
      // the next sample writes every value, unchanged ones too, so the new database has the whole picture again
      await store.record(t0 + 150_000, [{ key: "c", v: 3, res: 0.1 }, { key: "d", v: 5, res: 0.1 }]);
      expect((await store.raw("d", t0, t0 + 3600_000)).map((r) => r.v)).toEqual([5]);
    } finally {
      await store.close();
      await pgsrv.stop();
    }
  }, 60_000);

  it("serves trends through the historian from PostgreSQL after a restart", async (ctx) => {
    if (!(await loopbackTcp())) return ctx.skip();
    const port = await freePort();
    const pgsrv = await postgres(port);
    const reg = buildRegistry(devicesFile.devices);
    const clock = new SimClock(1);
    const db = new TagDB(reg, () => clock.now());
    const id = "GF.AHU2.HV.AHU02.sat";
    try {
      const s1 = new PgHistoryStore(url(port), { poolSize: 2, log: () => undefined });
      const h1 = new History(reg, db, clock, 30, 12, s1, false);
      // ten minutes of samples, timed in the past (the historian stamps them with the clock)
      clock.jumpTo(Date.now() - 20 * 60_000);
      for (let i = 0; i < 20; i++) {
        db.set(id, 16 + i * 0.1);
        h1.sample();
        clock.jumpTo(clock.now() + 30_000);
      }
      await h1.flushed();
      await s1.close();
      clock.jumpTo(Date.now());
      const s2 = new PgHistoryStore(url(port), { poolSize: 2, log: () => undefined });
      const h2 = new History(reg, db, clock, 30, 12, s2, false);
      const now = clock.now();
      const q = await h2.query([id], now - 20 * 60_000, now - 11 * 60_000, 60_000);
      const vals = q.series[id].filter((v): v is number => v !== null);
      expect(vals.length).toBeGreaterThan(5);
      expect(vals.at(-1)!).toBeGreaterThan(vals[0]);
      await s2.close();
    } finally {
      await pgsrv.stop();
    }
  }, 60_000);
});
