import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useMemo } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";

export type AppDialogAction = {
  label: string;
  onPress: () => void;
  selected?: boolean;
  destructive?: boolean;
  quiet?: boolean;
};

export function AppDialog({ visible, title, message, actions, onDismiss }: {
  visible: boolean;
  title: string;
  message?: string;
  actions: AppDialogAction[];
  onDismiss: () => void;
}) {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const primaryActions = actions.filter((action) => !action.quiet);
  const quietActions = actions.filter((action) => action.quiet);
  return (
    <Modal transparent visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onDismiss}>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} accessibilityRole="button" accessibilityLabel="Dismiss dialog" />
        <View style={styles.sheet} accessibilityViewIsModal accessibilityLabel={title}>
          <View style={styles.grabber} />
          <View style={styles.body}>
            <Text style={styles.title} accessibilityRole="header">{title}</Text>
            {message ? <Text style={styles.message}>{message}</Text> : null}
          </View>
          <ScrollView style={styles.list} contentContainerStyle={styles.actions} showsVerticalScrollIndicator={false}>
            {primaryActions.map((action, index) => (
              <Pressable
                key={action.label + index}
                onPress={action.onPress}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                accessibilityState={{ selected: Boolean(action.selected) }}
                style={({ pressed }) => [styles.action, index > 0 && styles.actionDivider, pressed && styles.actionPressed]}
              >
                <Text style={[styles.actionText, action.destructive && styles.destructiveText]}>{action.label}</Text>
                {action.selected ? <Ionicons name="checkmark" size={20} color={colors.accent} /> : null}
              </Pressable>
            ))}
          </ScrollView>
          {quietActions.map((action, index) => (
            <Pressable
              key={action.label + index}
              onPress={action.onPress}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              style={({ pressed }) => [styles.cancel, pressed && styles.actionPressed]}
            >
              <Text style={styles.cancelText}>{action.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}

function createStyles(colors: ThemePalette, isDark: boolean) {
  return StyleSheet.create({
    overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
    sheet: { width: "100%", maxHeight: "86%", borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 16, paddingBottom: 28, backgroundColor: isDark ? "#1C1C1E" : "#F2F2F7" },
    grabber: { alignSelf: "center", width: 38, height: 5, borderRadius: 3, marginTop: 9, marginBottom: 6, backgroundColor: isDark ? "rgba(255,255,255,0.32)" : "rgba(60,60,67,0.3)" },
    body: { paddingHorizontal: 6, paddingTop: 10, paddingBottom: 14 },
    title: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.4 },
    message: { color: colors.muted, fontSize: 14, lineHeight: 19, marginTop: 6 },
    list: { flexGrow: 0, borderRadius: 16, backgroundColor: isDark ? "#2C2C2E" : "#FFFFFF", overflow: "hidden" },
    actions: { paddingHorizontal: 16 },
    action: { minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
    actionDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: isDark ? "rgba(255,255,255,0.14)" : "rgba(60,60,67,0.16)" },
    actionPressed: { opacity: 0.55 },
    actionText: { color: colors.text, fontSize: 16, fontWeight: "500", flex: 1 },
    destructiveText: { color: colors.danger },
    cancel: { marginTop: 12, minHeight: 54, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: isDark ? "#2C2C2E" : "#FFFFFF" },
    cancelText: { color: colors.accent, fontSize: 16, fontWeight: "600" }
  });
}
