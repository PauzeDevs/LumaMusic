export type ThemePalette = {
  background: string; surface: string; surfaceElevated: string; surfaceSoft: string;
  border: string; text: string; muted: string; subtle: string; accent: string;
  accentStrong: string; mint: string; pink: string; orange: string; danger: string;
};

// Apple Music-style palettes: true black / white pages, grouped surfaces,
// secondary-label greys and hairline separators.
export const darkColors: ThemePalette = {
  background: "#000000", surface: "#1C1C1E", surfaceElevated: "#2C2C2E",
  surfaceSoft: "#2C2C2E", border: "rgba(84,84,88,0.55)", text: "#FFFFFF",
  muted: "#98989F", subtle: "#636366", accent: "#FA2D48", accentStrong: "#E0213C",
  mint: "#30D158", pink: "#FF6482", orange: "#FF9F0A", danger: "#FF453A"
};

export const lightColors: ThemePalette = {
  background: "#FFFFFF", surface: "#F2F2F7", surfaceElevated: "#FFFFFF",
  surfaceSoft: "#E9E9EB", border: "rgba(60,60,67,0.14)", text: "#000000",
  muted: "#6E6E73", subtle: "#AEAEB2", accent: "#FA2D48", accentStrong: "#D91E38",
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
