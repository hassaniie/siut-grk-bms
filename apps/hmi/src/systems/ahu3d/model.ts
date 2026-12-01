// Geometry of the AHU 3D view, in metres (three.js, y up). The unit runs along +x: fresh air enters a louvred duct at
// the left, mixes with return air in the mixing box, passes the G4 pre-filter, the F9 bag filter, the DX coil (AHU-03:
// a duty coil, a standby coil and an electric heater), the plug supply fan and leaves to the zone; return air comes
// back from the zone over the top of the unit. The condensing units stand behind it, piped to the coil.
import type { DeviceDef } from "@bms/shared";

export type SectionKind = "mix" | "g4" | "f9" | "coil" | "coil2" | "heater" | "plenum" | "fan" | "discharge";
export type Part = SectionKind | "fresh" | "supply" | "return" | "zone" | "cu" | "panel";
export interface Section { kind: SectionKind; label: string; x0: number; x1: number }
export type V3 = [number, number, number];

export interface AhuLayout {
  /** casing length, height, depth */
  L: number;
  H: number;
  D: number;
  sections: Section[];
  heater: boolean;
  /** the fresh-air intake duct, from its louvre to the mixing box */
  fresh: { x0: number; x1: number; y: number; s: number };
  /** the supply duct from the discharge to the zone, and the return duct from the zone over the unit */
  supplyDuct: { x0: number; x1: number; y: number; s: number };
  returnDuct: { x: number; xz: number; top: number; s: number };
  zone: { c: V3; size: V3 };
  /** air paths the particles follow */
  supplyPath: V3[];
  returnPath: V3[];
  /** condensing units, duty first */
  cus: { c: V3; size: V3 }[];
  /** the controller's panel on the casing */
  panel: V3;
  /** where each tag's leader line points */
  anchors: Record<string, V3>;
  /** names written beside the parts (drawn as page text, projected like the tags) */
  labels: { key: string; text: string; at: V3 }[];
  /** a point to look at, and a comfortable camera position */
  target: V3;
  camera: V3;
  centre: (k: SectionKind) => number;
}

const SHORT: Record<SectionKind, string> = { mix: "Mixing box", g4: "G4 filter", f9: "F9 bags", coil: "DX coil", coil2: "Standby coil", heater: "Heater", plenum: "Plenum", fan: "Supply fan", discharge: "Discharge" };

export function ahuLayout(d: DeviceDef): AhuLayout {
  const m = (d.meta ?? {}) as { heater?: boolean; cus?: string[] };
  const heater = Boolean(m.heater);
  const H = 1.8, D = 1.4;
  const spec: [SectionKind, string, number][] = [
    ["mix", "Mixing box", 0.9],
    ["g4", "G4 pre-filter", 0.36],
    ["f9", "F9 bag filter", 0.66],
    ["coil", heater ? "DX coil (duty)" : "DX coil", 0.5],
    ...(heater ? ([["coil2", "DX coil (standby)", 0.5], ["heater", "Electric heater", 0.42]] as [SectionKind, string, number][]) : ([["plenum", "Plenum", 0.36]] as [SectionKind, string, number][])),
    ["fan", "Supply fan", 1.2],
    ["discharge", "Discharge", 0.36],
  ];
  let x = 0;
  const sections: Section[] = spec.map(([kind, label, w]) => { const s = { kind, label, x0: x, x1: x + w }; x += w; return s; });
  const L = x;
  const centre = (k: SectionKind) => { const s = sections.find((q) => q.kind === k) ?? sections[0]; return (s.x0 + s.x1) / 2; };
  const yMid = 0.9;
  const fresh = { x0: -1.5, x1: 0, y: 0.55, s: 0.7 };
  const supplyDuct = { x0: L, x1: L + 1.35, y: yMid, s: 0.62 };
  const zone = { c: [L + 2.35, 1.0, 0] as V3, size: [1.9, 2.0, 1.9] as V3 };
  const returnDuct = { x: zone.c[0], xz: centre("mix") - 0.15, top: H + 0.75, s: 0.55 };
  const supplyPath: V3[] = [[fresh.x0 - 0.1, fresh.y, 0], [0.25, fresh.y, 0], [0.55, yMid, 0], [L, yMid, 0], [supplyDuct.x1, yMid, 0], [zone.c[0], zone.c[1], 0]];
  const returnPath: V3[] = [[zone.c[0], zone.c[1] + 0.5, 0], [zone.c[0], returnDuct.top, 0], [returnDuct.xz, returnDuct.top, 0], [returnDuct.xz, H - 0.3, 0], [returnDuct.xz + 0.25, yMid + 0.2, 0]];
  const nCu = Math.max(1, (m.cus ?? []).length);
  const cuX = centre("coil");
  const cus = Array.from({ length: nCu }, (_, i) => ({ c: [cuX + i * 1.45 - (nCu > 1 ? 0.2 : 0), 0.55, -2.45] as V3, size: [1.25, 1.1, 0.95] as V3 }));
  const fanC = centre("fan");
  const panel: V3 = [fanC + 0.35, 1.45, D / 2 + 0.06];
  const front = D / 2;
  const anchors: Record<string, V3> = {
    damper: [0.12, fresh.y + 0.2, 0.25],
    g4: [centre("g4"), 1.25, front],
    f9: [centre("f9"), 1.25, front],
    coil: [centre("coil"), 1.25, front],
    cu: [cus[0].c[0], cus[0].c[1] + cus[0].size[1] / 2, cus[0].c[2]],
    heater: [heater ? centre("heater") : centre("coil"), 1.25, front],
    smoke: [returnDuct.xz + 0.9, returnDuct.top, 0.2],
    fan: [fanC, yMid, front],
    pr: [supplyDuct.x0 + 0.35, yMid + supplyDuct.s / 2, 0],
    rat: [zone.c[0] - 0.9, returnDuct.top, 0.2],
    rah: [zone.c[0] - 1.6, returnDuct.top, 0.2],
    sp: [zone.c[0], zone.c[1] + 0.2, zone.size[2] / 2],
    sat: [supplyDuct.x0 + 0.85, yMid - supplyDuct.s / 2, 0.2],
    sah: [supplyDuct.x0 + 1.15, yMid - supplyDuct.s / 2, 0.2],
    flow: [sections.find((s) => s.kind === "fan")!.x1 - 0.18, 0.35, front],
    cfm: [supplyDuct.x0 + 0.55, yMid - supplyDuct.s / 2, 0.2],
    fire: panel,
    firestat: [returnDuct.xz + 1.6, returnDuct.top, 0.2],
  };
  const cx = (fresh.x0 + zone.c[0] + zone.size[0] / 2) / 2;
  const labels = [
    // short names, alternately on two lines so narrow sections do not collide
    ...sections.filter((s) => s.kind !== "discharge").map((s, i) => ({ key: s.kind, text: SHORT[s.kind], at: [(s.x0 + s.x1) / 2, i % 2 ? -0.5 : -0.2, front + 0.05] as V3 })),
    { key: "fresh", text: "Fresh air", at: [fresh.x0 + 0.2, fresh.y - fresh.s / 2 - 0.22, 0.3] as V3 },
    { key: "zone", text: "Rooms served", at: [zone.c[0], zone.c[1] + zone.size[1] / 2 + 0.22, zone.size[2] / 2] as V3 },
    ...(m.cus ?? []).map((id, i) => ({ key: `cu${i}`, text: id.split(".").pop()!.replace("CU", "CU-"), at: [cus[i].c[0], cus[i].c[1] + cus[i].size[1] / 2 + 0.34, cus[i].c[2]] as V3 })),
  ];
  return {
    L, H, D, sections, heater, fresh, supplyDuct, returnDuct, zone, supplyPath, returnPath, cus, panel, anchors, labels, centre,
    target: [cx, 0.95, -0.4],
    camera: [cx + 2.2, 4.6, 9.4],
  };
}

/** a polyline sampler: position at fraction t (0..1) of its length */
export function sampler(pts: V3[]) {
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    seg.push(l);
    total += l;
  }
  return {
    total,
    at(t: number, out: V3): V3 {
      let d = (((t % 1) + 1) % 1) * total;
      for (let i = 0; i < seg.length; i++) {
        if (d <= seg[i] || i === seg.length - 1) {
          const f = seg[i] ? Math.min(1, d / seg[i]) : 0;
          const a = pts[i], b = pts[i + 1];
          out[0] = a[0] + (b[0] - a[0]) * f;
          out[1] = a[1] + (b[1] - a[1]) * f;
          out[2] = a[2] + (b[2] - a[2]) * f;
          return out;
        }
        d -= seg[i];
      }
      return out;
    },
  };
}
