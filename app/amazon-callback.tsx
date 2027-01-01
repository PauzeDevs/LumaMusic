import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../theme/useTheme";

/**
 * Placeholder for Amazon Music account import. Amazon's Music Web API
 * is approval-gated (closed beta): a Login with Amazon profile alone
 * cannot read playlists, so there is no honest account login to offer
 * yet. Public Amazon Music playlist links import fine from the import
 * screen. This route exists so the website callback page
 * (amazon-callback.html) has somewhere truthful to land.
 */
export default function AmazonCallbackScreen() {
  const { colors } = useTheme();
  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.content}>
        <Text style={[styles.title, { color: colors.text }]}>Amazon Music</Text>
        <Text style={[styles.copy, { color: colors.muted }]}>
          Account import isn't available yet — Amazon only grants playlist access to approved
          developers in its closed beta. Public Amazon Music playlist links work today:
          paste one on the import screen.
        </Text>
        <Pressable
          style={[styles.button, { backgroundColor: colors.surface }]}
          onPress={() => router.replace("/import-playlist")}
        >
          <Text style={[styles.buttonText, { color: colors.accent }]}>Import a public link</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, gap: 14 },
  title: { fontSize: 28, fontWeight: "700", textAlign: "center" },
  copy: { fontSize: 16, lineHeight: 22, textAlign: "center" },
  button: { minHeight: 46, borderRadius: 12, paddingHorizontal: 20, alignItems: "center", justifyContent: "center", marginTop: 8 },
  buttonText: { fontSize: 17, fontWeight: "600" }
});
