"use client";
// Sign-in screen: the live hospital model on a guided tour, headline vitals from the gateway, and the sign-in panel.
import { Lock, Moon, Sun } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { Role } from "@bms/shared";
import { ApiError } from "@/data/gateway";
import { useSession } from "@/data/session";
import { useView } from "@/state/view";
import { BrandMark } from "@/ui/BrandMark";
import { BEATS } from "./beats";
import type { Frame } from "./LoginScene";
import { AccountForm, BeatCard, ErrorBanner, GatewayStatus, ROLES, RolePicker, SiteClock, Vitals } from "./parts";
import { useSiteStatus } from "./useSiteStatus";
import { IconButton, Tooltip } from "@/ui";

const LoginScene = dynamic(() => import("./LoginScene"), { ssr: false });

type Tab = "demo" | "account";

function useReducedMotion() {
  const [r, setR] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setR(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return r;
}

/** viewport rectangle of an element, kept current on resize */
function useRect(ref: RefObject<HTMLElement | null>) {
  const [r, setR] = useState<Frame | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const b = el.getBoundingClientRect();
      setR((p) => (p && Math.abs(p.x - b.left) < 1 && Math.abs(p.y - b.top) < 1 && Math.abs(p.w - b.width) < 1 && Math.abs(p.h - b.height) < 1 ? p : { x: b.left, y: b.top, w: b.width, h: b.height }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [ref]);
  return r;
}

function friendly(e: unknown, kind: Tab): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "That username and password don't match. Check Caps Lock and try again.";
    if (e.status === 403) return kind === "demo" ? "Demo sign-in is turned off on this gateway. Use your account instead." : "This account can't sign in here.";
    if (e.status === 429) return e.message || "Too many failed sign-ins. Wait a few minutes, then try again.";
    return e.message || "Sign-in failed. Try again.";
  }
  return "Can't reach the gateway. Check that it's running, then try again.";
}

export default function LoginApp() {
  const router = useRouter();
  const { login, demoLogin, restore, user, ready } = useSession();
  const theme = useView((s) => s.theme);
  const status = useSiteStatus();
  const reduced = useReducedMotion();

  const [tab, setTab] = useState<Tab>(() => {
    try {
      return localStorage.getItem("bms.loginTab") === "account" ? "account" : "demo";
    } catch {
      return "demo";
    }
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<{ text: string; nonce: number } | null>(null);
  const [beat, setBeat] = useState(0);
  const [paused, setPaused] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const frame = useRect(frameRef);
  const signingIn = useRef(false);

  // an existing session skips the screen; the 3D model always opens on the whole building
  useEffect(() => {
    void restore();
    const v = useView.getState();
    v.setSystem("overview");
    v.selectFloor(null);
  }, [restore]);
  useEffect(() => {
    if (ready && user && !signingIn.current) router.replace("/");
  }, [ready, user, router]);

  const effectiveTab: Tab = status.demo ? tab : "account";
  const chooseTab = (t: Tab) => {
    setTab(t);
    setErr(null);
    try {
      localStorage.setItem("bms.loginTab", t);
    } catch {}
  };

  const go = useCallback(
    async (key: string, kind: Tab, fn: () => Promise<void>): Promise<boolean> => {
      if (signingIn.current) return false;
      signingIn.current = true;
      setErr(null);
      setBusy(key);
      try {
        await fn();
        setDone(true);
        setTimeout(() => router.replace("/"), reduced ? 0 : 700);
        return true;
      } catch (e) {
        signingIn.current = false;
        setBusy(null);
        setErr({ text: friendly(e, kind), nonce: Date.now() });
        return false;
      }
    },
    [router, reduced],
  );
  const pickRole = useCallback((r: Role) => void go(r, "demo", () => demoLogin(r)), [go, demoLogin]);

  // number keys pick a demo role (not while typing)
  useEffect(() => {
    if (effectiveTab !== "demo" || status.online !== true) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      const i = Number(e.key) - 1;
      if (Number.isInteger(i) && i >= 0 && i < ROLES.length) {
        e.preventDefault();
        pickRole(ROLES[i].role);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [effectiveTab, status.online, pickRole]);

  const leaving = done;
  const s = status.summary;
  const delay = (ms: number) => ({ "--d": `${ms}ms` }) as CSSProperties;

  return (
    <div className={`login${leaving ? " is-leaving" : ""}`}>
      <div className={`login-scene${sceneReady ? " ready" : ""}`} aria-hidden>
        <LoginScene beat={beat} frame={frame} live={status.live} reduced={reduced} leaving={leaving} onReady={() => setSceneReady(true)} />
      </div>
      <div className="login-scrim" aria-hidden />

      <div className="login-grid">
        <section className="login-hero" aria-label="SIUT Trust Hospital, Gujjar Khan: live building overview">
          <header className="login-top rise">
            <div className="flex items-center gap-2.5">
              <BrandMark size={30} />
              <div className="leading-tight">
                <div className="text-sm font-semibold tracking-wide">SIUT Trust Hospital</div>
                <div className="micro text-2xs">Gujjar Khan · Building Management System</div>
              </div>
            </div>
            <IconButton icon={theme === "dark" ? Sun : Moon} className="login-theme" label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"} onClick={() => useView.getState().setTheme(theme === "dark" ? "light" : "dark")} />
          </header>

          <div className="login-stage">
            <div ref={frameRef} className="login-frame" />
          </div>

          <div className="login-intro">
            <div className="login-intro-row">
              <div className="min-w-0 rise" style={delay(80)}>
                <SiteClock s={s} at={status.at} online={status.online} />
                <h1 className="big login-title">Gujjar Khan</h1>
                <p className="login-sub">Fire, HVAC, lighting, energy, public address and water, supervised live from one 3D control room.</p>
              </div>
              <div className="rise login-beat" style={delay(200)}>
                <BeatCard
                  beat={beat}
                  s={s}
                  stale={status.online === false}
                  paused={paused || leaving}
                  reduced={reduced}
                  onJump={(i) => setBeat(i)}
                  onTogglePause={() => setPaused((v) => !v)}
                  onDone={() => setBeat((b) => (b + 1) % BEATS.length)}
                />
              </div>
            </div>
            <Tooltip content={status.online === false ? "Last known values: the gateway is unreachable" : null}>
              <div className={`rise${status.online === false ? " q-stale" : ""}`} style={delay(300)}>
                <Vitals s={s} reduced={reduced} />
              </div>
            </Tooltip>
          </div>
        </section>

        <main className="login-panel rise" style={delay(120)} aria-labelledby="signin-title">
          <div className="login-panel-main">
            <div>
              <div className="micro">Control room</div>
              <h2 id="signin-title" className="big login-h2">Sign in</h2>
              <p className="login-lede">
                {status.demo ? "Explore the live demo as one of the hospital's roles, or use your BMS account." : "Use your BMS account to open the control room."}
              </p>
            </div>

            {status.demo && (
              <div className="seg login-tabs" role="tablist" aria-label="How to sign in">
                {(["demo", "account"] as Tab[]).map((t) => (
                  <button key={t} role="tab" id={`tab-${t}`} aria-selected={effectiveTab === t} aria-controls="signin-panel" className={effectiveTab === t ? "on" : ""} onClick={() => chooseTab(t)} disabled={busy !== null}>
                    {t === "demo" ? "Demo roles" : "Account"}
                  </button>
                ))}
              </div>
            )}

            <div id="signin-panel" role={status.demo ? "tabpanel" : undefined} aria-labelledby={status.demo ? `tab-${effectiveTab}` : undefined}>
              {status.online === null ? (
                <div className="login-wait" aria-hidden>
                  {[0, 1, 2, 3].map((i) => (
                    <span key={i} />
                  ))}
                </div>
              ) : effectiveTab === "demo" ? (
                <>
                  <RolePicker busy={busy} done={done} disabled={status.online !== true} onPick={pickRole} />
                  {err && <ErrorBanner text={err.text} nonce={err.nonce} />}
                </>
              ) : (
                <AccountForm busy={busy === "form"} done={done} disabled={status.online !== true} error={err} onSubmit={(u, p) => go("form", "account", () => login(u, p))} />
              )}
            </div>
          </div>

          <footer className="login-panel-foot">
            <GatewayStatus online={status.online} points={status.points} retryIn={status.retryIn} />
            <p className="login-notice">
              <Lock className="ic" aria-hidden /> Authorized personnel only. Sign-ins and commands are recorded in the audit trail.
            </p>
          </footer>
        </main>
      </div>
    </div>
  );
}
