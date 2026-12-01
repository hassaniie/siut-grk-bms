"use client";
// Binding a control to a plant point: its definition, live value and quality, whether this user may write it, and a
// write that stays pending until the gateway confirms or refuses it. Used by the point-bound components
// (Switch, SegmentedControl, Stepper, Slider, Value, Sparkline).
import { useCallback, useState } from "react";
import type { PointDef, Scalar } from "@bms/shared";
import { can } from "@bms/shared";
import { writePoint } from "@/data/commands";
import { useLive } from "@/data/live";
import { useSession } from "@/data/session";
import { useTag } from "@/data/tags";

export function usePoint(id?: string | null): PointDef | undefined {
  const reg = useLive((s) => s.registry);
  return id ? reg?.pointById.get(id) : undefined;
}

/** can the signed-in user write this point? */
export function useWritable(p?: PointDef) {
  const role = useSession((s) => s.user?.role);
  return Boolean(p?.writable && can(role, p.perm ?? "operate"));
}

export interface PointControl {
  def?: PointDef;
  value: Scalar;
  quality: string;
  writable: boolean;
  /** the value just requested, until the gateway confirms or refuses it */
  pending: Scalar | undefined;
  write: (v: Scalar, label?: string) => void;
  /** why the control can't be used, for its tooltip */
  reason?: string;
}

export function usePointControl(id?: string | null): PointControl {
  const def = usePoint(id);
  const writable = useWritable(def);
  const [value, quality] = useTag(id);
  const [pending, setPending] = useState<Scalar | undefined>(undefined);
  const write = useCallback(
    (v: Scalar, label?: string) => {
      if (!id) return;
      setPending(v);
      void writePoint(id, v, label).finally(() => setPending(undefined));
    },
    [id],
  );
  const reason = !id || !def ? undefined : !def.writable ? "This point is read-only" : !writable ? "Your role can't change this" : quality === "bad" ? "No data from the device" : undefined;
  return { def, value, quality, writable, pending, write, reason };
}
