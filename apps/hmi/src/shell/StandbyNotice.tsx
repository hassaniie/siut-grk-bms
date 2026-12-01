"use client";
// S7: a console connected to the standby gateway sees the plant but cannot control it; it says so, and where control is.
import { Server } from "lucide-react";
import { useLive } from "@/data/live";

export function StandbyNotice() {
  const role = useLive((s) => s.gatewayRole);
  const peer = useLive((s) => s.gatewayPeer);
  if (role !== "standby") return null;
  return (
    <div role="status" className="flex flex-none items-center gap-2 border-b border-line bg-panel-2 px-3 py-1.5 text-xs text-accent-text">
      <Server className="ic" aria-hidden />
      <span><b>Standby gateway:</b> live view only, no commands. Control is on {peer || "the other gateway"}; this one takes over by itself if that one fails.</span>
    </div>
  );
}
