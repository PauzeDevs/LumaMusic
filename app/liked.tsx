import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Alert, View, Text, Pressable, StyleSheet, FlatList } from "react-native";
import { useMemo } from "react";
import { BackButton } from "../components/BackButton";
import { usePlayerStore } from "../store/player";
import { TrackRow } from "../components/TrackRow";
import { useLibraryStore } from "../store/library";
import { useTheme } from "../theme/useTheme";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { isSurfaceVisibleTrack } from "../services/artistBackfill";
import { useBottomContentPadding } from "../components/bottomChrome";

export default function LikedSongsScreen() {
  const { colors } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // Quarantined placeholder-credit rows stay stored, hidden here.
  const likedTracks = useLibraryStore((s) => s.likedTracks).filter(isSurfaceVisibleTrack);
  const { playTrack, toggleShuffle } = useAudioEngine();
  const isShuffled = usePlayerStore((s) => s.isShuffled);
  const play = (shuffle = false) => {
    if (!likedTracks.length) return;
    if (shuffle && !isShuffled) toggleShuffle();
    const first = shuffle ? likedTracks[Math.floor(Math.random() * likedTracks.length)] : likedTracks[0];
    playTrack(first, likedTracks).catch((error: unknown) => Alert.alert("Couldn't start playback", error instanceof Error ? error.message : "Please try again."));
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <BackButton label="Back" fallback="/(tabs)/library" />
      <Text style={styles.title}>Liked Songs</Text>
      <Text style={styles.subtitle}>{likedTracks.length} {likedTracks.length === 1 ? "song" : "songs"}</Text>
      {likedTracks.length ? (
        <View style={styles.heroActions}>
          <Pressable onPress={() => play(false)} style={styles.playButton} accessibilityRole="button" accessibilityLabel="Play liked songs">
            <Ionicons name="play" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Play</Text>
          </Pressable>
          <Pressable onPress={() => play(true)} style={styles.playButton} accessibilityRole="button" accessibilityLabel="Shuffle liked songs">
            <Ionicons name="shuffle" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Shuffle</Text>
          </Pressable>
        </View>
      ) : null}
      {likedTracks.length ? (
        <FlatList
          data={likedTracks}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          updateCellsBatchingPeriod={50}
          windowSize={7}
          removeClippedSubviews
          showsVerticalScrollIndicator={false}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.list, { paddingBottom: bottomPadding }]}
          renderItem={({ item, index }) => (
            <TrackRow track={item} index={index} showIndex queue={likedTracks} />
          )}
        />
      ) : (
        <View style={styles.empty}>
          <View style={styles.heart}><Ionicons name="heart-outline" size={32} color={colors.accent} /></View>
          <Text style={styles.emptyTitle}>Nothing liked yet</Text>
          <Text style={styles.emptyText}>Tap the heart on any song and it’ll be waiting here.</Text>
          <Pressable onPress={() => router.navigate("/(tabs)/search")} style={styles.discover} accessibilityRole="button" accessibilityLabel="Discover music in Search">
            <Text style={styles.discoverText}>Discover music</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const makeStyles = (colors: ReturnType<typeof useTheme>["colors"]) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background, paddingHorizontal: 20 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, paddingTop: 8, paddingBottom: 6, alignSelf: "flex-start" },
  backText: { color: colors.accent, fontSize: 17 },
  title: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: colors.muted, fontSize: 15, marginTop: 2 },
  heroActions: { flexDirection: "row", gap: 12, marginTop: 16, marginBottom: 8 },
  playButton: { flex: 1, height: 46, borderRadius: 12, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  playButtonText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
  list: { paddingBottom: 110 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, paddingBottom: 70 },
  heart: { alignItems: "center", justifyContent: "center", marginBottom: 16 },
  emptyTitle: { color: colors.text, fontSize: 20, fontWeight: "600" },
  emptyText: { color: colors.muted, fontSize: 15, textAlign: "center", lineHeight: 20, marginTop: 6 },
  discover: { marginTop: 20, backgroundColor: colors.surface, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 12 },
  discoverText: { color: colors.accent, fontSize: 17, fontWeight: "600" }
});
