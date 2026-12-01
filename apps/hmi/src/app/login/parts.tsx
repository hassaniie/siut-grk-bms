"use client";
// Sign-in screen pieces: site clock, live vitals, tour card, role picker, account form, gateway status.
import {
  AlertTriangle, ArrowRight, ChartColumn, Check, Droplets, Eye, EyeOff, Fan, Flame, Gauge, KeyRound, Keyboard, Lightbulb, Loader2,
  Lock, Megaphone, Pause, Play, ShieldCheck, User, WifiOff, Zap, type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Priority, PublicSummary, Role, SystemId } from "@bms/shared";
import { ROLE_LABEL } from "@bms/shared";
import { BEATS, BEAT_MS } from "./beats";
import { Button, Checkbox, cx, IconButton, TONE_TEXT, Tooltip, type Tone } from "@/ui";

const pText = (p: number) => TONE_TEXT[`p${p}` as Tone];

export const SHAPE: Record<Priority, string> = { 1: "◆", 2: "▲", 3: "■", 4: "●" };

/** eases a number towards its new value, so live readings visibly tick rather than jump */
export function useTween(value: number | undefined, reduced: boolean, ms = 700) {
  const [v, setV] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (value === undefined || reduced || from.current === undefined) {
      from.current = value;
      setV(value);
      return;
    }
    const a = from.current, b = value, start = performance.now();
    if (a === b) return;
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms);
      const cur = a + (b - a) * (1 - Math.pow(1 - k, 3));
      from.current = cur;
      setV(cur);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced, ms]);
  return v;
}

// ---------------------------------------------------------------- site clock
const fmtTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const fmtDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", weekday: "short", day: "numeric", month: "short" });

/** live line over the title: site time (simulated clock when the gateway is up), date and outdoor conditions */
export function SiteClock({ s, at, online }: { s: PublicSummary | null; at: number; online: boolean | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const t = s ? s.time + (now - at) * s.speed : now;
  return (
    <div className="site-clock">
      <span className={`live-dot${online ? "" : " off"}`} aria-hidden />
      <span className="micro text-ink">{online ? "Live" : online === false ? "Offline" : "Connecting"}</span>
      <span className="num">{fmtTime.format(t)}</span>
      <span className="text-ink-3">PKT</span>
      <span className="sep" aria-hidden>·</span>
      <span>{fmtDate.format(t)}</span>
      {s && (
        <>
          <span className="sep" aria-hidden>·</span>
          <span className="num">{s.weather.t.toFixed(0)} °C</span>
          <span className="sep" aria-hidden>·</span>
          <span className="num">{s.weather.rh} % RH</span>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- vitals
function Vital({ label, value, digits = 0, unit, sub, tone, reduced }: { label: string; value?: number; digits?: number; unit?: string; sub: React.ReactNode; tone?: Priority; reduced: boolean }) {
  const v = useTween(value, reduced);
  return (
    <div className="vital">
      <dt className="micro">{label}</dt>
      <dd className="vital-v num">
        {v === undefined ? <span className="text-ink-3">—</span> : v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}
        {unit && v !== undefined && <span className="vital-u">{unit}</span>}
      </dd>
      <dd className={cx("vital-s", tone && pText(tone))}>
        {tone && <span aria-hidden>{SHAPE[tone]} </span>}
        {sub}
      </dd>
    </div>
  );
}

const SUPPLY_TXT: Record<PublicSummary["supply"], [string, Priority | undefined]> = {
  grid: ["WAPDA grid supply", undefined],
  generator: ["On generator", 2],
  transfer: ["Transferring", 2],
  none: ["No supply", 1],
};

/** five headline readings under the title (ISA-101: grey when normal, colour and shape only when not) */
export function Vitals({ s, reduced }: { s: PublicSummary | null; reduced: boolean }) {
  const [supplyTxt, supplyTone] = SUPPLY_TXT[s?.supply ?? "grid"];
  return (
    <dl className="vitals">
      <Vital label="Power" value={s?.demandKw} unit="kW" sub={s ? supplyTxt : "Building demand"} tone={s ? supplyTone : undefined} reduced={reduced} />
      <Vital label="Solar" value={s?.solarKw} unit="kW" sub={s ? `of ${s.solarKwp} kWp` : "Roof arrays"} reduced={reduced} />
      <Vital label="HVAC" value={s?.hvac.running} unit={s ? `/ ${s.hvac.total}` : undefined} sub={s ? `units running · ${s.hvac.avgT.toFixed(1)} °C` : "Units running"} reduced={reduced} />
      <Vital label="Water" value={s?.water.ohwt} unit="%" sub="overhead tank" reduced={reduced} />
      <div className="vital">
        <dt className="micro">Alarms</dt>
        <dd className="vital-v alarm-counts" aria-label={s ? s.alarms.map((c, i) => `priority ${i + 1}: ${c}`).join(", ") : "not available"}>
          {([1, 2, 3, 4] as Priority[]).map((p) => {
            const c = s?.alarms[p - 1] ?? 0;
            return (
              <span key={p} className={c ? pText(p) : "zero"} aria-hidden>
                <i>{SHAPE[p]}</i>
                <b className="num">{s ? c : "–"}</b>
              </span>
            );
          })}
        </dd>
        <dd className="vital-s">active, by priority</dd>
      </div>
    </dl>
  );
}

// ---------------------------------------------------------------- tour card
const SYS: { id: SystemId; label: string; icon: LucideIcon }[] = [
  { id: "fire", label: "Fire", icon: Flame },
  { id: "hvac", label: "HVAC", icon: Fan },
  { id: "lighting", label: "Lighting", icon: Lightbulb },
  { id: "energy", label: "Energy", icon: Zap },
  { id: "pa", label: "PA", icon: Megaphone },
  { id: "water", label: "Water", icon: Droplets },
];

export function BeatCard({ beat, s, stale, paused, reduced, onJump, onTogglePause, onDone }: {
  beat: number;
  s: PublicSummary | null;
  /** gateway link lost: live numbers in the caption are last known values */
  stale: boolean;
  paused: boolean;
  reduced: boolean;
  onJump: (i: number) => void;
  onTogglePause: () => void;
  onDone: () => void;
}) {
  const b = BEATS[beat];
  return (
    <section className={`beat${paused || reduced ? " paused" : ""}`} aria-roledescription="carousel" aria-label="Building tour">
      <div className="beat-head">
        <span className="micro num">
          {String(beat + 1).padStart(2, "0")} / {String(BEATS.length).padStart(2, "0")}
        </span>
        <div className="beat-steps" role="group" aria-label="Tour stops">
          {BEATS.map((x, i) => (
            <button key={x.id} className={`beat-step${i < beat ? " done" : i === beat ? " on" : ""}`} aria-label={x.title} aria-current={i === beat ? "step" : undefined} onClick={() => onJump(i)}>
              <i>
                <span key={i === beat ? `on-${beat}` : "idle"} style={{ animationDuration: `${BEAT_MS}ms` }} onAnimationEnd={i === beat ? onDone : undefined} />
              </i>
            </button>
          ))}
        </div>
        {!reduced && (
          <IconButton icon={paused ? Play : Pause} className="beat-pause" label={paused ? "Resume the building tour" : "Pause the building tour"} onClick={onTogglePause} />
        )}
      </div>
      <div key={beat} className="beat-body">
        <div className="beat-title">{b.title}</div>
        <p className={`beat-text${stale ? " q-stale" : ""}`}>{b.caption(s)}</p>
      </div>
      <ul className="sys-chips" aria-label="Systems">
        {SYS.map((x) => {
          const p = s?.systems[x.id];
          return (
            <Tooltip key={x.id} content={p ? `${x.label}: priority ${p} alarm active` : `${x.label}: normal`}>
            <li className={`sys-chip${b.systems.includes(x.id) ? " on" : ""}`}>
              <x.icon className="ic ic-xs" aria-hidden />
              {x.label}
              {p && (
                <i className={cx("sys-alarm", pText(p))} aria-label={`priority ${p} alarm`}>
                  {SHAPE[p]}
                </i>
              )}
            </li>
            </Tooltip>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- demo roles
export const ROLES: { role: Role; icon: LucideIcon; note: string; level: number; badge?: string }[] = [
  { role: "admin", icon: ShieldCheck, note: "Full control and the scenario director", level: 4, badge: "Full demo" },
  { role: "supervisor", icon: KeyRound, note: "Resets, breakers, gensets, shelving", level: 3 },
  { role: "operator", icon: Gauge, note: "Acknowledge alarms, operate equipment", level: 2 },
  { role: "management", icon: ChartColumn, note: "Dashboards and reports, view only", level: 1 },
  { role: "viewer", icon: Eye, note: "View only", level: 1 },
];

export function RolePicker({ busy, done, disabled, onPick }: { busy: string | null; done: boolean; disabled: boolean; onPick: (r: Role) => void }) {
  return (
    <div>
      <ul className="roles">
        {ROLES.map((r, i) => {
          const mine = busy === r.role;
          return (
            <li key={r.role}>
              <button className={`role${mine ? " busy" : ""}`} disabled={disabled || (busy !== null && !mine)} onClick={() => onPick(r.role)} aria-keyshortcuts={String(i + 1)}>
                <span className="role-ic">
                  <r.icon className="ic ic-md" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="role-name">
                    {ROLE_LABEL[r.role]}
                    {r.badge && <span className="role-badge">{r.badge}</span>}
                  </span>
                  <span className="role-note">{r.note}</span>
                </span>
                <span className="role-end">
                  {mine ? (
                    done ? <Check className="ic ic-md" aria-label="Signed in" /> : <Loader2 className="animate-spin ic ic-md" aria-label="Signing in" />
                  ) : (
                    <>
                      <span className="role-lvl" role="img" aria-label={`Access level ${r.level} of 4`}>
                        {[1, 2, 3, 4].map((n) => (
                          <i key={n} className={n <= r.level ? "on" : ""} />
                        ))}
                      </span>
                      <kbd className="role-kbd" aria-hidden>{i + 1}</kbd>
                      <ArrowRight className="role-go ic" aria-hidden />
                    </>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="login-hint">
        <Keyboard className="ic" aria-hidden /> Press <kbd>1</kbd>–<kbd>5</kbd> to choose a role
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- account
export function ErrorBanner({ text, nonce }: { text: string; nonce: number }) {
  return (
    <div key={nonce} className="login-alert" role="alert">
      <AlertTriangle className="ic ic-md" aria-hidden />
      <span>{text}</span>
    </div>
  );
}

export function AccountForm({ busy, done, disabled, error, onSubmit }: {
  busy: boolean;
  done: boolean;
  disabled: boolean;
  error: { text: string; nonce: number } | null;
  onSubmit: (u: string, p: string) => Promise<boolean>;
}) {
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [remember, setRemember] = useState(true);
  const userRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let saved = "";
    try {
      saved = localStorage.getItem("bms.lastUser") ?? "";
    } catch {}
    if (saved) {
      setU(saved);
      passRef.current?.focus();
    } else userRef.current?.focus();
  }, []);
  useEffect(() => {
    if (error) passRef.current?.select();
  }, [error]);

  const capsCheck = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState("CapsLock"));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!u.trim() || !p || busy) return;
    const ok = await onSubmit(u.trim(), p);
    if (!ok) return;
    try {
      if (remember) localStorage.setItem("bms.lastUser", u.trim());
      else localStorage.removeItem("bms.lastUser");
    } catch {}
  };

  return (
    <form className={`account${error ? " has-error" : ""}`} onSubmit={submit} noValidate>
      <label className="block">
        <span className="micro">Username</span>
        <span className={`field${error ? " is-error" : ""}`}>
          <User className="ic ic-md" aria-hidden />
          <input ref={userRef} value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} name="username" aria-invalid={!!error} />
        </span>
      </label>
      <label className="block">
        <span className="micro">Password</span>
        <span className={`field${error ? " is-error" : ""}`}>
          <Lock className="ic ic-md" aria-hidden />
          <input
            ref={passRef}
            type={show ? "text" : "password"}
            value={p}
            onChange={(e) => setP(e.target.value)}
            onKeyUp={capsCheck}
            onKeyDown={capsCheck}
            onBlur={() => setCaps(false)}
            autoComplete="current-password"
            name="password"
            aria-invalid={!!error}
          />
          <button type="button" className="field-btn" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}>
            {show ? <EyeOff className="ic ic-md" /> : <Eye className="ic ic-md" />}
          </button>
        </span>
      </label>
      <div className="flex min-h-5 items-center justify-between gap-3">
        <Checkbox label="Remember my username on this device" checked={remember} onChange={setRemember} />
        {caps && (
          <span className="caps" role="status">
            Caps Lock is on
          </span>
        )}
      </div>
      {error && <ErrorBanner text={error.text} nonce={error.nonce} />}
      <Button type="submit" variant="primary" trailing={false} className="login-submit" disabled={disabled || busy || !u.trim() || !p}><span>{done ? "Opening control room…" : busy ? "Signing in…" : "Sign in"}</span>
        {done ? <Check className="ic ic-md" /> : busy ? <Loader2 className="animate-spin ic ic-md" /> : <ArrowRight className="ic ic-md" />}</Button>
    </form>
  );
}

// ---------------------------------------------------------------- gateway status
export function GatewayStatus({ online, points, retryIn }: { online: boolean | null; points: number; retryIn: number }) {
  return (
    <div className="gw">
      <div className="gw-row">
        <span role="status" className="gw-state">
          {online === null ? (
            <>
              <Loader2 className="animate-spin ic" aria-hidden /> Connecting to the gateway…
            </>
          ) : online ? (
            <>
              <span className="live-dot" aria-hidden /> Gateway connected
            </>
          ) : (
            <>
              <WifiOff className="ic text-p2-text" aria-hidden /> Gateway unreachable
            </>
          )}
        </span>
        <span className="gw-meta num">{online ? `${points.toLocaleString("en-US")} live points` : online === false ? (retryIn > 0 ? `Retrying in ${retryIn} s` : "Retrying…") : ""}</span>
      </div>
      {online === false && (
        <div className="gw-help">
          Start it with <code>npm run dev:gateway</code>, or check the network connection.
        </div>
      )}
    </div>
  );
}
