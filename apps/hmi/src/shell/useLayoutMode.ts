"use client";
import { useEffect, useState } from "react";
import { rootPx } from "@/ui/primitives";

export interface LayoutMode {
  wRem: number;
  hRem: number;
  dockLeft: boolean;
  dockRight: boolean;
  compactDock: boolean;
  touch: boolean;
}

/** Same skeleton everywhere: panels stay on their edge; when space runs out they become drawers. */
function compute(): LayoutMode {
  const rp = rootPx();
  const wRem = window.innerWidth / rp;
  const hRem = window.innerHeight / rp;
  const touch = window.matchMedia("(pointer: coarse)").matches;
  return {
    wRem,
    hRem,
    dockRight: wRem >= 98,
    dockLeft: wRem >= 70,
    compactDock: wRem < 84,
    touch,
  };
}

export function useLayoutMode(): LayoutMode {
  const [m, setM] = useState<LayoutMode>(() => compute());
  useEffect(() => {
    const on = () => setM(compute());
    window.addEventListener("resize", on);
    window.addEventListener("orientationchange", on);
    return () => {
      window.removeEventListener("resize", on);
      window.removeEventListener("orientationchange", on);
    };
  }, []);
  return m;
}
