import { darkColors, lightColors, type ThemePalette } from "./colors";
import type { SurfaceStyle } from "../store/preferences";

/**
 * Selectable theme modules.
 *
 * These are original LumaMusic implementations written from the modules'
 * public preview screenshots and descriptions only. The source modules
 * (VitroGlass, Kanso, BitGlass) are not public / licence-cleared, so no
 * code, assets or exact design files from them are used here — each entry
 * below is our own palette/radius/glass token set that evokes the look,
 * with the original author credited in the Modules picker.
 */

export type ThemeModuleId = "default" | "vitroglass" | "kanso" | "bitglass";

export type ThemeRadius = {
  artwork: number;
  card: number;
  sheet: number;
  pill: number;
  mini: number;
  tab: number;
};

export type ThemeGlass = {
  /** Translucent material for the mini-player / tab bar / glass cards. */
  materialDark: string;
  materialLight: string;
  blurIntensity: number;
  /** Whether the liquid-glass rim/highlight layer is drawn. */
  liquid: boolean;
};

export type ThemeModule = {
  id: ThemeModuleId;
  name: string;
  author: string;
  detail: string;
  /** Surface finish the module forces; null = keep the user's preference. */
  surfaceStyle: SurfaceStyle | null;
  dark: ThemePalette;
  light: ThemePalette;
  radius: ThemeRadius;
  glass: ThemeGlass;
  /** Gradient stops for the picker preview swatch. */
  preview: [string, string, string];
  /** Kanso-style "Hop in" quick grid at the top of Home. */
  homeLayout: "shelves" | "hopIn";
  /** BitGlass-style current/next lyric lines under the player metadata. */
  lyricPreview: boolean;
};

const defaultModule: ThemeModule = {
  id: "default",
  name: "LumaMusic",
  author: "LumaMusic",
  detail: "The current Apple Music-style look",
  surfaceStyle: null,
  dark: darkColors,
  light: lightColors,
  radius: { artwork: 12, card: 16, sheet: 28, pill: 999, mini: 22, tab: 30 },
  glass: {
    materialDark: "rgba(28,28,30,0.52)",
    materialLight: "rgba(249,249,249,0.52)",
    blurIntensity: 55,
    liquid: true
  },
  preview: ["#FA2D48", "#3A3A3C", "#000000"],
  homeLayout: "shelves",
  lyricPreview: false
};

// Liquid glass: blue-black depth, translucent layered surfaces, bright rim
// borders and very round corners, sky accent.
const vitroGlass: ThemeModule = {
  id: "vitroglass",
  name: "VitroGlass",
  author: "alec",
  detail: "Liquid glass — translucent layers over deep colour",
  surfaceStyle: "liquid",
  dark: {
    background: "#0B0E14",
    surface: "rgba(148,178,214,0.14)",
    surfaceElevated: "rgba(180,205,235,0.20)",
    surfaceSoft: "rgba(255,255,255,0.16)",
    border: "rgba(255,255,255,0.28)",
    text: "#FFFFFF",
    muted: "rgba(255,255,255,0.72)",
    subtle: "rgba(255,255,255,0.54)",
    accent: "#6EC6FF",
    accentStrong: "#38BDF8",
    onAccent: "#06283D",
    mint: "#34D399",
    pink: "#F9A8D4",
    orange: "#FDBA74",
    danger: "#FB7185"
  },
  light: {
    background: "#EAF2F8",
    surface: "rgba(255,255,255,0.55)",
    surfaceElevated: "rgba(255,255,255,0.78)",
    surfaceSoft: "rgba(125,180,225,0.28)",
    border: "rgba(70,130,180,0.28)",
    text: "#0B2239",
    muted: "rgba(11,34,57,0.66)",
    subtle: "rgba(11,34,57,0.66)",
    accent: "#0284C7",
    accentStrong: "#0369A1",
    onAccent: "#FFFFFF",
    mint: "#047857",
    pink: "#BE185D",
    orange: "#C2410C",
    danger: "#BE123C"
  },
  radius: { artwork: 18, card: 26, sheet: 36, pill: 999, mini: 28, tab: 34 },
  glass: {
    materialDark: "rgba(30,45,66,0.42)",
    materialLight: "rgba(235,245,255,0.45)",
    blurIntensity: 70,
    liquid: true
  },
  preview: ["#38BDF8", "#818CF8", "#FB7185"],
  homeLayout: "shelves",
  lyricPreview: false
};

// Minimal dark: near-black matte surfaces, quiet hairlines, soft green
// accent, generous rounding and the Hop-in quick grid on Home.
const kanso: ThemeModule = {
  id: "kanso",
  name: "Kanso",
  author: "SaikoKurami",
  detail: "Minimal dark with a Hop-in quick grid",
  surfaceStyle: "matte",
  dark: {
    background: "#050607",
    surface: "#101214",
    surfaceElevated: "#171A1D",
    surfaceSoft: "#1E2226",
    border: "rgba(255,255,255,0.08)",
    text: "#F5F7F5",
    muted: "rgba(245,247,245,0.58)",
    subtle: "rgba(245,247,245,0.54)",
    accent: "#9BE15D",
    accentStrong: "#7CC24A",
    onAccent: "#12240A",
    mint: "#9BE15D",
    pink: "#E8A2B8",
    orange: "#E0B084",
    danger: "#E57373"
  },
  light: {
    background: "#F7F7F4",
    surface: "#FFFFFF",
    surfaceElevated: "#FFFFFF",
    surfaceSoft: "#ECEEE9",
    border: "rgba(20,30,20,0.10)",
    text: "#14181A",
    muted: "rgba(20,24,26,0.60)",
    subtle: "rgba(20,24,26,0.66)",
    accent: "#4D7C0F",
    accentStrong: "#3F6212",
    onAccent: "#FFFFFF",
    mint: "#4D7C0F",
    pink: "#BE185D",
    orange: "#C2410C",
    danger: "#B91C1C"
  },
  radius: { artwork: 20, card: 22, sheet: 30, pill: 999, mini: 24, tab: 32 },
  glass: {
    materialDark: "rgba(16,18,20,0.92)",
    materialLight: "rgba(255,255,255,0.92)",
    blurIntensity: 20,
    liquid: false
  },
  preview: ["#A3E635", "#3F6212", "#0B0D0E"],
  homeLayout: "hopIn",
  lyricPreview: false
};

// Dark glass: warm near-black, frosted translucent panels, rose accent and
// a live lyric preview in the player.
const bitGlass: ThemeModule = {
  id: "bitglass",
  name: "BitGlass",
  author: "cannavis",
  detail: "Dark frosted glass with a lyric preview",
  surfaceStyle: "frosted",
  dark: {
    background: "#0A0908",
    surface: "rgba(255,244,230,0.08)",
    surfaceElevated: "rgba(255,244,230,0.13)",
    surfaceSoft: "rgba(255,255,255,0.14)",
    border: "rgba(255,255,255,0.20)",
    text: "#FFF8F0",
    muted: "rgba(255,248,240,0.62)",
    subtle: "rgba(255,248,240,0.54)",
    accent: "#FF4D6D",
    accentStrong: "#E5385B",
    onAccent: "#FFFFFF",
    mint: "#4ADE80",
    pink: "#FF8FA3",
    orange: "#FB923C",
    danger: "#F87171"
  },
  light: {
    background: "#FBF3EC",
    surface: "rgba(255,255,255,0.62)",
    surfaceElevated: "rgba(255,255,255,0.85)",
    surfaceSoft: "rgba(255,180,190,0.30)",
    border: "rgba(160,80,80,0.22)",
    text: "#2A1512",
    muted: "rgba(42,21,18,0.62)",
    subtle: "rgba(42,21,18,0.66)",
    accent: "#D61C4E",
    accentStrong: "#B3123F",
    onAccent: "#FFFFFF",
    mint: "#15803D",
    pink: "#DB2777",
    orange: "#C2410C",
    danger: "#B91C1C"
  },
  radius: { artwork: 14, card: 20, sheet: 32, pill: 999, mini: 26, tab: 30 },
  glass: {
    materialDark: "rgba(24,20,18,0.55)",
    materialLight: "rgba(255,244,236,0.55)",
    blurIntensity: 65,
    liquid: true
  },
  preview: ["#FF4D6D", "#7F1D2D", "#1C1917"],
  homeLayout: "shelves",
  lyricPreview: true
};

export const THEME_MODULES: ThemeModule[] = [defaultModule, vitroGlass, kanso, bitGlass];

export const THEME_MODULE_IDS = THEME_MODULES.map((module) => module.id);

/** Unknown/corrupt persisted values fall back to the default Apple look. */
export function resolveThemeModule(id: unknown): ThemeModule {
  return THEME_MODULES.find((module) => module.id === id) ?? defaultModule;
}
