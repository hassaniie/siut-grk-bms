"use client";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { PublicSummary } from "@bms/shared";
import { api } from "@/data/gateway";

export interface Live {
  summary: PublicSummary | null;
  /** Date.now() when the summary arrived, to run the site clock forward between polls */
  at: number;
}
export type LiveRef = MutableRefObject<Live>;

export interface SiteStatus extends Live {
  /** null until the gateway has answered once */
  online: boolean | null;
  demo: boolean;
  points: number;
  /** seconds to the next reconnect attempt while offline */
  retryIn: number;
  /** same data as a ref, for the 3D scene (no re-render per poll) */
  live: LiveRef;
}

const POLL_MS = 3000;
const HEALTH_MS = 10_000;
const RETRY_S = 5;

/** Gateway health plus the public building summary, polled while the page is visible. */
export function useSiteStatus(): SiteStatus {
  const live = useRef<Live>({ summary: null, at: 0 });
  const [st, setSt] = useState<Omit<SiteStatus, "live">>({ online: null, demo: false, points: 0, summary: null, at: 0, retryIn: 0 });

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (fn: () => void, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    };

    function offline(left = RETRY_S) {
      if (!alive) return;
      setSt((s) => ({ ...s, online: false, retryIn: left }));
      if (left <= 0) void check();
      else later(() => offline(left - 1), 1000);
    }
    async function pull() {
      try {
        const s = await api<PublicSummary>("/api/public/summary");
        if (!alive) return;
        live.current = { summary: s, at: Date.now() };
        setSt((p) => ({ ...p, online: true, summary: s, at: live.current.at, retryIn: 0 }));
        later(pull, POLL_MS);
      } catch {
        offline();
      }
    }
    async function check() {
      try {
        const h = await api<{ demo: boolean; points: number; summary?: boolean }>("/api/health");
        if (!alive) return;
        setSt((p) => ({ ...p, online: true, demo: h.demo, points: h.points, retryIn: 0 }));
        if (h.summary) void pull();
        else later(check, HEALTH_MS);
      } catch {
        offline();
      }
    }
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") void check();
    };

    void check();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return { ...st, live };
}
