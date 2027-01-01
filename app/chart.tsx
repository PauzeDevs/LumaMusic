import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BackButton } from "../components/BackButton";
import { PageEntrance } from "../components/PageEntrance";
import { TrackRow } from "../components/TrackRow";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { dailySeededShuffle, editorialDayKey, editorialTracklist } from "../services/editorialTracks";
import { searchYouTubeMusicTracks } from "../services/youtubeMusic";
import { usePlayerStore } from "../store/player";
import { useTheme } from "../theme/useTheme";
import { useBottomContentPadding } from "../components/bottomChrome";

/**
 * Editorial/chart playlist (Top 50 Global, Punjabi Hits, Essentials...).
 * Opens as a tracklist of individual songs — compilations and long mixes
 * are filtered out — and refreshes daily: the query key is date-seeded
 * and cached for 24h, so it updates once a day instead of every open.
 */
export default function ChartScreen() {
  const { colors } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { playTrack, toggleShuffle } = useAudioEngine();
  const isShuffled = usePlayerStore((state) => state.isShuffled);
  const params = useLocalSearchParams<{ title?: string; query?: string }>();
  const title = (Array.isArray(params.title) ? params.title[0] : params.title) || "Playlist";
  const queryText = (Array.isArray(params.query) ? params.query[0] : params.query) || title;

  const query = useQuery({
    queryKey: ["youtubeMusic", "editorial", queryText, editorialDayKey()],
    // Over-fetch: editorialTracklist drops compilations/long mixes, so
    // searching for exactly 50 left Top 50 short. Fill to 50 post-filter.
    queryFn: async () => dailySeededShuffle(editorialTracklist(await searchYouTubeMusicTracks(queryText, 100), 50), `${editorialDayKey()}:${queryText}`),
    staleTime: 24 * 60 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000
  });
  const tracks = query.data ?? [];

  const playAll = (shuffle = false) => {
    if (!tracks.length) return;
    if (shuffle && !isShuffled) toggleShuffle();
    const first = shuffle ? tracks[Math.floor(Math.random() * tracks.length)] : tracks[0];
    playTrack(first, tracks).catch((error: unknown) =>
      Alert.alert("Couldn't start playlist", error instanceof Error ? error.message : "Please try again."));
  };

  return (
    <PageEntrance>
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <FlatList
          data={tracks}
          keyExtractor={(track) => track.id}
          contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]}
          showsVerticalScrollIndicator={false}
          initialNumToRender={12}
          renderItem={({ item, index }) => <TrackRow track={item} index={index} showIndex queue={tracks} />}
          ListHeaderComponent={
            <>
              <BackButton label="Back" fallback="/(tabs)" />
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.copy}>
                {query.isLoading
                  ? "Loading today's songs…"
                  : `LumaMusic · ${tracks.length} ${tracks.length === 1 ? "song" : "songs"} · Updated daily`}
              </Text>
              <View style={styles.actions}>
                <Pressable onPress={() => playAll(false)} disabled={!tracks.length} style={[styles.actionButton, !tracks.length && styles.disabled]} accessibilityRole="button" accessibilityLabel={`Play ${title}`}>
                  <Ionicons name="play" size={20} color={colors.accent} />
                  <Text style={styles.actionText}>Play</Text>
                </Pressable>
                <Pressable onPress={() => playAll(true)} disabled={!tracks.length} style={[styles.actionButton, !tracks.length && styles.disabled]} accessibilityRole="button" accessibilityLabel={`Shuffle ${title}`}>
                  <Ionicons name="shuffle" size={20} color={colors.accent} />
                  <Text style={styles.actionText}>Shuffle</Text>
                </Pressable>
              </View>
              {query.isError ? (
                <Pressable onPress={() => query.refetch()} style={styles.state} accessibilityRole="button" accessibilityLabel="Retry loading playlist">
                  <Text style={styles.stateTitle}>Couldn't load this playlist</Text>
                  <Text style={styles.copy}>Tap to try again</Text>
                </Pressable>
              ) : null}
              {!query.isLoading && !query.isError && tracks.length === 0 ? (
                <View style={styles.state}><Text style={styles.copy}>No songs found right now.</Text></View>
              ) : null}
            </>
          }
        />
      </SafeAreaView>
    </PageEntrance>
  );
}

function createStyles(c: ReturnType<typeof useTheme>["colors"]) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.background },
    content: { paddingHorizontal: 20, paddingBottom: 110 },
    title: { color: c.text, fontSize: 32, fontWeight: "800", letterSpacing: -0.6, marginTop: 8, alignSelf: "stretch" },
    copy: { color: c.muted, fontSize: 15, marginTop: 4, alignSelf: "stretch" },
    actions: { flexDirection: "row", gap: 12, marginTop: 18, marginBottom: 14 },
    actionButton: { flex: 1, height: 46, borderRadius: 12, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
    actionText: { color: c.accent, fontSize: 17, fontWeight: "600" },
    disabled: { opacity: 0.4 },
    state: { minHeight: 140, alignItems: "center", justifyContent: "center", gap: 9 },
    stateTitle: { color: c.text, fontSize: 20, fontWeight: "600" }
  });
}
