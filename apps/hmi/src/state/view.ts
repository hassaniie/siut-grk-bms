import { create } from "zustand";
import type { FloorId } from "@bms/shared";

export type SystemView = "overview" | "fire" | "hvac" | "lighting" | "energy" | "pa" | "water";
export type ToolView = "alarms" | "shift" | "trends" | "reports" | "settings";
export type ViewMode = "exterior" | "exploded" | "floor" | "plan";
/** 3D presets: low (tablets, older graphics), medium (laptops), high (best looking), control (G4: a control-room PC
 * running all day: full detail at a fixed resolution, never changed under the operator) */
export type Quality = "low" | "medium" | "high" | "control";
const QUALITIES: Quality[] = ["low", "medium", "high", "control"];
export interface Selection {
  kind: "room" | "device" | "floor" | "zone" | "alarm";
  id: string;
}
export interface Hover {
  kind: "room" | "device" | "floor";
  id: string;
  x: number;
  y: number;
}
export interface CamCmd {
  cmd: "iso" | "front" | "top" | "fit-floor" | "fit-room" | "fit-device" | "reset" | "site";
  target?: string;
  nonce: number;
}

interface ViewState {
  system: SystemView;
  tool: ToolView | null;
  floor: FloorId | null;
  mode: ViewMode;
  selection: Selection | null;
  hover: Hover | null;
  workspace: string | null;
  theme: "dark" | "light";
  quality: Quality;
  underlay: boolean;
  labels: boolean;
  /** G3: the exterior shell turns to a ghost and rooms in alarm show through it */
  xray: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  /** a diagram workspace needs the width: the context panel steps aside into its drawer (set by DiagramFrame) */
  ctxCollapsed: boolean;
  /** 3D locator (picture-in-picture) shown while a workspace is open */
  locator: boolean;
  cam: CamCmd;
  setSystem: (s: SystemView) => void;
  setTool: (t: ToolView | null) => void;
  openWorkspace: (w: string | null) => void;
  selectFloor: (f: FloorId | null) => void;
  selectRoom: (roomId: string, floor: FloorId) => void;
  selectDevice: (deviceId: string, floor: FloorId, room?: string) => void;
  setSelection: (s: Selection | null) => void;
  back: () => void;
  setMode: (m: ViewMode) => void;
  setHover: (h: Hover | null) => void;
  camera: (cmd: CamCmd["cmd"], target?: string) => void;
  setTheme: (t: "dark" | "light") => void;
  setQuality: (q: Quality) => void;
  toggle: (k: "underlay" | "labels" | "xray" | "leftOpen" | "rightOpen" | "locator", v?: boolean) => void;
}

const saved = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};

export const useView = create<ViewState>((set, get) => ({
  system: "overview",
  tool: null,
  floor: null,
  mode: "exterior",
  selection: null,
  hover: null,
  workspace: null,
  theme: (saved("bms.theme", "dark") as "dark" | "light") ?? "dark",
  quality: QUALITIES.includes(saved("bms.quality", "high") as Quality) ? (saved("bms.quality", "high") as Quality) : "high",
  underlay: false,
  labels: true,
  xray: false,
  leftOpen: false,
  rightOpen: false,
  ctxCollapsed: false,
  locator: saved("bms.locator", "1") === "1",
  cam: { cmd: "iso", nonce: 0 },
  setSystem: (system) => set({ system, tool: null, workspace: null, hover: null }),
  setTool: (tool) => set({ tool, workspace: tool ? `tool.${tool}` : null }),
  openWorkspace: (workspace) => set({ workspace, tool: workspace?.startsWith("tool.") ? (workspace.slice(5) as ToolView) : null }),
  selectFloor: (floor) => {
    if (!floor) {
      set({ floor: null, mode: "exterior", selection: null, cam: { cmd: "iso", nonce: get().cam.nonce + 1 } });
      return;
    }
    const mode = get().mode === "plan" ? "plan" : "floor";
    set({ floor, mode, selection: { kind: "floor", id: floor }, cam: { cmd: floor === "SITE" ? "site" : "fit-floor", target: floor, nonce: get().cam.nonce + 1 } });
  },
  selectRoom: (roomId, floor) => {
    const m = get().mode;
    set({
      floor,
      mode: m === "exterior" || m === "exploded" ? "floor" : m,
      selection: { kind: "room", id: roomId },
      cam: { cmd: "fit-room", target: roomId, nonce: get().cam.nonce + 1 },
    });
  },
  selectDevice: (deviceId, floor, _room) => {
    const m = get().mode;
    set({
      floor,
      mode: m === "exterior" || m === "exploded" ? (floor === "SITE" ? "exterior" : "floor") : m,
      selection: { kind: "device", id: deviceId },
      cam: { cmd: "fit-device", target: deviceId, nonce: get().cam.nonce + 1 },
    });
  },
  setSelection: (selection) => set({ selection }),
  back: () => {
    const { selection, floor } = get();
    if (get().workspace) return set({ workspace: null, tool: null });
    if (selection?.kind === "device" || selection?.kind === "room") {
      if (floor && floor !== "SITE") return get().selectFloor(floor);
    }
    get().selectFloor(null);
  },
  setMode: (mode) => {
    const s = get();
    if (mode === "exterior") return set({ mode, floor: null, selection: null, cam: { cmd: "iso", nonce: s.cam.nonce + 1 } });
    if (mode === "exploded") return set({ mode, floor: null, cam: { cmd: "iso", nonce: s.cam.nonce + 1 } });
    if ((mode === "floor" || mode === "plan") && !s.floor) return set({ mode, floor: "GF", cam: { cmd: mode === "plan" ? "top" : "fit-floor", target: "GF", nonce: s.cam.nonce + 1 } });
    set({ mode, cam: { cmd: mode === "plan" ? "top" : "fit-floor", target: s.floor ?? "GF", nonce: s.cam.nonce + 1 } });
  },
  setHover: (hover) => set({ hover }),
  camera: (cmd, target) => set({ cam: { cmd, target, nonce: get().cam.nonce + 1 } }),
  setTheme: (theme) => {
    try { localStorage.setItem("bms.theme", theme); } catch {}
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },
  setQuality: (quality) => {
    try { localStorage.setItem("bms.quality", quality); } catch {}
    set({ quality });
  },
  toggle: (k, v) => {
    const nv = v ?? !get()[k];
    if (k === "locator") try { localStorage.setItem("bms.locator", nv ? "1" : "0"); } catch {}
    set({ [k]: nv } as Partial<ViewState>);
  },
}));

/** Home: the whole building in the overview, with any tool, workspace or floor selection closed. */
export function goHome() {
  const v = useView.getState();
  v.setSystem("overview");
  v.selectFloor(null);
}
