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
import { getFeaturedPlaylists, getDiscoveryTracks, searchYouTubeMusicTracks } from "../../services/youtubeMusic";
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

  const playEditorial = async (query: string, title: string) => {
    try {
      const results = await searchYouTubeMusicTracks(query, 25);
      if (!results.length) { Alert.alert(title, "No tracks found right now. Pull down to try again."); return; }
      play(results[0], results);
    } catch {
      Alert.alert(title, "Could not load this playlist right now. Pull down to try again.");
    }
  };
  const topArtists = [...new Set(recentTracks.map((track) => track.artist).filter(Boolean))].slice(0, 4);
  type EditorialItem = { id: string; title: string; cover: string; query: string; palette: [string, string]; photo: boolean };
  const genreShelves: { title: string; items: EditorialItem[] }[] = [
    { title: "Desi Pop", items: [
      { id: "punjabi-essentials", title: "Punjabi Essentials", cover: "Punjabi", query: "Punjabi hits Cheema Y Gur Sidhu", palette: ["#6D28D9", "#4C1D95"], photo: false },
      { id: "punjabi-hits", title: "Punjabi Hits", cover: "Hits", query: "latest Punjabi songs", palette: ["#DB2777", "#831843"], photo: true },
      { id: "top-50-punjabi", title: "Top 50 Punjabi", cover: "Top 50", query: "top Punjabi songs chart", palette: ["#EA580C", "#7C2D12"], photo: false },
      { id: "hindi-hits", title: "Hindi Hits", cover: "Hindi", query: "latest Hindi Bollywood hits", palette: ["#B91C1C", "#450A0A"], photo: true }
    ] },
    { title: "Hip-Hop & Pop", items: [
      { id: "hiphop-essentials", title: "Hip-Hop Essentials", cover: "Hip-Hop", query: "hip hop hits", palette: ["#111827", "#374151"], photo: false },
      { id: "pop-hits", title: "Pop Hits", cover: "Pop", query: "pop hits 2026", palette: ["#2563EB", "#172554"], photo: true },
      { id: "top-50-global", title: "Top 50 Global", cover: "Top 50", query: "global top songs chart", palette: ["#0F766E", "#042F2E"], photo: false },
      { id: "new-releases", title: "New Releases", cover: "New", query: "new song release", palette: ["#7C2D12", "#431407"], photo: true }
    ] }
  ];
  if (topArtists.length) {
    genreShelves.push({ title: "Essentials", items: topArtists.map((artist, index) => ({
      id: `essentials-${artist}`, title: `${artist} Essentials`, cover: "Essentials",
      query: `${artist} best songs`, photo: index % 2 === 0,
      palette: [["#6D28D9", "#4C1D95"], ["#DB2777", "#831843"], ["#2563EB", "#172554"], ["#EA580C", "#7C2D12"]][index % 4] as [string, string]
    })) });
    genreShelves.push({ title: "Made for You", items: topArtists.map((artist, index) => ({
      id: `made-${artist}`, title: `More ${artist}`, cover: artist.split(" ")[0],
      query: `${artist} similar songs`, photo: index % 2 === 1,
      palette: [["#0F766E", "#042F2E"], ["#B91C1C", "#450A0A"], ["#111827", "#374151"], ["#7C2D12", "#431407"]][index % 4] as [string, string]
    })) });
  }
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

      {genreShelves.map((shelf) => (
        <View key={shelf.title} style={styles.section}>
          {shelfHeading(shelf.title)}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
            {shelf.items.map((item, index) => (
              <Pressable key={item.id} onPress={() => void playEditorial(item.query, item.title)} accessibilityRole="button" accessibilityLabel={`Play ${item.title}, LumaMusic`} style={({ pressed }) => [styles.editorialCard, { opacity: pressed ? 0.85 : 1 }]}>
                <View style={[styles.editorialCover, { backgroundColor: item.palette[0] }]}>
                  {item.photo && tracks[index]?.artwork ? <Image source={{ uri: tracks[index].artwork }} style={StyleSheet.absoluteFill} /> : null}
                  {item.photo && tracks[index]?.artwork ? <View style={styles.editorialScrim} /> : (
                    <View style={styles.editorialPattern}>
                      {[0, 1, 2, 3, 4, 5].map((n) => <View key={n} style={[styles.editorialDiamond, { backgroundColor: item.palette[1] }]} />)}
                    </View>
                  )}
                  <Image source={require("../../assets/lumamusic-icon.png")} style={styles.editorialLogo} accessibilityLabel="LumaMusic" />
                  <Text style={styles.editorialCoverTitle} numberOfLines={2}>{item.cover}</Text>
                </View>
                <Text numberOfLines={1} style={styles.cardTitle}>{item.title}</Text>
                <Text numberOfLines={1} style={styles.cardSubtitle}>LumaMusic</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ))}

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
  editorialCard: { width: 220 },
  editorialCover: { width: 220, height: 220, borderRadius: 12, overflow: "hidden", justifyContent: "flex-end", padding: 16 },
  editorialScrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.28)" },
  editorialPattern: { ...StyleSheet.absoluteFill, flexDirection: "row", flexWrap: "wrap", padding: 18, gap: 18, alignContent: "center", justifyContent: "center" },
  editorialDiamond: { width: 44, height: 44, transform: [{ rotate: "45deg" }], opacity: 0.55, borderRadius: 6 },
  editorialLogo: { position: "absolute", top: 12, right: 12, width: 30, height: 30, borderRadius: 8 },
  editorialCoverTitle: { color: "#FFFFFF", fontSize: 34, lineHeight: 38, fontWeight: "800", letterSpacing: -0.5, paddingRight: 6 },
  chartRow: { marginHorizontal: 20, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  chartRank: { color: colors.muted, fontSize: 17, fontWeight: "600", width: 24, textAlign: "center", fontVariant: ["tabular-nums"] },
  chartArt: { width: 48, height: 48, borderRadius: 6 },
  chartArtFallback: { width: 48, height: 48, borderRadius: 6, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  chartCopy: { flex: 1, minWidth: 0 },
  chartTitle: { color: colors.text, fontSize: 16, lineHeight: 21, paddingRight: 4 }
}); }
