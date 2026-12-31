import { useMemo } from "react";
import { useColorScheme } from "react-native";
import { usePreferencesStore } from "../store/preferences";
import { darkAccents, darkColors, darkOnAccents, lightAccents, lightColors, lightOnAccents, type ThemePalette } from "./colors";
import { resolveThemeModule } from "./themeModules";

export function useTheme() {
  const systemScheme = useColorScheme();
  const appearanceMode = usePreferencesStore((state) => state.appearanceMode);
  const accentTheme = usePreferencesStore((state) => state.accentTheme);
  const surfaceStylePref = usePreferencesStore((state) => state.surfaceStyle);
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const themeModuleId = usePreferencesStore((state) => state.themeModule);
  const themeModule = resolveThemeModule(themeModuleId);
  const mode = appearanceMode === "system" ? (systemScheme === "light" ? "light" : "dark") : appearanceMode;
  // Memoized so style factories keyed on `colors` do not rebuild every render.
  // The default module keeps the user's accent choice; a theme module brings
  // its own accent/surfaces so the whole look changes together.
  const colors = useMemo<ThemePalette>(() => {
    if (themeModule.id !== "default") return mode === "light" ? themeModule.light : themeModule.dark;
    const base = mode === "light" ? lightColors : darkColors;
    const accent = mode === "light" ? lightAccents[accentTheme] : darkAccents[accentTheme];
    return {
      ...base,
      accent,
      accentStrong: accentTheme === "red" ? base.accentStrong : accent,
      onAccent: mode === "light" ? lightOnAccents[accentTheme] : darkOnAccents[accentTheme]
    };
  }, [mode, accentTheme, themeModule]);
  // Always-dark palette for artwork-first surfaces (Now Playing), following
  // the active theme module even when the app appearance is light.
  const darkPalette = useMemo<ThemePalette>(() => {
    if (themeModule.id !== "default") return themeModule.dark;
    const accent = darkAccents[accentTheme];
    return {
      ...darkColors,
      accent,
      accentStrong: accentTheme === "red" ? darkColors.accentStrong : accent,
      onAccent: darkOnAccents[accentTheme]
    };
  }, [accentTheme, themeModule]);
  return {
    mode,
    isDark: mode === "dark",
    // A theme module forces its surface finish; default keeps the preference.
    surfaceStyle: themeModule.surfaceStyle ?? surfaceStylePref,
    motionStyle,
    colors,
    darkPalette,
    themeModule,
    radius: themeModule.radius,
    glass: themeModule.glass,
    blurTint: mode === "dark" ? "dark" as const : "light" as const
  };
}
