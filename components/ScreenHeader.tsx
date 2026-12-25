import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import { typography } from "../theme/colors";

type Props = {
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  /** Set to 0 when the parent scroll content already provides screen padding. */
  horizontalPadding?: number;
};

/**
 * Apple Music-style large title header: one big, tight-tracked title at the
 * top of each tab, with an optional trailing action (usually the profile
 * avatar) aligned to the same baseline.
 */
export function ScreenHeader({ title, subtitle, trailing, horizontalPadding = 20 }: Props) {
  const { colors } = useTheme();
  return (
    <View style={[styles.wrap, { paddingHorizontal: horizontalPadding }]}>
      <View style={styles.copy}>
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        {subtitle ? <Text style={[styles.subtitle, { color: colors.muted }]}>{subtitle}</Text> : null}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 10,
    paddingBottom: 14
  },
  copy: { flex: 1, minWidth: 0 },
  title: { ...typography.largeTitle },
  subtitle: { ...typography.subhead, marginTop: 2 },
  trailing: { flexDirection: "row", alignItems: "center", gap: 10, marginLeft: 12 }
});
