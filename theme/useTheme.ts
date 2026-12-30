import { useMemo } from "react";
import { useColorScheme } from "react-native";
import { usePreferencesStore } from "../store/preferences";
import { darkAccents, darkColors, darkOnAccents, lightAccents, lightColors, lightOnAccents, type ThemePalette } from "./colors";

export function useTheme() {
  const systemScheme = useColorScheme();
  const appearanceMode = usePreferencesStore((state) => state.appearanceMode);
  const accentTheme = usePreferencesStore((state) => state.accentTheme);
  const surfaceStyle = usePreferencesStore((state) => state.surfaceStyle);
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const mode = appearanceMode === "system" ? (systemScheme === "light" ? "light" : "dark") : appearanceMode;
  // Memoized so style factories keyed on `colors` do not rebuild every render.
  const colors = useMemo<ThemePalette>(() => {
    const base = mode === "light" ? lightColors : darkColors;
    const accent = mode === "light" ? lightAccents[accentTheme] : darkAccents[accentTheme];
    return {
      ...base,
      accent,
      accentStrong: accentTheme === "red" ? base.accentStrong : accent,
      onAccent: mode === "light" ? lightOnAccents[accentTheme] : darkOnAccents[accentTheme]
    };
  }, [mode, accentTheme]);
  return {
    mode, isDark: mode === "dark", surfaceStyle, motionStyle, colors,
    blurTint: mode === "dark" ? "dark" as const : "light" as const
  };
}
