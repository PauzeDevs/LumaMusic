import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useTheme } from "../theme/useTheme";

type Props = { title: string; action?: string; onPress?: () => void };

export function SectionHeading({ title, action = "See all", onPress }: Props) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">{title}</Text>
      {onPress ? (
        <Pressable onPress={onPress} style={styles.action} accessibilityRole="button" accessibilityLabel={`${action}: ${title}`} hitSlop={8}>
          <Text style={[styles.actionText, { color: colors.accent }]}>{action}</Text>
          <Ionicons name="chevron-forward" size={15} color={colors.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 13 },
  title: { fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  action: { flexDirection: "row", alignItems: "center", gap: 3, minHeight: 36 },
  actionText: { fontSize: 15, fontWeight: "400" }
});
