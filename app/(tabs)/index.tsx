import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useCallback, useMemo } from "react";
import { Alert, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../../theme/useTheme";
import { ScreenHeader } from "../../components/ScreenHeader";
import { useSiriRefresh, SiriRefreshOverlay } from "../../components/SiriRefresh";
import { pushOnce } from "../../components/navigation";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import { useLibraryStore } from "../../store/library";
import { getFeaturedPlaylists, getDiscoveryTracks } from "../../services/youtubeMusic";
import type { ThemePalette } from "../../theme/colors";
import type { MusicTrack } from "../../types/music";

/**
 * Apple Music "Listen Now" style Home: large title, then clean shelves —
 * Recently Played, Made for You, New Releases, Top Charts. Existing data
 * sources only; no decorative hero or quick-action clutter.
 */
export default function ListenScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { playTrack } = useAudioEngine();
  const recentTracks = useLibraryStore((state) => state.recentTracks);
  const { data: tracks = [], isLoading, error, refetch } = useQuery({ queryKey: ["youtubeMusic", "trending", 20], queryFn: () => getDiscoveryTracks(20) });
  const { data: playlists = [], isLoading: playlistsLoading, refetch: refetchPlaylists } = useQuery({ queryKey: ["youtubeMusic", "trending-playlists", 8], queryFn: () => getFeaturedPlaylists(8) });
  const refreshHome = useCallback(async () => { await Promise.allSettled([refetch(), refetchPlaylists()]); }, [refetch, refetchPlaylists]);
  const { refreshing, onRefresh, assistantVisible } = useSiriRefresh(refreshHome);

  const play = (track: MusicTrack, queue: MusicTrack[]) => {
    void playTrack(track, queue).catch((playError: unknown) => {
      Alert.alert("Couldn't start playback", playError instanceof Error ? playError.message : "Please try again.");
    });
  };

  const trackCard = (track: MusicTrack, queue: MusicTrack[]) => (
    <Pressable key={track.id} onPress={() => play(track, queue)} accessibilityRole="button" accessibilityLabel={`Play ${track.title} by ${track.artist}`} style={({ pressed }) => [styles.card, { opacity: pressed ? 0.82 : 1 }]}>
      {track.artwork ? <Image source={{ uri: track.artwork }} style={styles.cardArt} /> : <View style={styles.cardFallback}><Ionicons name="musical-notes" size={30} color={colors.accent} /></View>}
      <Text numberOfLines={1} style={styles.cardTitle}>{track.title}</Text>
      <Text numberOfLines={1} style={styles.cardSubtitle}>{track.artist}</Text>
    </Pressable>
  );

  const shelfHeading = (title: string, actionLabel?: string, onAction?: () => void) => (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle} accessibilityRole="header">{title}</Text>
      {actionLabel && onAction ? (
        <Pressable onPress={onAction} style={styles.seeAll} accessibilityRole="button" accessibilityLabel={actionLabel} hitSlop={8}>
          <Text style={styles.seeAllText}>See All</Text>
          <Ionicons name="chevron-forward" size={15} color={colors.accent} />
        </Pressable>
      ) : null}
    </View>
  );

  const recentShelf = recentTracks.length ? recentTracks.slice(0, 12) : tracks.slice(0, 10);
  const newReleases = tracks.slice(0, 12);
  const topCharts = tracks.slice(0, 10);

  return <SafeAreaView style={styles.safe} edges={["top"]}>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.surface} />}>
      <ScreenHeader title="Home" trailing={
        <Pressable onPress={() => router.navigate("/(tabs)/profile")} accessibilityRole="button" accessibilityLabel="Your profile" hitSlop={8}>
          <Ionicons name="person-circle-outline" size={34} color={colors.accent} />
        </Pressable>
      } />

      <View style={styles.section}>
        {shelfHeading(recentTracks.length ? "Recently Played" : "Trending Now", recentTracks.length ? "See all recently played in Library" : undefined, () => router.navigate("/(tabs)/library"))}
        {recentShelf.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
            {recentShelf.map((track) => trackCard(track, recentShelf))}
          </ScrollView>
        ) : <Text style={styles.emptyText}>{isLoading ? "Finding music for you…" : "Trending tracks are unavailable right now. Pull down to try again."}</Text>}
      </View>

      <View style={styles.section}>
        {shelfHeading("Made for You", "Explore playlists in Search", () => router.navigate("/(tabs)/search"))}
        {playlistsLoading ? <Text style={styles.emptyText}>Curating your mix…</Text> : playlists.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
            {playlists.slice(0, 10).map((playlist) => (
              <Pressable key={playlist.id} disabled={!playlist.sourcePlaylistId} accessibilityRole="button"
                accessibilityLabel={playlist.sourcePlaylistId ? `Open playlist ${playlist.title}` : `${playlist.title}, unavailable`}
                accessibilityState={{ disabled: !playlist.sourcePlaylistId }}
                onPress={() => { if (playlist.sourcePlaylistId) pushOnce({ pathname: "/playlist/[id]", params: { id: playlist.sourcePlaylistId, title: playlist.title, artwork: playlist.artwork } }); }}
                style={({ pressed }) => [styles.card, { opacity: !playlist.sourcePlaylistId ? 0.55 : pressed ? 0.82 : 1 }]}>
                {playlist.artwork ? <Image source={{ uri: playlist.artwork }} style={styles.cardArt} /> : <View style={styles.cardFallback}><Ionicons name="albums" size={30} color={colors.accent} /></View>}
                <Text numberOfLines={1} style={styles.cardTitle}>{playlist.title}</Text>
                <Text numberOfLines={1} style={styles.cardSubtitle}>{playlist.subtitle ?? "Playlist"}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : <Text style={styles.emptyText}>Playlists are unavailable right now. Pull down to try again.</Text>}
      </View>

      <View style={styles.section}>
        {shelfHeading("New Releases")}
        {error ? <Text style={styles.emptyText}>Could not load new releases. Pull down to try again.</Text>
          : newReleases.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
              {newReleases.map((track) => trackCard(track, tracks))}
            </ScrollView>
          ) : <Text style={styles.emptyText}>{isLoading ? "Loading new releases…" : "No new releases right now."}</Text>}
      </View>

      <View style={styles.section}>
        {shelfHeading("Top Charts")}
        {error ? <Text style={styles.emptyText}>Could not load charts. Pull down to try again.</Text>
          : topCharts.map((track, index) => (
            <Pressable key={track.id} onPress={() => play(track, tracks)} style={({ pressed }) => [styles.chartRow, { opacity: pressed ? 0.7 : 1 }]} accessibilityRole="button" accessibilityLabel={`Number ${index + 1}: play ${track.title} by ${track.artist}`}>
              <Text style={styles.chartRank}>{index + 1}</Text>
              {track.artwork ? <Image source={{ uri: track.artwork }} style={styles.chartArt} /> : <View style={styles.chartArtFallback}><Ionicons name="musical-notes" color={colors.accent} size={18} /></View>}
              <View style={styles.chartCopy}>
                <Text numberOfLines={1} style={styles.chartTitle}>{track.title}</Text>
                <Text numberOfLines={1} style={styles.cardSubtitle}>{track.artist}</Text>
              </View>
              <Ionicons name="ellipsis-horizontal" size={20} color={colors.muted} />
            </Pressable>
          ))}
      </View>
    </ScrollView>
    <SiriRefreshOverlay visible={assistantVisible} refreshing={refreshing} onPress={onRefresh} />
  </SafeAreaView>;
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 120 },
  section: { marginTop: 28 },
  sectionHeading: { paddingHorizontal: 20, flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 12 },
  sectionTitle: { color: colors.text, fontSize: 22, lineHeight: 28, fontWeight: "700", letterSpacing: -0.3, flexShrink: 1, paddingRight: 8 },
  seeAll: { flexDirection: "row", alignItems: "center", gap: 1, flexShrink: 0 },
  seeAllText: { color: colors.accent, fontSize: 15, paddingRight: 2 },
  horizontal: { paddingHorizontal: 20, gap: 14 },
  card: { width: 156 },
  cardArt: { width: 156, height: 156, borderRadius: 10, backgroundColor: colors.surfaceElevated },
  cardFallback: { width: 156, height: 156, borderRadius: 10, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  cardTitle: { color: colors.text, fontSize: 15, lineHeight: 20, marginTop: 8, paddingRight: 4 },
  cardSubtitle: { color: colors.muted, fontSize: 13, lineHeight: 18, paddingRight: 4 },
  emptyText: { color: colors.muted, fontSize: 15, lineHeight: 20, paddingHorizontal: 20, paddingVertical: 8 },
  chartRow: { marginHorizontal: 20, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  chartRank: { color: colors.muted, fontSize: 17, fontWeight: "600", width: 24, textAlign: "center", fontVariant: ["tabular-nums"] },
  chartArt: { width: 48, height: 48, borderRadius: 6 },
  chartArtFallback: { width: 48, height: 48, borderRadius: 6, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  chartCopy: { flex: 1, minWidth: 0 },
  chartTitle: { color: colors.text, fontSize: 16, lineHeight: 21, paddingRight: 4 }
}); }
