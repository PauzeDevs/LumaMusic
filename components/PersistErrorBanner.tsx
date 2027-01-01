import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { getPersistErrors, subscribePersistErrors } from "../store/persistedStorage";
import { useTheme } from "../theme/useTheme";

/**
 * A refused/failed save must be visible where the user is, not only on
 * the Privacy screen: otherwise the in-memory library silently
 * diverges from disk and a relaunch "loses" changes with no warning.
 * The banner stays while the error persists and opens Privacy, which
 * lists the same errors with the clear-data controls.
 */
export function PersistErrorBanner() {
  const { colors } = useTheme();
  const [errors, setErrors] = useState(getPersistErrors());
  useEffect(() => subscribePersistErrors(() => setErrors(getPersistErrors())), []);
  if (!errors.length) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Saved data problem. Open Privacy for details."
      onPress={() => router.push("/privacy")}
      style={[styles.banner, { backgroundColor: colors.surface, borderColor: colors.danger ?? "#E05A67" }]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: colors.danger ?? "#E05A67" }]}>Some changes could not be saved</Text>
        <Text style={[styles.body, { color: colors.muted }]} numberOfLines={3}>
          {errors.map((error) => error.message).join(" ")}
        </Text>
      </View>
      <Text style={[styles.chevron, { color: colors.muted }]}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: "absolute",
    top: 52,
    left: 0,
    right: 0,
    zIndex: 50,
    elevation: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1
  },
  title: { fontSize: 14, fontWeight: "700" },
  body: { fontSize: 13, lineHeight: 17, marginTop: 2 },
  chevron: { fontSize: 20 }
});
