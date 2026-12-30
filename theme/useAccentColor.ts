import { useTheme } from "./useTheme";

/** Accent colour for the active appearance mode (light mode uses deeper hues). */
export function useAccentColor() {
  return useTheme().colors.accent;
}
