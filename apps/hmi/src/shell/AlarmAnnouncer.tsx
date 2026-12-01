"use client";
import { useEffect, useRef, useState } from "react";
import type { Alarm } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { useLive } from "@/data/live";

const key = (a: Alarm) => `${a.id}:${a.activeAt}`;
const say = (a: Alarm) => {
  const room = a.room ? ROOMS.get(a.room)?.room.name : undefined;
  return `Priority ${a.priority} alarm: ${a.message}${room ? `, ${room}` : ""}`;
};

/** Screen-reader announcements for new P1 and P2 alarms, batched for 1.2 s so a burst reads as one message. */
export function AlarmAnnouncer() {
  const [text, setText] = useState("");
  const queue = useRef<Alarm[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const seen = new Set(Object.values(useLive.getState().alarms).map(key)); // what is on screen at start is not news
    const unsub = useLive.subscribe((s, prev) => {
      if (s.alarms === prev.alarms) return;
      for (const a of Object.values(s.alarms)) {
        const k = key(a);
        if (seen.has(k)) continue;
        seen.add(k);
        if (a.priority <= 2 && a.state === "UNACK_ACTIVE") queue.current.push(a);
      }
      if (!queue.current.length || timer.current) return;
      timer.current = setTimeout(() => {
        const q = queue.current.sort((x, y) => x.priority - y.priority || y.activeAt - x.activeAt);
        queue.current = [];
        // cleared first: a live region that is set to the text it already holds is not read again
        setText("");
        const msg = q.length === 1 ? say(q[0]) : `${q.length} new alarms. ${say(q[0])}`;
        timer.current = setTimeout(() => {
          timer.current = null;
          setText(msg);
        }, 100);
      }, 1200);
    });
    return () => {
      unsub();
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  return (
    <div className="sr-only" role="alert" aria-atomic="true">
      {text}
    </div>
  );
}
