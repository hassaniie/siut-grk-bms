import crypto from "node:crypto";
import type { SessionInfo, UserInfo } from "@bms/shared";

/**
 * Server-side sessions (S4). A signed-in console holds a session id inside its token; the token is only good while
 * its session is here, so signing out (or an administrator ending a session) takes effect at once, on every request
 * and socket. Sessions are kept with the restart state, so a gateway restart does not sign anyone out.
 *
 * Idle control: a console with no user input for `idleMs` keeps its live view and can still acknowledge alarms, but
 * must confirm the user (password, or one click for a demo role) before its next control command.
 */
export interface Session extends SessionInfo {
  expiresAt: number;
  /** input arrived after an idle stretch: control waits until the user is confirmed */
  locked?: boolean;
}

export class SessionStore {
  private map = new Map<string, Session>();
  private listeners: ((s: Session) => void)[] = [];

  constructor(private ttlMs: number, public idleMs: number) {}

  create(u: UserInfo, ip?: string, demo = false): Session {
    const now = Date.now();
    const s: Session = { sid: crypto.randomBytes(18).toString("base64url"), username: u.username, name: u.name, role: u.role, ip, createdAt: now, lastInput: now, expiresAt: now + this.ttlMs, demo: demo || undefined };
    this.map.set(s.sid, s);
    this.prune(now);
    return s;
  }
  get(sid?: string | null): Session | undefined {
    if (!sid) return undefined;
    const s = this.map.get(sid);
    if (s && s.expiresAt <= Date.now()) {
      this.map.delete(sid);
      return undefined;
    }
    return s;
  }
  /**
   * The user did something at this console. Input that ends an idle stretch does not reopen control by itself (the
   * click that sends a command always arrives first): it locks control until the user is confirmed.
   */
  touch(sid: string) {
    const s = this.get(sid);
    if (!s) return;
    const now = Date.now();
    if (this.idleMs > 0 && now - s.lastInput > this.idleMs) s.locked = true;
    s.lastInput = now;
  }
  /** control needs the user confirmed: idle past the limit, or input arrived after such a stretch (0 = never) */
  idle(sid: string): boolean {
    const s = this.get(sid);
    if (!s || this.idleMs <= 0) return false;
    return Boolean(s.locked) || Date.now() - s.lastInput > this.idleMs;
  }
  /** the user was confirmed (password, or one click for a demo role) */
  confirm(sid: string) {
    const s = this.get(sid);
    if (!s) return;
    s.locked = false;
    s.lastInput = Date.now();
  }
  revoke(sid: string): Session | undefined {
    const s = this.map.get(sid);
    if (!s) return undefined;
    this.map.delete(sid);
    for (const l of this.listeners) l(s);
    return s;
  }
  /** called when a session ends (its sockets are closed) */
  onRevoke(l: (s: Session) => void) {
    this.listeners.push(l);
  }
  list(): Session[] {
    this.prune(Date.now());
    return [...this.map.values()].sort((a, b) => b.lastInput - a.lastInput);
  }
  private prune(now: number) {
    for (const [k, s] of this.map) if (s.expiresAt <= now) this.map.delete(k);
  }
  /** restart state */
  save(): Session[] {
    return this.list();
  }
  restore(list: Session[] | undefined) {
    const now = Date.now();
    for (const s of list ?? []) if (s?.sid && typeof s.expiresAt === "number" && s.expiresAt > now) this.map.set(s.sid, s);
  }
}
