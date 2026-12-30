import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme/useTheme";

/**
 * Decorative backdrop. Kept deliberately cheap: a small memoized set of dots
 * in a theme colour instead of 180 always-mounted views in a fixed grey that
 * was too strong on light backgrounds.
 */
export const DotPattern = memo(function DotPattern() {
  const { isDark } = useTheme();
  const dots = useMemo(() => Array.from({ length: 72 }, (_, index) => index), []);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.pattern, { opacity: isDark ? 0.16 : 0.08 }]}
    >
      {dots.map((index) => (
        <View key={index} style={[styles.dot, { backgroundColor: isDark ? "#77777D" : "#3C3C43" }]} />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  pattern: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    flexWrap: "wrap",
    alignContent: "flex-start",
    justifyContent: "space-around",
    paddingTop: 18
  },
  dot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    marginHorizontal: 14,
    marginVertical: 18
  }
});
