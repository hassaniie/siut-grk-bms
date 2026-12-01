import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserInfo } from "@bms/shared";
import { cookieToken, issueToken, sessionCookie, verifyToken } from "../src/core/auth";
import { SessionStore } from "../src/core/sessions";

const op: UserInfo = { username: "operator", name: "Op", role: "operator" };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-24T05:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("server-side sessions", () => {
  it("binds tokens to a live session: ending the session ends the token", async () => {
    const store = new SessionStore(12 * 3600_000, 30 * 60_000);
    const s = store.create(op, "10.0.0.5");
    const token = await issueToken(op, s.sid);
    const u = await verifyToken(token);
    expect(u?.sid).toBe(s.sid);
    expect(store.get(u!.sid)).toBeDefined();
    const ended: string[] = [];
    store.onRevoke((x) => ended.push(x.sid));
    store.revoke(s.sid);
    expect(ended).toEqual([s.sid]);
    expect(store.get(u!.sid)).toBeUndefined(); // the token still verifies, but its session is gone: refused
  });

  it("locks control after an idle stretch until the user is confirmed, even if input comes first", () => {
    const store = new SessionStore(12 * 3600_000, 30 * 60_000);
    const s = store.create(op);
    vi.advanceTimersByTime(10 * 60_000);
    store.touch(s.sid);
    expect(store.idle(s.sid)).toBe(false); // in use
    vi.advanceTimersByTime(31 * 60_000);
    expect(store.idle(s.sid)).toBe(true); // nobody here
    store.touch(s.sid); // the click that would send the command
    expect(store.idle(s.sid)).toBe(true); // still needs confirming
    store.confirm(s.sid);
    expect(store.idle(s.sid)).toBe(false);
  });

  it("idle confirmation can be turned off", () => {
    const store = new SessionStore(12 * 3600_000, 0);
    const s = store.create(op);
    vi.advanceTimersByTime(5 * 3600_000);
    store.touch(s.sid);
    expect(store.idle(s.sid)).toBe(false);
  });

  it("expires sessions and drops expired ones when restored", () => {
    const store = new SessionStore(3600_000, 0);
    const s = store.create(op);
    const saved = store.save();
    vi.advanceTimersByTime(3600_001);
    expect(store.get(s.sid)).toBeUndefined();
    const again = new SessionStore(3600_000, 0);
    again.restore(saved);
    expect(again.list()).toHaveLength(0);
  });

  it("reads its cookie and nothing else", () => {
    expect(cookieToken("a=1; bms_session=abc.def; b=2")).toBe("abc.def");
    expect(cookieToken("bms_sessionx=1")).toBeNull();
    expect(sessionCookie("t", true, 60)).toMatch(/HttpOnly; SameSite=Strict; Max-Age=60; Secure$/);
  });
});
