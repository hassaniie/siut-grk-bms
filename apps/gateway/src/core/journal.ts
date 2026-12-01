import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditBreak, AuditCheck, AuditStatus } from "@bms/shared";

/**
 * Append-only, hash-chained audit journal: one JSON line per record, one file per site-local day
 * (`data/journal/2026-11-24.jsonl`). Every record carries the signature of the record before it, signed with a
 * per-installation key (HMAC-SHA256), so an edited, deleted, inserted or reordered line breaks the chain at
 * that point and `check()` says where. It is the gateway's durable record of events (sign-ins, commands,
 * acknowledgements, alarms, automation), closed alarms and closed incidents; PostgreSQL can replace the store
 * later without changing what is recorded.
 *
 * Line format: the record's JSON with `h` as its last field, where `h` signs everything before it:
 *   {"n":12,"at":<wall ms>,"t":<plant ms>,"type":"event","data":{...},"prev":"<h of record 11>","h":"<64 hex>"}
 */
export type JournalType = "event" | "alarm" | "incident" | "outage" | "workorder" | "shift" | "escalation";

export interface JournalRecord<T = unknown> {
  /** sequence number across all files, from 1 */
  n: number;
  /** wall-clock time it was written */
  at: number;
  /** plant (simulation) time of what it records */
  t: number;
  type: JournalType;
  data: T;
  prev: string;
  h: string;
}

export type JournalBreak = AuditBreak;
export type JournalCheck = AuditCheck;

const GENESIS = "0".repeat(64);
/** `,"h":"` + 64 hex digits + `"}` */
const TAIL = 72;
const FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
/** site-local (PKT, UTC+5) date of a wall-clock time: one file per operating day */
const dayOf = (at: number) => new Date(at + 5 * 3600_000).toISOString().slice(0, 10);

export class Journal {
  private fd: number | null = null;
  private day = "";
  private n = 0;
  private head = GENESIS;
  /** the most recent full check (startup or on request) */
  lastCheck: JournalCheck | null = null;
  /** set while records cannot be written (disk full, permissions); cleared by the next good write */
  error: string | null = null;

  constructor(readonly dir: string, private key: string) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private sign(s: string) {
    return crypto.createHmac("sha256", this.key).update(s).digest("hex");
  }
  private files() {
    return fs.readdirSync(this.dir).filter((f) => FILE.test(f)).sort();
  }

  /**
   * Read every file, oldest first, and check the chain. Records whose own signature holds are handed to `visit`
   * (so a damaged line never feeds restored state); a break is reported once and the check carries on from it.
   */
  check(visit?: (r: JournalRecord) => void): JournalCheck {
    const t0 = Date.now();
    const files = this.files();
    const breaks: JournalBreak[] = [];
    const brk = (file: string, line: number, reason: string) => void (breaks.length < 50 && breaks.push({ file, line, reason }));
    let prev = GENESIS, n = 0, records = 0;
    let firstAt: number | undefined, lastAt: number | undefined;
    for (const f of files) {
      const lines = fs.readFileSync(path.join(this.dir, f), "utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const framed = line.length > TAIL && line.endsWith('"}') && line.slice(-TAIL, -66) === ',"h":"';
        const body = framed ? line.slice(0, -TAIL) + "}" : "";
        const h = framed ? line.slice(-66, -2) : "";
        let r: JournalRecord | null = null;
        try {
          r = framed ? ({ ...JSON.parse(body), h } as JournalRecord) : null;
        } catch {
          r = null;
        }
        if (!r || typeof r.n !== "number" || typeof r.prev !== "string") {
          brk(f, i + 1, "Unreadable line: a write cut short, or edited by hand");
          continue;
        }
        records++;
        if (r.n !== n + 1 || r.prev !== prev) {
          brk(f, i + 1, r.n > n + 1 ? `Records ${n + 1}–${r.n - 1} are missing` : r.n <= n ? `Record ${r.n} is out of order or repeated` : `Record ${r.n} does not follow the record before it`);
        }
        if (this.sign(body) !== h) brk(f, i + 1, `Record ${r.n} was altered: its signature does not match`);
        else {
          firstAt ??= r.at;
          lastAt = r.at;
          visit?.(r);
        }
        // carry on from what this line claims, so one damaged record is reported once, not for every line after it
        prev = h;
        n = r.n;
      }
    }
    const c: JournalCheck = { ok: breaks.length === 0, records, files: files.length, n, head: prev, firstAt, lastAt, breaks, checkedAt: Date.now(), ms: Date.now() - t0 };
    this.lastCheck = c;
    return c;
  }

  /** check the journal and continue its chain; call once at startup, before the first append */
  open(visit?: (r: JournalRecord) => void): JournalCheck {
    const c = this.check(visit);
    this.n = c.n;
    this.head = c.head;
    return c;
  }

  /** write one record (synchronously, so a crash right after an action cannot lose its record) */
  append(type: JournalType, data: unknown, t: number) {
    const at = Date.now();
    try {
      const day = dayOf(at);
      if (this.fd === null || day !== this.day) this.roll(day);
      const body = JSON.stringify({ n: this.n + 1, at, t, type, data, prev: this.head });
      const h = this.sign(body);
      fs.writeSync(this.fd!, body.slice(0, -1) + `,"h":"${h}"}\n`);
      this.n++;
      this.head = h;
      this.error = null;
    } catch (e) {
      if (!this.error) console.error("[bms-gateway] audit journal write failed:", e);
      this.error = e instanceof Error ? e.message : String(e);
      this.fd = null; // reopen on the next write
    }
  }

  private roll(day: string) {
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {}
    }
    this.fd = fs.openSync(path.join(this.dir, `${day}.jsonl`), "a+", 0o600);
    // a line cut short by a crash must not swallow the next record
    const size = fs.fstatSync(this.fd).size;
    if (size > 0) {
      const b = Buffer.alloc(1);
      fs.readSync(this.fd, b, 0, 1, size - 1);
      if (b[0] !== 10) fs.writeSync(this.fd, "\n");
    }
    this.day = day;
  }

  status(): AuditStatus {
    return { records: this.n, head: this.head, error: this.error, check: this.lastCheck };
  }

  close() {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
  }
}

/** A small JSON file replaced atomically (write a temporary file, then rename), for state kept across restarts. */
export class StateFile<T> {
  constructor(readonly file: string) {}
  read(): T | null {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as T;
    } catch {
      return null;
    }
  }
  write(v: T) {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
