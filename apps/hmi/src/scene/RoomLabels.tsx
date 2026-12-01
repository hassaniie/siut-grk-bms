"use client";
// G5: room names on a cut-open floor, drawn by the GPU. Every label is pre-rendered once into one texture (the page's
// own font, size, colour and halo, redrawn when the theme or the UI scale changes), then drawn as screen-facing quads
// at their exact pixel size: one draw call per floor instead of one HTML element per label repositioned every frame.
// Labels give way to each other: where two would overlap, the larger room keeps its name. Labels a person clicks or
// that follow the pointer (floor badges, the focused room) stay in HTML.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { FloorId } from "@bms/shared";
import { ROOMS, roomsOn } from "@/data/building";
import { useView } from "@/state/view";
import { CUT, floorAnim, interiorMode } from "./floorState";
import { X, Z } from "./geo";

type LF = "GF" | "FF" | "RF" | "SITE";
const FLOORS_L: LF[] = ["GF", "FF", "RF", "SITE"];
/** rooms worth a name: big enough, and not corridors or the roof deck (the larger keeps its name when two collide) */
const LABELLED = (f: FloorId) => roomsOn(f).filter((r) => r.area > 150 && r.room.type !== "circulation" && r.room.type !== "roof").sort((a, b) => b.area - a.area);

interface Atlas {
  texture: THREE.CanvasTexture;
  /** per room: uv rect (u0, v0, u1, v1) and size in CSS px */
  cells: Map<string, { uv: [number, number, number, number]; w: number; h: number }>;
}

/** the label style as the page draws it: font, size, colours (read from CSS so both themes and the UI scale match) */
function labelStyle() {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;font-size:var(--fs-2xs);color:var(--ink-2);background:var(--bg);letter-spacing:0.06em";
  probe.textContent = "M";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out = { px: parseFloat(cs.fontSize) || 11, family: getComputedStyle(document.body).fontFamily, ink: cs.color, halo: cs.backgroundColor };
  probe.remove();
  return out;
}

function buildAtlas(ids: string[], scale: number): Atlas {
  const st = labelStyle();
  const fontPx = st.px * scale;
  const pad = Math.ceil(3 * scale);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = `500 ${fontPx}px ${st.family}`;
  ctx.font = font;
  const spacing = 0.06 * fontPx;
  const c2 = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  const widthOf = (t: string) => {
    if ("letterSpacing" in c2) {
      c2.letterSpacing = `${spacing}px`;
      return ctx.measureText(t).width;
    }
    return ctx.measureText(t).width + spacing * t.length;
  };
  const lineH = Math.ceil(fontPx * 1.3) + pad * 2;
  const W = 2048;
  const placed: { id: string; x: number; y: number; w: number; text: string }[] = [];
  let x = 0, y = 0;
  for (const id of ids) {
    const text = (ROOMS.get(id)?.room.name ?? id).toUpperCase();
    // even sizes, so a centred label lands on whole pixels
    const w = Math.ceil((widthOf(text) + pad * 2) / 2) * 2;
    if (x + w > W) {
      x = 0;
      y += lineH;
    }
    placed.push({ id, x, y, w, text });
    x += w + 2;
  }
  const H = Math.max(4, 2 ** Math.ceil(Math.log2(y + lineH)));
  canvas.width = W;
  canvas.height = H;
  ctx.font = font;
  if ("letterSpacing" in c2) c2.letterSpacing = `${spacing}px`;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  const cells: Atlas["cells"] = new Map();
  const lh = Math.ceil(lineH / 2) * 2;
  for (const p of placed) {
    const cx = p.x + pad, cy = p.y + lineH / 2;
    // the halo the HTML labels had (a soft outline in the page background), then the text
    ctx.strokeStyle = st.halo;
    ctx.lineWidth = 3 * scale;
    ctx.globalAlpha = 0.85;
    ctx.strokeText(p.text, cx, cy);
    ctx.globalAlpha = 1;
    ctx.fillStyle = st.ink;
    ctx.fillText(p.text, cx, cy);
    cells.set(p.id, { uv: [p.x / W, 1 - (p.y + lh) / H, (p.x + p.w) / W, 1 - p.y / H], w: p.w / scale, h: lh / scale });
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return { texture, cells };
}

/** the quads' material: the scene's own colour handling (a basic material), with the corners placed in screen pixels */
function labelMaterial(map: THREE.Texture, uniforms: { uViewport: { value: THREE.Vector2 }; uDpr: { value: number } }) {
  const m = new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uViewport = uniforms.uViewport;
    shader.uniforms.uDpr = uniforms.uDpr;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec3 aAnchor;\nattribute vec4 aUvRect;\nattribute vec2 aSize;\nattribute float aVis;\nuniform vec2 uViewport;\nuniform float uDpr;",
      )
      .replace("#include <uv_vertex>", "#include <uv_vertex>\n#ifdef USE_MAP\n vMapUv = mix(aUvRect.xy, aUvRect.zw, uv);\n#endif")
      .replace(
        "#include <project_vertex>",
        `vec4 mvPosition = modelViewMatrix * vec4(aAnchor, 1.0);
vec4 clip = projectionMatrix * mvPosition;
vec2 ndc = clip.xy / clip.w;
vec2 px = floor((ndc * 0.5 + 0.5) * uViewport + 0.5) + floor(position.xy * aSize * uDpr + 0.5);
gl_Position = vec4((px / uViewport * 2.0 - 1.0) * clip.w, clip.z, clip.w);
if (aVis < 0.5 || clip.w <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`,
      );
  };
  m.customProgramCacheKey = () => "bms-room-labels";
  return m;
}

export function GpuRoomLabels({ hidden }: { hidden?: boolean }) {
  const theme = useView((s) => s.theme);
  const gl = useThree((s) => s.gl);
  useThree((s) => s.size); // a resize can change the UI scale: re-read it
  const ids = useMemo(() => FLOORS_L.flatMap((f) => LABELLED(f).map((r) => r.id)), []);
  // rebuilt when the theme or the UI scale (root font size) changes
  const rootPx = typeof window === "undefined" ? 16 : parseFloat(getComputedStyle(document.documentElement).fontSize);
  const atlas = useMemo(() => (typeof document === "undefined" ? null : buildAtlas(ids, Math.max(1, Math.min(2, gl.getPixelRatio())))), [ids, theme, rootPx, gl]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => atlas?.texture.dispose(), [atlas]);
  const uniforms = useMemo(() => ({ uViewport: { value: new THREE.Vector2(1, 1) }, uDpr: { value: 1 } }), []);
  const material = useMemo(() => (atlas ? labelMaterial(atlas.texture, uniforms) : null), [atlas, uniforms]);
  useEffect(() => () => material?.dispose(), [material]);
  const tmp = useMemo(() => new THREE.Vector2(), []);
  useFrame(({ gl: r }) => {
    r.getDrawingBufferSize(tmp);
    uniforms.uViewport.value.copy(tmp);
    uniforms.uDpr.value = r.getPixelRatio();
  });
  if (!atlas || !material) return null;
  return (
    <>
      {FLOORS_L.map((f) => (
        <FloorLabels key={f} f={f} atlas={atlas} material={material} hidden={hidden} />
      ))}
    </>
  );
}

function FloorLabels({ f, atlas, material, hidden }: { f: LF; atlas: Atlas; material: THREE.Material; hidden?: boolean }) {
  const rooms = useMemo(() => LABELLED(f), [f]);
  const mode = useView((s) => s.mode);
  const floor = useView((s) => s.floor);
  const labels = useView((s) => s.labels);
  const show = !hidden && labels && floor === f && (f === "SITE" || interiorMode(mode, floor));
  const geo = useMemo(() => {
    const g = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    g.index = quad.index;
    g.setAttribute("position", quad.getAttribute("position"));
    g.setAttribute("uv", quad.getAttribute("uv"));
    const n = rooms.length;
    const anchor = new Float32Array(n * 3), uv = new Float32Array(n * 4), size = new Float32Array(n * 2), vis = new Float32Array(n).fill(1);
    rooms.forEach((r, i) => {
      anchor.set([X(r.c[0]), CUT + 0.4, Z(r.c[1])], i * 3);
      const c = atlas.cells.get(r.id)!;
      uv.set(c.uv, i * 4);
      size.set([c.w, c.h], i * 2);
    });
    g.setAttribute("aAnchor", new THREE.InstancedBufferAttribute(anchor, 3));
    g.setAttribute("aUvRect", new THREE.InstancedBufferAttribute(uv, 4));
    g.setAttribute("aSize", new THREE.InstancedBufferAttribute(size, 2));
    g.setAttribute("aVis", new THREE.InstancedBufferAttribute(vis, 1));
    g.instanceCount = n;
    return g;
  }, [rooms, atlas]);
  useEffect(() => () => geo.dispose(), [geo]);
  const group = useRef<THREE.Group>(null);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    g.visible = show;
    if (!show) return;
    g.position.y = f === "SITE" ? 0 : floorAnim.y[f];
    g.updateMatrixWorld();
    // give way: the larger room keeps its name where two labels would overlap; the focused room's name is shown by
    // its own HTML label, so its quad steps aside
    const st = useView.getState();
    const focus = st.hover?.kind === "room" ? st.hover.id : st.selection?.kind === "room" ? st.selection.id : null;
    const taken: [number, number, number, number][] = [];
    const visAttr = geo.getAttribute("aVis") as THREE.InstancedBufferAttribute;
    let changed = false;
    rooms.forEach((r, i) => {
      const c = atlas.cells.get(r.id)!;
      v.set(X(r.c[0]), CUT + 0.4, Z(r.c[1])).applyMatrix4(g.matrixWorld).project(camera);
      const sx = (v.x * 0.5 + 0.5) * size.width, sy = (-v.y * 0.5 + 0.5) * size.height;
      const box: [number, number, number, number] = [sx - c.w / 2 - 2, sy - c.h / 2 - 1, sx + c.w / 2 + 2, sy + c.h / 2 + 1];
      const off = v.z > 1 || r.id === focus || box[2] < 0 || box[0] > size.width || box[3] < 0 || box[1] > size.height;
      const clash = !off && taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1]);
      const on = !off && !clash ? 1 : 0;
      if (on) taken.push(box);
      if (visAttr.array[i] !== on) {
        visAttr.array[i] = on;
        changed = true;
      }
    });
    if (changed) visAttr.needsUpdate = true;
  });
  return (
    <group ref={group} visible={false}>
      <mesh geometry={geo} material={material} frustumCulled={false} renderOrder={20} raycast={() => null} />
    </group>
  );
}
