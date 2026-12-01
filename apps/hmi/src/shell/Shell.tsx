"use client";
import { ChevronLeft, ChevronRight } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { SYSTEM_BY_ID, type SystemId } from "@bms/shared";
import { FLOOR_LABEL } from "@/data/building";
import { useView } from "@/state/view";
import { cx } from "@/ui";
import { ContextPanel } from "@/systems/ContextPanel";
import { SystemCards } from "@/systems/SystemCards";
import { Workspace } from "@/systems/Workspace";
import { WORKSPACES } from "@/systems/workspaces";
import { ViewportOverlay } from "@/viewport/ViewportOverlay";
import { AlarmBanner } from "./AlarmBanner";
import { StandbyNotice } from "./StandbyNotice";
import { ConfirmDialog, Toasts } from "./Feedback";
import { Dock } from "./Dock";
import { TopBar } from "./TopBar";
import { useAlarmAudio } from "./useAlarmAudio";
import { useLayoutMode } from "./useLayoutMode";
import { useUrlSync } from "./useUrlSync";
import { useWideDrawer } from "./useWideDrawer";

const Viewport3D = dynamic(() => import("@/scene/HospitalScene"), { ssr: false });

export default function Shell() {
  const lm = useLayoutMode();
  const { leftOpen, rightOpen, toggle, workspace, locator, ctxCollapsed } = useView();
  const heading = useViewHeading();
  // a diagram that would be too small to read beside the context panel gets the width: the panel becomes a drawer
  const dockLeft = lm.dockLeft && !(workspace && ctxCollapsed);
  useAlarmAudio();
  useUrlSync();
  useEffect(() => {
    if (dockLeft) toggle("leftOpen", false);
    if (lm.dockRight) toggle("rightOpen", false);
  }, [dockLeft, lm.dockRight, toggle]);

  // a workspace brings its own inspector rail, so the system cards step aside to give it the width
  const dockRight = lm.dockRight && !workspace;
  const showLeftDrawer = !dockLeft && leftOpen;
  const showRightDrawer = !dockRight && !workspace && rightOpen;
  // a drawer whose cards don't fit one column opens two columns wide (tablets in landscape)
  const right = useRef<HTMLElement>(null);
  const left = useRef<HTMLElement>(null);
  const wide = useWideDrawer(right, showRightDrawer);
  const leftKeys = useDrawerFocus(left, showLeftDrawer, () => toggle("leftOpen", false));
  const rightKeys = useDrawerFocus(right, showRightDrawer, () => toggle("rightOpen", false));

  return (
    // overflow: clip, not hidden: a hidden drawer parked off-screen must never be scrolled into view (focus,
    // scrollIntoView or find-in-page would otherwise slide the whole console sideways)
    <div className="shell h-[100dvh] w-full overflow-clip">
      {/* the screen's one level-1 heading, for screen readers (cards, panels and dialogs carry level 2) */}
      <h1 className="sr-only">{heading}</h1>
      <TopBar />
      <AlarmBanner />
      <StandbyNotice />
      {/* Only docked panels get grid columns; drawers are absolutely positioned over the centre.
          Regions are placed explicitly — auto-placement would drop the centre into a collapsed column. */}
      <main className="relative grid min-h-0 grid-rows-1 gap-2 px-2 pb-0 pt-2" style={{ gridTemplateColumns: [dockLeft ? "var(--context-w)" : null, "minmax(0,1fr)", dockRight ? "var(--cards-w)" : null].filter(Boolean).join(" ") }}>
        {/* left: context */}
        <aside
          id="shell-left"
          ref={left}
          aria-label="Context"
          onKeyDown={leftKeys}
          className={cx(
            "shell-side z-drawer min-h-0 w-context-w transition duration-slow ease-standard",
            dockLeft ? "relative col-start-1 row-start-1" : "absolute bottom-0 left-2 top-2 shadow-elev-3",
            !(dockLeft || showLeftDrawer) && "invisible -translate-x-full",
          )}
        >
          <ContextPanel />
        </aside>
        {/* centre: 3D viewport (+ workspace) */}
        <section className={cx("relative row-start-1 min-h-0 min-w-0 overflow-hidden rounded-md border border-line bg-bg-2", dockLeft ? "col-start-2" : "col-start-1")}>
          {/* while a workspace is open the 3D view docks into the workspace rail as a locator */}
          <div
            className={cx(
              "absolute transition-all duration-slow",
              workspace ? "right-3 top-ws-head-h z-drawer mt-3 h-locator-h w-rail-w overflow-hidden rounded-md border border-line-2 shadow-elev-3" : "inset-0",
              workspace && !locator && "pointer-events-none translate-x-full opacity-0",
            )}
          >
            <Viewport3D pip={Boolean(workspace)} />
            {!workspace && <ViewportOverlay />}
          </div>
          <Workspace />
          {!dockLeft && <EdgeHandle side="left" open={leftOpen} onClick={() => toggle("leftOpen")} />}
          {!dockRight && !workspace && <EdgeHandle side="right" open={rightOpen} onClick={() => toggle("rightOpen")} />}
        </section>
        {/* right: system cards */}
        <aside
          id="shell-right"
          aria-label="System cards"
          ref={right}
          onKeyDown={rightKeys}
          className={cx(
            "shell-side z-drawer min-h-0 w-cards-w transition duration-slow ease-standard",
            wide && "is-wide",
            dockRight ? cx("relative row-start-1", dockLeft ? "col-start-3" : "col-start-2") : "absolute bottom-0 right-2 top-2 shadow-elev-3",
            !(dockRight || showRightDrawer) && "invisible translate-x-full",
          )}
        >
          <SystemCards />
        </aside>
      </main>
      <Dock compact={lm.compactDock} />
      <Toasts />
      <ConfirmDialog />
    </div>
  );
}

/** The edge handle that opens a side drawer (design system: Drawer). */
function EdgeHandle({ side, open, onClick }: { side: "left" | "right"; open: boolean; onClick: () => void }) {
  const Icon = (side === "left") !== open ? ChevronRight : ChevronLeft;
  return (
    <button type="button" id={`shell-${side}-handle`} onClick={onClick} aria-label={`${open ? "Close" : "Open"} ${side === "left" ? "context" : "system cards"} panel`} aria-expanded={open} aria-controls={`shell-${side}`} className={cx("drawer-handle", side === "left" && "is-left")}>
      <Icon className="ic" aria-hidden />
    </button>
  );
}

/** A side panel shown as a drawer: opened from its handle, focus moves into it; Escape inside closes it and puts focus
 * back on the handle. It stays non-modal (the 3D view beside it remains usable), so focus is not trapped. Returns the
 * panel's key handler: React handles it before the window-level operator keys, which then see the Escape as handled. */
function useDrawerFocus(panel: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    if (document.activeElement === document.getElementById(`${el.id}-handle`)) {
      // next frame: the panel has turned visible (focusable) by then
      requestAnimationFrame(() => el.querySelector<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex="0"]')?.focus());
    }
  }, [open, panel]);
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    if (!open || e.key !== "Escape" || e.defaultPrevented) return; // a menu or field inside handles its own Escape first
    e.preventDefault();
    const id = panel.current?.id;
    close();
    requestAnimationFrame(() => document.getElementById(`${id}-handle`)?.focus());
  };
}

/** "Gujjar Khan BMS: HVAC · Ground Floor", "…: Fire · Cause & effect", "…: Tools · Alarms & events" */
function useViewHeading() {
  const system = useView((s) => s.system);
  const workspace = useView((s) => s.workspace);
  const floor = useView((s) => s.floor);
  let view: string;
  if (workspace) {
    const group = workspace.split(".")[0];
    const groupLabel = group === "tool" ? "Tools" : SYSTEM_BY_ID[group as SystemId]?.label ?? group;
    view = `${groupLabel} · ${WORKSPACES[group]?.find((w) => w.id === workspace)?.label ?? workspace}`;
  } else {
    view = system === "overview" ? "Overview" : SYSTEM_BY_ID[system as SystemId]?.label ?? system;
    if (floor) view += ` · ${FLOOR_LABEL[floor]}`;
  }
  return `Gujjar Khan BMS: ${view}`;
}
