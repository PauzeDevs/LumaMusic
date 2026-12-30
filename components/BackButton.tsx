import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import type { Href } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";
import { useTheme } from "../theme/useTheme";
import { goBackOr } from "./navigation";

type Props = {
  /** Visible label. Use "Back" unless the previous screen is known. */
  label?: string;
  /** Where to land when there is no history (deep link / cold start). */
  fallback?: Href;
  color?: string;
  icon?: "chevron-back" | "chevron-down";
  onPress?: () => void;
};

export function BackButton({ label = "Back", fallback = "/(tabs)", color, icon = "chevron-back", onPress }: Props) {
  const { colors } = useTheme();
  const tint = color ?? colors.accent;
  return (
    <Pressable
      onPress={onPress ?? (() => goBackOr(fallback))}
      style={styles.back}
      accessibilityRole="button"
      accessibilityLabel={label === "Back" ? "Go back" : `Back to ${label}`}
      hitSlop={8}
    >
      <Ionicons name={icon} size={24} color={tint} />
      <Text numberOfLines={1} style={[styles.backText, { color: tint }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", flexShrink: 0, minWidth: 88, paddingVertical: 8, paddingRight: 12, minHeight: 44 },
  backText: { fontSize: 17, flexShrink: 0, paddingRight: 6 }
});
