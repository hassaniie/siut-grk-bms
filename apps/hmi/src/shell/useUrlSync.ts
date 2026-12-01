"use client";
import { useEffect } from "react";
import type { FloorId } from "@bms/shared";
import { ROOMS } from "@/data/building";
import { useView, type SystemView, type ToolView } from "@/state/view";

const SYSTEMS = ["overview", "fire", "hvac", "lighting", "energy", "pa", "water"];
const TOOLS = ["alarms", "shift", "trends", "reports", "settings"];

/** Deep links: ?sys=hvac&floor=GF&room=GF-EMR&tool=alarms — and back/forward friendly. */
export function useUrlSync() {
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const v = useView.getState();
    const sys = q.get("sys");
    if (sys && SYSTEMS.includes(sys)) v.setSystem(sys as SystemView);
    const room = q.get("room");
    const floor = q.get("floor") as FloorId | null;
    if (room && ROOMS.has(room)) v.selectRoom(room, ROOMS.get(room)!.floor);
    else if (floor && ["GF", "FF", "RF", "SITE"].includes(floor)) v.selectFloor(floor);
    const tool = q.get("tool");
    if (tool && TOOLS.includes(tool)) v.setTool(tool as ToolView);
    const ws = q.get("ws");
    if (!tool && ws && /^(fire|hvac|lighting|energy|pa|water)\.[a-z]+$/.test(ws)) v.openWorkspace(ws);
    return useView.subscribe((s) => {
      const p = new URLSearchParams();
      if (s.system !== "overview") p.set("sys", s.system);
      if (s.floor) p.set("floor", s.floor);
      if (s.selection?.kind === "room") p.set("room", s.selection.id);
      if (s.tool) p.set("tool", s.tool);
      else if (s.workspace) p.set("ws", s.workspace);
      const url = `${window.location.pathname}${p.toString() ? "?" + p.toString() : ""}`;
      if (url !== window.location.pathname + window.location.search) window.history.replaceState(null, "", url);
    });
  }, []);
}
