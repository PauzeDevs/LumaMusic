export type ThemePalette = {
  background: string; surface: string; surfaceElevated: string; surfaceSoft: string;
  border: string; text: string; muted: string; subtle: string; accent: string;
  accentStrong: string; onAccent: string; mint: string; pink: string; orange: string; danger: string;
};

// Apple Music-style palettes: true black / white pages, grouped surfaces,
// secondary-label greys and hairline separators.
export const darkColors: ThemePalette = {
  background: "#000000", surface: "#1C1C1E", surfaceElevated: "#2C2C2E",
  surfaceSoft: "#2C2C2E", border: "rgba(255,255,255,0.16)", text: "#FFFFFF",
  // Dark-mode text is white only: secondary/tertiary are white at reduced
  // opacity, never grey/blue-tinted. Opacities keep small text at >=4.5:1
  // on black (0.54 white is ~5.9:1; the old 0.38 was ~3.4:1).
  muted: "rgba(255,255,255,0.68)", subtle: "rgba(255,255,255,0.54)", accent: "#FA2D48", accentStrong: "#E0213C", onAccent: "#FFFFFF",
  mint: "#30D158", pink: "#FF6482", orange: "#FF9F0A", danger: "#FF453A"
};

export const lightColors: ThemePalette = {
  background: "#FFFFFF", surface: "#F2F2F7", surfaceElevated: "#FFFFFF",
  surfaceSoft: "#E9E9EB", border: "rgba(60,60,67,0.14)", text: "#000000",
  muted: "#5F5F66", subtle: "#76767E", accent: "#FA2D48", accentStrong: "#D91E38", onAccent: "#FFFFFF",
  mint: "#248A3D", pink: "#D30F45", orange: "#C93400", danger: "#D70015"
};

export const colors = darkColors;
export const spacing = { xs: 6, sm: 10, md: 16, screen: 20, lg: 22, xl: 30, xxl: 40 } as const;
export const radius = { artwork: 12, card: 16, sheet: 28, pill: 999 } as const;

// SF-style type scale (system font on both platforms).
export const typography = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.4 },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: "700", letterSpacing: -0.3 },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 22, fontWeight: "400" },
  subhead: { fontSize: 15, lineHeight: 20, fontWeight: "400" },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" }
} as const;

export type AccentThemeName = "red" | "violet" | "blue" | "green" | "amber" | "rose" | "arctic" | "mono";
// Pastel accents read well on black but wash out on white, so light mode uses
// deeper variants of the same hues (mono flips to near-black).
export const darkAccents: Record<AccentThemeName, string> = {
  red: "#FA2D48", violet: "#B69BFF", blue: "#72B7F4", green: "#35B88A",
  amber: "#E7A84B", rose: "#F080A8", arctic: "#8BD9E8", mono: "#D5D5D5"
};
export const lightAccents: Record<AccentThemeName, string> = {
  red: "#D7002E", violet: "#6D28D9", blue: "#0B63CE", green: "#0B7A55",
  amber: "#9A5B00", rose: "#C2185B", arctic: "#0E7490", mono: "#1C1C1E"
};
export const darkOnAccents: Record<AccentThemeName, string> = {
  red: "#FFFFFF", violet: "#241243", blue: "#0A2A44", green: "#06382A",
  amber: "#3D2703", rose: "#4A0E24", arctic: "#083344", mono: "#1C1C1E"
};
export const lightOnAccents: Record<AccentThemeName, string> = {
  red: "#FFFFFF", violet: "#FFFFFF", blue: "#FFFFFF", green: "#FFFFFF",
  amber: "#FFFFFF", rose: "#FFFFFF", arctic: "#FFFFFF", mono: "#FFFFFF"
};
