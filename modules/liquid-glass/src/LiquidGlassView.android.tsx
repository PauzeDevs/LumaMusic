import { StyleSheet, View } from "react-native";
import type { LiquidGlassViewProps } from "./LiquidGlassView";
import { useTheme } from "../../../theme/useTheme";

/**
 * Android glass fallback: a single clipped, neutral surface edge.
 * Stacked translucent overlays can create pale rectangular patches on Android.
 */
export function LiquidGlassView({ style, cornerRadius = 24 }: LiquidGlassViewProps) {
  const { isDark } = useTheme();
  const radius = Math.max(0, cornerRadius);

  return (
    <View
      pointerEvents="none"
      style={[
        styles.surface,
        {
          borderRadius: radius,
          borderColor: isDark ? "rgba(255,255,255,0.12)" : "rgba(20,24,32,0.14)"
        },
        style
      ]}
    />
  );
}

const styles = StyleSheet.create({
  surface: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "transparent",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden"
  }
});
