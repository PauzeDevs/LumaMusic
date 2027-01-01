import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { completeSpotifyLogin } from "../services/spotifyAccount";
import { useTheme } from "../theme/useTheme";

/**
 * lumamusic://spotify-callback?code=…&state=… — reached via the website
 * callback page (https://lumamusic.devs.surf/spotify-callback.html),
 * which is the redirect URI registered with Spotify. Exchanges the code
 * (PKCE, state-checked) and lands on the import screen connected.
 * The code is never stored or logged.
 */
export default function SpotifyCallbackScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ code?: string; state?: string; error?: string }>();
  const [message, setMessage] = useState("Connecting Spotify…");
  const [failed, setFailed] = useState(false);
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;
    const callback = params.error
      ? { error: params.error }
      : { code: params.code ?? "", state: params.state ?? "" };
    void completeSpotifyLogin(callback)
      .then(() => {
        router.replace({ pathname: "/import-playlist", params: { spotify: "connected" } });
      })
      .catch((error: unknown) => {
        setFailed(true);
        setMessage(error instanceof Error ? error.message : "Spotify login failed. Please try again.");
      });
  }, [params.code, params.error, params.state]);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.content}>
        {!failed ? <ActivityIndicator color={colors.accent} size="large" /> : null}
        <Text style={[styles.title, { color: colors.text }]}>{failed ? "Couldn't connect Spotify" : "Spotify"}</Text>
        <Text style={[styles.copy, { color: colors.muted }]}>{message}</Text>
        {failed ? (
          <Pressable
            style={[styles.button, { backgroundColor: colors.surface }]}
            onPress={() => router.replace("/import-playlist")}
          >
            <Text style={[styles.buttonText, { color: colors.accent }]}>Back to Import</Text>
          </Pressable>
        ) : null}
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
