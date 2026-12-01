// Tones (design system: colour means something). A screen says what a value means (a priority, a fault, a mode) and these
// maps turn the meaning into token classes, so no screen writes a colour. Full class names, so Tailwind generates them.

export type Tone = "p1" | "p2" | "p3" | "p4" | "fault" | "accent" | "ok" | "cool" | "heat" | "dry" | "fan" | "water" | "warm" | "light";

/** Text in a tone: the text-safe twin where the fill is too light for text (p2 → p2-text). */
export const TONE_TEXT: Record<Tone, string> = {
  p1: "text-p1-text",
  p2: "text-p2-text",
  p3: "text-p3-text",
  p4: "text-p4-text",
  fault: "text-fault-text",
  accent: "text-accent-text",
  ok: "text-ok",
  cool: "text-cool-text",
  heat: "text-heat-text",
  dry: "text-dry-text",
  fan: "text-ink-2",
  water: "text-water-text",
  warm: "text-warm-text",
  light: "text-ink",
};

/** A fill in a tone (bars, dots, swatches). */
export const TONE_FILL: Record<Tone, string> = {
  p1: "bg-p1",
  p2: "bg-p2",
  p3: "bg-p3",
  p4: "bg-p4",
  fault: "bg-fault",
  accent: "bg-accent",
  ok: "bg-ok",
  cool: "bg-cool",
  heat: "bg-heat",
  dry: "bg-dry",
  fan: "bg-fanmode",
  water: "bg-water",
  warm: "bg-warm",
  light: "bg-light",
};

/** The tinted background behind content in a tone (chips, rows, banners). */
export const TONE_SOFT: Partial<Record<Tone, string>> = {
  p1: "bg-p1-soft",
  p2: "bg-p2-soft",
  p3: "bg-p3-soft",
  p4: "bg-p4-soft",
  fault: "bg-fault-soft",
  accent: "bg-accent-soft",
};

/** A border in a tone (selected or abnormal cards, tiles). */
export const TONE_BORDER: Partial<Record<Tone, string>> = {
  p1: "border-p1-line",
  p2: "border-p2-line",
  p3: "border-p3-line",
  p4: "border-p4-line",
  fault: "border-fault",
  accent: "border-accent",
};

const OF_TOKEN: Record<string, Tone> = {
  p1: "p1", "p1-text": "p1", "p1-line": "p1",
  p2: "p2", "p2-text": "p2", "p2-line": "p2",
  p3: "p3", "p3-text": "p3", "p3-line": "p3",
  p4: "p4", "p4-text": "p4", "p4-line": "p4",
  fault: "fault", "fault-text": "fault",
  accent: "accent", "accent-text": "accent",
  ok: "ok",
  cool: "cool", "cool-text": "cool",
  heat: "heat", "heat-text": "heat",
  dry: "dry", "dry-text": "dry",
  fanmode: "fan",
  water: "water", "water-text": "water",
  warm: "warm", "warm-text": "warm",
  light: "light",
};

/** The tone behind a colour the older helpers return ("var(--p2)" or "var(--p2-text)" → "p2"); undefined for neutral. */
export function toneOfColor(c?: string | null): Tone | undefined {
  const m = c ? /^var\(--([a-z0-9-]+)\)$/.exec(c.trim()) : null;
  return m ? OF_TOKEN[m[1]] : undefined;
}

/** The text class for such a colour: textClass("var(--p2)") → "text-p2-text"; undefined (inherit) for neutral. */
export const textClass = (c?: string | null): string | undefined => {
  const t = toneOfColor(c);
  return t ? TONE_TEXT[t] : undefined;
};

/** Join class names, skipping empty ones. */
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
