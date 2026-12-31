/**
 * Re'cap colour tokens — the ONE place card colours live.
 *
 * Aarav held his own Re'cap colour combinations to supply later; when they
 * arrive, swap the hex values in RECAP_CARD_TOKENS below and every card,
 * decoration and share image follows. Nothing else in the Re'cap UI should
 * hardcode a card colour.
 *
 * Gradients are then personalised per card (see gradientForCard): sampled
 * artwork colours when a caller supplies them, otherwise a bounded hue
 * shift seeded by the artwork URL over these tokens, plus a blurred
 * artwork wash rendered by the card itself. There is no colour-extraction
 * library in the app's dependencies, so sampled colours are an input, not
 * something this module invents.
 */

export type RecapCardKind =
  | "intro" | "minutes" | "top-song" | "top-songs" | "top-artist"
  | "top-artists" | "top-album" | "days" | "genre" | "share";

export type RecapDecoration = "burst" | "rings" | "stripes" | "dots" | "arc" | "checker";

export type RecapCardToken = {
  /** Top → middle → bottom gradient stops. Bottom stop carries the text. */
  gradient: [string, string, string];
  /** Primary text colour; must read on the bottom gradient stop. */
  ink: string;
  /** Secondary text colour. */
  subInk: string;
  /** Sticker / rank / highlight colour. */
  accent: string;
  /** Text colour on top of `accent`. */
  onAccent: string;
  chipBg: string;
  chipInk: string;
  decoration: RecapDecoration;
};

export const RECAP_CARD_TOKENS: Record<RecapCardKind, RecapCardToken> = {
  intro: {
    gradient: ["#7C3AED", "#4C1D95", "#1E0A3C"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.82)", accent: "#C6F24E", onAccent: "#1E0A3C",
    chipBg: "#C6F24E", chipInk: "#1E0A3C", decoration: "burst"
  },
  minutes: {
    gradient: ["#FF7A45", "#FF5A3C", "#E83A26"], ink: "#1A0B06",
    subInk: "rgba(26,11,6,0.78)", accent: "#1A0B06", onAccent: "#FFD9C7",
    chipBg: "#1A0B06", chipInk: "#FFFFFF", decoration: "rings"
  },
  "top-song": {
    gradient: ["#FA2D48", "#A4133C", "#2B0714"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.84)", accent: "#FFD166", onAccent: "#2B0714",
    chipBg: "#FFFFFF", chipInk: "#A4133C", decoration: "stripes"
  },
  "top-songs": {
    gradient: ["#0E9F8A", "#076B5C", "#03231E"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.82)", accent: "#FFE45E", onAccent: "#03231E",
    chipBg: "#FFE45E", chipInk: "#03231E", decoration: "dots"
  },
  "top-artist": {
    gradient: ["#3B5BFF", "#2438B8", "#0A1030"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.84)", accent: "#7DF0FF", onAccent: "#0A1030",
    chipBg: "#7DF0FF", chipInk: "#0A1030", decoration: "arc"
  },
  "top-artists": {
    gradient: ["#FFD34D", "#FFC531", "#F59E0B"], ink: "#241300",
    subInk: "rgba(36,19,0,0.76)", accent: "#241300", onAccent: "#FFE9B8",
    chipBg: "#241300", chipInk: "#FFC531", decoration: "checker"
  },
  "top-album": {
    gradient: ["#B04FE0", "#6D28A8", "#22083A"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.82)", accent: "#FF9ECF", onAccent: "#22083A",
    chipBg: "#FF9ECF", chipInk: "#22083A", decoration: "rings"
  },
  days: {
    gradient: ["#22C55E", "#15803D", "#052E16"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.84)", accent: "#FEF08A", onAccent: "#052E16",
    chipBg: "#FEF08A", chipInk: "#052E16", decoration: "dots"
  },
  genre: {
    gradient: ["#06B6D4", "#0369A1", "#082F49"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.84)", accent: "#FDE68A", onAccent: "#082F49",
    chipBg: "#FDE68A", chipInk: "#082F49", decoration: "stripes"
  },
  share: {
    gradient: ["#FA2D48", "#7A1030", "#12060B"], ink: "#FFFFFF",
    subInk: "rgba(255,255,255,0.84)", accent: "#C6F24E", onAccent: "#12060B",
    chipBg: "#C6F24E", chipInk: "#12060B", decoration: "burst"
  }
};

/* ---------- pure colour maths (unit-tested) ---------- */

export type Rgb = { r: number; g: number; b: number };

export function parseHexColour(value: unknown): Rgb | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) return null;
  const hex = match[1].length === 3 ? match[1].split("").map((c) => c + c).join("") : match[1];
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16)
  };
}

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
export function toHexColour({ r, g, b }: Rgb): string {
  return "#" + [r, g, b].map((n) => clamp255(n).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h, s, l };
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const light = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  const [rn, gn, bn] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x]
    : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (rn + m) * 255, g: (gn + m) * 255, b: (bn + m) * 255 };
}

/** Shift a colour's hue, optionally forcing saturation/lightness. */
export function shiftColour(hex: string, hueShift: number, saturation?: number, lightness?: number): string {
  const rgb = parseHexColour(hex);
  if (!rgb) return hex;
  const hsl = rgbToHsl(rgb);
  return toHexColour(hslToRgb(hsl.h + hueShift, saturation ?? hsl.s, lightness ?? hsl.l));
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexColour(hex);
  if (!rgb) return 0;
  const channel = (n: number) => {
    const v = n / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Deterministic hue shift (-24°..+24°) seeded by an artwork URL, so the
 * same artwork always lands on the same personalised gradient and
 * different artwork visibly recolours the card. Bounded so token contrast
 * relationships survive the shift.
 */
export function artworkSeedHueShift(artwork?: string | null): number {
  if (!artwork) return 0;
  let hash = 0;
  for (let i = 0; i < artwork.length; i++) hash = (hash * 31 + artwork.charCodeAt(i)) >>> 0;
  return (hash % 49) - 24;
}

/**
 * Build a vibrant three-stop gradient from sampled artwork colours.
 * The most saturated colour leads; stops deepen toward the bottom so
 * white ink keeps contrast where the text sits. Returns null when no
 * usable colour is supplied (caller falls back to the card token).
 */
export function deriveGradientFromArtworkColours(colours?: readonly string[] | null): [string, string, string] | null {
  const parsed = (colours ?? [])
    .map((colour) => ({ hex: colour, rgb: parseHexColour(colour) }))
    .filter((entry): entry is { hex: string; rgb: Rgb } => entry.rgb !== null)
    .map((entry) => ({ ...entry, hsl: rgbToHsl(entry.rgb) }))
    // Near-grey samples make muddy gradients; keep only chromatic ones.
    .filter((entry) => entry.hsl.s >= 0.18);
  if (!parsed.length) return null;
  const lead = [...parsed].sort((a, b) => b.hsl.s - a.hsl.s)[0];
  const saturation = Math.max(0.55, Math.min(0.92, lead.hsl.s + 0.15));
  const top = toHexColour(hslToRgb(lead.hsl.h, saturation, 0.52));
  const middle = toHexColour(hslToRgb(lead.hsl.h + 18, saturation, 0.34));
  // Deepen the text zone until white ink clears WCAG AA for large text
  // with headroom; the loop is bounded and always terminates.
  let bottomLightness = 0.18;
  let bottom = toHexColour(hslToRgb(lead.hsl.h + 32, Math.min(0.85, saturation), bottomLightness));
  while (contrastRatio("#FFFFFF", bottom) < 5.5 && bottomLightness > 0.04) {
    bottomLightness -= 0.02;
    bottom = toHexColour(hslToRgb(lead.hsl.h + 32, Math.min(0.85, saturation), bottomLightness));
  }
  return [top, middle, bottom];
}

export type RecapCardTheme = RecapCardToken & { gradient: [string, string, string] };

/**
 * Resolve a card's theme: sampled artwork colours win when supplied
 * (white ink, since the derived bottom stop is deepened for it);
 * otherwise the named token, hue-shifted by the artwork seed.
 */
export function gradientForCard(
  kind: RecapCardKind,
  options?: { artwork?: string | null; artworkColours?: readonly string[] | null }
): RecapCardTheme {
  const token = RECAP_CARD_TOKENS[kind] ?? RECAP_CARD_TOKENS.share;
  const derived = deriveGradientFromArtworkColours(options?.artworkColours);
  if (derived) {
    return {
      ...token,
      gradient: derived,
      ink: "#FFFFFF",
      subInk: "rgba(255,255,255,0.84)",
      accent: shiftColour(derived[0], 140, 0.85, 0.72),
      onAccent: derived[2],
      chipBg: "#FFFFFF",
      chipInk: derived[1]
    };
  }
  const shift = artworkSeedHueShift(options?.artwork);
  if (!shift) return { ...token, gradient: [...token.gradient] };
  return {
    ...token,
    gradient: token.gradient.map((stop) => shiftColour(stop, shift)) as [string, string, string],
    accent: shiftColour(token.accent, shift),
    chipBg: shiftColour(token.chipBg, shift),
    chipInk: shiftColour(token.chipInk, shift)
  };
}
