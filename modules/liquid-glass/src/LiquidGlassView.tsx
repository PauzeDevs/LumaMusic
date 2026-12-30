import { requireNativeViewManager } from "expo-modules-core";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "../../../theme/useTheme";

export type LiquidGlassViewProps = {
  style?: StyleProp<ViewStyle>;
  cornerRadius?: number;
  pointerEvents?: ViewProps["pointerEvents"];
};

// The native Liquid Glass view is iOS-only and only present in builds that
// include the local module. Resolving it must never crash startup (Expo Go,
// older dev builds), so fall back to the styled View on any failure.
function loadNativeView() {
  if (Platform.OS !== "ios") return null;
  try {
    return requireNativeViewManager<LiquidGlassViewProps>("LiquidGlass");
  } catch {
    return null;
  }
}
const NativeLiquidGlassView = loadNativeView();

export function LiquidGlassView({ style, cornerRadius = 24 }: LiquidGlassViewProps) {
  const { isDark } = useTheme();
  const radius = Math.max(0, cornerRadius);
  if (NativeLiquidGlassView) {
    return (
      <NativeLiquidGlassView
        style={style}
        cornerRadius={radius}
        pointerEvents="none"
        // @ts-expect-error decorative only
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    );
  }
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        style,
        styles.fallback,
        {
          borderRadius: radius,
          backgroundColor: isDark ? "rgba(255,255,255,0.025)" : "rgba(255,255,255,0.35)",
          borderColor: isDark ? "rgba(255,255,255,0.10)" : "rgba(20,24,32,0.12)"
        }
      ]}
    />
  );
}

const styles = StyleSheet.create({
  fallback: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden"
  }
});
