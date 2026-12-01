import fs from "node:fs";
import type { Channel, Incident, OnCallPerson, OnCallRoster, OutboxMessage, Priority, Registry } from "@bms/shared";
import { ESCALATION_MIN, EXAMPLE_ROSTER, shiftAt, woTeamFor } from "@bms/shared";
import type { EventLog } from "./events";
import type { IncidentManager } from "./incidents";

/**
 * Escalation to on-call staff (F5). An incident nobody acknowledges is passed up, by priority and time: P1 after
 * 2, 5 and 10 minutes to the shift's duty engineer, the lead of the team that fixes it, and the facilities manager;
 * P2 after 10 and 30 minutes to the first two. A condition that has cleared is not escalated further (it still needs
 * acknowledging). When it is acknowledged, everyone who was called hears so.
 *
 * Every message goes to the outbox first. It is delivered only through a messaging gateway the site configures
 * (BMS_NOTIFY_WEBHOOK, which turns a JSON request into SMS, WhatsApp or e-mail) AND only once BMS_NOTIFY_LIVE=true;
 * until then messages are held in the outbox for review, so a demo or a commissioning test never texts anyone.
 */
export interface Notifier {
  /** what the outbox says about delivery */
  describe: string;
  live: boolean;
  send(m: OutboxMessage): Promise<{ ok: true } | { ok: false; error: string }>;
}

/** the default: nothing leaves the building, every message is held in the outbox */
export const outboxOnly = (why = "No messaging gateway configured: messages are held in the outbox"): Notifier => ({
  describe: why,
  live: false,
  send: async () => ({ ok: true }),
});

/** the site's messaging gateway: one JSON POST per message (to, channel, address, text) */
export function webhookNotifier(url: string, token?: string): Notifier {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* shown as given */
  }
  return {
    describe: `Live: messages are sent through ${host}`,
    live: true,
    async send(m) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ id: m.id, to: m.name, channel: m.channel, address: m.address, text: m.text, incident: m.incident }),
          signal: AbortSignal.timeout(5000),
        });
        return res.ok ? { ok: true } : { ok: false, error: `Gateway answered ${res.status}` };
      } catch (e) {
        return { ok: false, error: `Gateway not reached: ${(e as Error).message}` };
      }
    },
  };
}

/** the site's roster from data/oncall.json, or the example roster */
export function loadRoster(file: string): OnCallRoster {
  try {
    if (fs.existsSync(file)) {
      const r = JSON.parse(fs.readFileSync(file, "utf8")) as OnCallRoster;
      if (Array.isArray(r.people) && r.duty && r.leads && r.manager) return { ...r, example: false };
    }
  } catch (e) {
    console.error("[bms-gateway] on-call roster unreadable, using the example roster:", (e as Error).message);
  }
  return EXAMPLE_ROSTER as OnCallRoster;
}

export interface SavedEscalations {
  /** incident id → highest level called */
  levels: Record<string, number>;
  seq: number;
}

const KEEP = 500;
const LEVEL_LABEL = ["", "duty engineer", "team lead", "facilities manager"];
const CH: Record<Channel, string> = { sms: "SMS", whatsapp: "WhatsApp", email: "e-mail" };

export class EscalationEngine {
  /** newest first */
  outbox: OutboxMessage[] = [];
  private levels = new Map<string, number>();
  private seq = 1;
  private listeners: ((m: OutboxMessage, isNew: boolean) => void)[] = [];

  constructor(
    private reg: Registry,
    private incidents: IncidentManager,
    private events: EventLog,
    private now: () => number,
    public roster: OnCallRoster,
    public notifier: Notifier,
  ) {
    // when an escalated incident is acknowledged or closes, the people called hear so
    incidents.onChange((i, removed) => {
      if (this.passive) return;
      const lvl = this.levels.get(i.id);
      if (!lvl) return;
      if (i.acked || removed) {
        this.levels.delete(i.id);
        this.followUp(i, removed && !i.acked ? "closed" : "acknowledged");
      }
    });
  }

  /** a new message, or one whose delivery or response changed (journal both: the latest record of a message wins) */
  onChange(l: (m: OutboxMessage, isNew: boolean) => void) {
    this.listeners.push(l);
  }
  private changed(m: OutboxMessage, isNew = false) {
    for (const l of this.listeners) l(m, isNew);
  }

  person(id: string): OnCallPerson | undefined {
    return this.roster.people.find((p) => p.id === id);
  }
  /** the duty engineer on shift now */
  onDuty() {
    return this.person(this.roster.duty[shiftAt(this.now()).id]);
  }
  /** the people a level calls for an incident */
  callees(i: Incident, level: number): OnCallPerson[] {
    if (level === 1) return [this.onDuty()].filter(Boolean) as OnCallPerson[];
    if (level === 2) {
      const d = i.device ? this.reg.deviceById.get(i.device) : undefined;
      return [this.person(this.roster.leads[woTeamFor(i.system, d?.kind)] ?? this.roster.leads.Facilities)].filter(Boolean) as OnCallPerson[];
    }
    return [this.person(this.roster.manager)].filter(Boolean) as OnCallPerson[];
  }

  /** S7 standby: the instance in control does the calling */
  passive = false;
  /** check every open incident against the policy (call every few seconds) */
  tick() {
    if (this.passive) return;
    const t = this.now();
    for (const i of this.incidents.list()) {
      // only a condition still present calls people out; one that has cleared waits for the control room's acknowledgement
      if (i.acked || i.state !== "active") continue;
      const steps = ESCALATION_MIN[i.priority as Priority] ?? [];
      const mins = (t - i.openedAt) / 60_000;
      const due = steps.filter((m) => mins >= m).length;
      const done = this.levels.get(i.id) ?? 0;
      if (due <= done) continue;
      this.levels.set(i.id, due);
      for (let level = done + 1; level <= due; level++) this.call(i, level, Math.floor(mins));
    }
  }

  private call(i: Incident, level: number, mins: number) {
    const people = this.callees(i, level);
    if (!people.length) return;
    // the title often names the room already: say where once
    const parts = i.where.split(" · ");
    const where = parts.length > 1 && i.title.includes(parts[0]) ? parts.slice(1).join(" · ") : i.where;
    const text = `SIUT GRK BMS · P${i.priority} ${i.title} · ${where}. Not acknowledged for ${mins} min${level > 1 ? ` (escalation level ${level})` : ""}. ${i.id}. Call the BMS control room.`;
    const sent: string[] = [];
    for (const p of people) {
      // P1 by every channel the person has; P2 by their first
      const channels = i.priority === 1 ? p.channels : p.channels.slice(0, 1);
      for (const ch of channels) this.queue(i.id, level as 1 | 2 | 3, p, ch, text);
      sent.push(`${p.name} by ${channels.map((c) => CH[c]).join(" and ")}`);
    }
    const how = this.notifier.live ? "" : " (held in the outbox, not sent)";
    const team = level === 2 ? ` (${people[0].team})` : "";
    const line = `Escalated to the ${LEVEL_LABEL[level]}${team}: ${sent.join("; ")}${how}`;
    this.incidents.addSystem(i.id, line);
    this.events.add({ kind: "escalation", system: i.system, device: i.device, priority: i.priority, user: "BMS", text: `${i.id} ${i.title}: ${line}` });
  }

  private followUp(i: Incident, what: "acknowledged" | "closed") {
    const called = new Map<string, OnCallPerson>();
    for (const m of this.outbox) if (m.incident === i.id && m.level > 0) {
      const p = this.person(m.to);
      if (p) called.set(p.id, p);
    }
    if (!called.size) return;
    const hm = new Date(this.now() + 5 * 3600_000).toISOString().slice(11, 16);
    const text = `SIUT GRK BMS · ${i.id} ${i.title}: ${what} by the control room at ${hm}. No action needed unless you are already on your way.`;
    for (const p of called.values()) this.queue(i.id, 0, p, p.channels[0], text);
    this.events.add({ kind: "escalation", system: i.system, user: "BMS", text: `${i.id}: ${called.size} on-call ${called.size > 1 ? "people" : "person"} told it was ${what}${this.notifier.live ? "" : " (held in the outbox)"}` });
  }

  private queue(incident: string, level: OutboxMessage["level"], p: OnCallPerson, channel: Channel, text: string) {
    const m: OutboxMessage = {
      id: `MSG-${String(this.seq++).padStart(5, "0")}`, t: this.now(), incident, level, to: p.id, name: p.name, channel,
      address: channel === "email" ? p.email ?? "" : p.phone ?? "", text: text.slice(0, channel === "email" ? 1000 : 300), status: "held",
    };
    this.outbox.unshift(m);
    if (this.outbox.length > KEEP) this.outbox.length = KEEP;
    this.changed(m, true);
    if (!this.notifier.live) return;
    void this.notifier.send(m).then((r) => {
      m.status = r.ok ? "sent" : "failed";
      m.error = r.ok ? undefined : r.error;
      this.changed(m);
    });
  }

  /** someone confirmed the person responded (called back, on the way) */
  responded(id: string, user: string): OutboxMessage | null {
    const m = this.outbox.find((x) => x.id === id);
    if (!m) return null;
    if (!m.respondedAt) {
      m.respondedAt = this.now();
      m.respondedBy = user;
      this.incidents.addSystem(m.incident, `${m.name} responded (confirmed by ${user})`);
      this.events.add({ kind: "escalation", user, text: `${m.incident}: ${m.name} responded to the call` });
      this.changed(m);
    }
    return m;
  }

  save(): SavedEscalations {
    return { levels: Object.fromEntries(this.levels), seq: this.seq };
  }
  restore(saved: SavedEscalations | null | undefined, journalled: OutboxMessage[]) {
    for (const [k, v] of Object.entries(saved?.levels ?? {})) if (typeof v === "number") this.levels.set(k, v);
    const seen = new Set<string>();
    for (const m of [...journalled].reverse()) {
      if (!m?.id || seen.has(m.id)) continue;
      seen.add(m.id);
      this.outbox.push(m);
    }
    this.outbox.sort((a, b) => b.t - a.t);
    this.outbox.length = Math.min(this.outbox.length, KEEP);
    this.seq = Math.max(saved?.seq ?? 1, ...this.outbox.map((m) => Number(m.id.slice(4)) + 1 || 0));
  }
}
