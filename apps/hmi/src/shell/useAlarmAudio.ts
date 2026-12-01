"use client";
import { useEffect, useRef } from "react";
import { useLive } from "@/data/live";

/** Audible annunciation: P1 fast double beep, P2 slow beep, until acknowledged or horn silenced. */
export function useAlarmAudio() {
  const ctxRef = useRef<AudioContext | null>(null);
  useEffect(() => {
    const unlock = () => {
      if (!ctxRef.current) {
        try { ctxRef.current = new AudioContext(); } catch {}
      }
      ctxRef.current?.resume();
    };
    window.addEventListener("pointerdown", unlock);
    const beep = (f: number, at: number, dur: number) => {
      const ctx = ctxRef.current;
      if (!ctx) return;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "square";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + dur);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + dur + 0.02);
    };
    let n = 0;
    const i = setInterval(() => {
      n++;
      try { if (localStorage.getItem("bms.audio") === "0") return; } catch {}
      const { alarms, hornSilencedAt } = useLive.getState();
      let p = 9;
      for (const a of Object.values(alarms)) if (a.state === "UNACK_ACTIVE" && a.activeAt > hornSilencedAt && a.priority < p) p = a.priority;
      if (p === 1) { beep(880, 0, 0.12); beep(880, 0.18, 0.12); }
      else if (p === 2 && n % 3 === 0) beep(660, 0, 0.18);
    }, 1000);
    return () => { clearInterval(i); window.removeEventListener("pointerdown", unlock); };
  }, []);
}
