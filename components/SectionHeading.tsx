import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useTheme } from "../theme/useTheme";

type Props = { title: string; action?: string; onPress?: () => void };

export function SectionHeading({ title, action = "See all", onPress }: Props) {
  const { colors } = useTheme();
  const styles = StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 13 },
    title: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
    action: { flexDirection: "row", alignItems: "center", gap: 3 },
    actionText: { color: colors.accent, fontSize: 15, fontWeight: "400" }
  });
  return <View style={styles.row}>
    <Text style={styles.title}>{title}</Text>
    {onPress ? <Pressable onPress={onPress} style={styles.action}>
      <Text style={styles.actionText}>{action}</Text><Ionicons name="chevron-forward" size={15} color={colors.accent} />
    </Pressable> : null}
  </View>;
}
