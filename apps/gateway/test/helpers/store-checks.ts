import { expect } from "vitest";
import { type HistoryBackend, stepBuckets } from "../../src/core/store";

/** the same checks for every history store: SQLite here, PostgreSQL in test/pg.test.ts */
export async function exerciseStore(s: HistoryBackend) {
  const t0 = Date.parse("2026-11-25T00:00:00Z");
  await s.record(t0, [{ key: "a", v: 20, res: 0.1 }]);
  await s.record(t0 + 30_000, [{ key: "a", v: 20.05, res: 0.1 }]); // within the resolution: not written
  await s.record(t0 + 60_000, [{ key: "a", v: 21, res: 0.1 }]);
  await s.record(t0 + 16 * 60_000, [{ key: "a", v: 21, res: 0.1 }]); // unchanged, but the last row is 15 min old
  expect((await s.raw("a", t0, t0 + 3600_000)).map((r) => r.v)).toEqual([20, 21, 21]);
  // 20 for the first minute, 21 for the second
  expect(stepBuckets(await s.raw("a", t0, t0 + 120_000), [t0], 120_000, t0 + 3600_000, false)[0]).toBeCloseTo(20.5);
  expect(stepBuckets(await s.raw("a", t0 - 60_000, t0 + 60_000), [t0 - 60_000], 60_000, t0 + 3600_000, false)[0]).toBeNull(); // before the first row
  await s.rewind(t0 + 60_000);
  expect((await s.raw("a", t0, t0 + 3600_000)).map((r) => r.t - t0)).toEqual([0, 60_000]);
  await s.rollupHour(t0, [{ key: "a", avg: 20.6, min: 20, max: 21, n: 120 }]);
  expect((await s.hourly("a", t0, t0 + 3600_000))[0]).toMatchObject({ avg: 20.6, min: 20, max: 21 });
  expect(await s.first("a")).toBe(t0);
  expect(await s.first("never-recorded")).toBeNull();
  await s.prune(t0 + 40 * 86400_000); // raw kept 31 days, hourly 5 years
  expect(await s.raw("a", t0, t0 + 3600_000)).toHaveLength(0);
  expect(await s.hourly("a", t0, t0 + 3600_000)).toHaveLength(1);
  const st = await s.stats();
  expect(st.hourRows).toBeGreaterThanOrEqual(1);
  expect(s.health().state).toBe("ok");
}

