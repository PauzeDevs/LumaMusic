import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { View, Text, Pressable, StyleSheet, FlatList } from "react-native";
import { TrackRow } from "../components/TrackRow";
import { useLibraryStore } from "../store/library";
import { useTheme } from "../theme/useTheme";
import { useAudioEngine } from "../providers/AudioPlayerProvider";

export default function LikedSongsScreen() {
  const { colors } = useTheme();
  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const { playTrack } = useAudioEngine();

  return (
    <SafeAreaView style={makeStyles(colors).safe} edges={["top"]}>
      <Pressable onPress={() => router.back()} style={makeStyles(colors).back} accessibilityRole="button" accessibilityLabel="Go back">
        <Ionicons name="chevron-back" size={24} color={colors.accent} />
        <Text style={makeStyles(colors).backText}>Library</Text>
      </Pressable>
      <Text style={makeStyles(colors).title}>Liked Songs</Text>
      <Text style={makeStyles(colors).subtitle}>{likedTracks.length} {likedTracks.length === 1 ? "song" : "songs"}</Text>
      {likedTracks.length ? (
        <View style={makeStyles(colors).heroActions}>
          <Pressable onPress={() => { void playTrack(likedTracks[0], likedTracks); }} style={makeStyles(colors).playButton} accessibilityRole="button" accessibilityLabel="Play liked songs">
            <Ionicons name="play" size={20} color={colors.accent} /><Text style={makeStyles(colors).playButtonText}>Play</Text>
          </Pressable>
          <Pressable onPress={() => { void playTrack(likedTracks[Math.floor(Math.random() * likedTracks.length)], likedTracks); }} style={makeStyles(colors).playButton} accessibilityRole="button" accessibilityLabel="Shuffle liked songs">
            <Ionicons name="shuffle" size={20} color={colors.accent} /><Text style={makeStyles(colors).playButtonText}>Shuffle</Text>
          </Pressable>
        </View>
      ) : null}
      {likedTracks.length ? (
        <FlatList
          data={likedTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={makeStyles(colors).list}
          renderItem={({ item, index }) => (
            <TrackRow track={item} index={index} showIndex queue={likedTracks} />
          )}
        />
      ) : (
        <View style={makeStyles(colors).empty}>
          <View style={makeStyles(colors).heart}><Ionicons name="heart-outline" size={32} color={colors.accent} /></View>
          <Text style={makeStyles(colors).emptyTitle}>Nothing liked yet</Text>
          <Text style={makeStyles(colors).emptyText}>Tap the heart on any song and it’ll be waiting here.</Text>
          <Pressable onPress={() => router.push("/(tabs)/search")} style={makeStyles(colors).discover}>
            <Text style={makeStyles(colors).discoverText}>Discover music</Text>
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
  list: { paddingBottom: 32 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, paddingBottom: 70 },
  heart: { alignItems: "center", justifyContent: "center", marginBottom: 16 },
  emptyTitle: { color: colors.text, fontSize: 20, fontWeight: "600" },
  emptyText: { color: colors.muted, fontSize: 15, textAlign: "center", lineHeight: 20, marginTop: 6 },
  discover: { marginTop: 20, backgroundColor: colors.surface, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 12 },
  discoverText: { color: colors.accent, fontSize: 17, fontWeight: "600" }
});
