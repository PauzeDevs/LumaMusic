import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme/useTheme";

type ActionProps = { icon: string; label: string; onPress: () => void; active?: boolean };
export function GlassActionPill({ icon, label, onPress, active = false }: ActionProps) {
  const { colors } = useTheme();
  return <Pressable onPress={onPress} style={({ pressed }) => [styles.action, { opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.96 : 1 }] }]} accessibilityRole="button" accessibilityLabel={label}>
    <View style={[styles.actionDisc, { backgroundColor: colors.surface }]}>
      <Ionicons name={icon as never} size={22} color={active ? colors.accent : colors.text} />
    </View>
    <Text numberOfLines={1} style={[styles.actionLabel, { color: active ? colors.text : colors.muted }]}>{label}</Text>
  </Pressable>;
}

type SegmentProps<T extends string> = { values: readonly T[]; selected: T; onSelect: (value: T) => void };
export function GlassSegmentedPill<T extends string>({ values, selected, onSelect }: SegmentProps<T>) {
  const { colors } = useTheme();
  return <View style={[styles.segmentShell, { backgroundColor: colors.surface }]}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.segmentContent} keyboardShouldPersistTaps="handled">
      {values.map((value) => {
        const active = value === selected;
        return <Pressable key={value} onPress={() => onSelect(value)} style={[styles.segment, active && { backgroundColor: colors.surfaceElevated }]} accessibilityRole="tab" accessibilityLabel={value} accessibilityState={{ selected: active }}>
          <Text style={[styles.segmentText, { color: active ? colors.text : colors.muted }, active && styles.segmentTextActive]}>{value}</Text>
        </Pressable>;
      })}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  action: { width: 72, alignItems: "center", gap: 6 },
  actionDisc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center" },
  actionLabel: { fontSize: 12, fontWeight: "400" },
  segmentShell: { minHeight: 48, borderRadius: 10, overflow: "hidden", justifyContent: "center" },
  segmentContent: { padding: 3, alignItems: "center", gap: 2 },
  segment: { minHeight: 48, paddingHorizontal: 14, borderRadius: 8, alignItems: "center", justifyContent: "center", shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  segmentText: { fontSize: 13, fontWeight: "500" },
  segmentTextActive: { fontWeight: "600" }
});
