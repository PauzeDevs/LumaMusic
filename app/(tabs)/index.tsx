import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useCallback, useMemo } from "react";
import { Alert, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../../theme/useTheme";
import { ScreenHeader } from "../../components/ScreenHeader";
import { LumaWordmark } from "../../components/LumaWordmark";
import { useSiriRefresh, SiriRefreshOverlay } from "../../components/SiriRefresh";
import { pushOnce } from "../../components/navigation";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import { useLibraryStore } from "../../store/library";
import { useListeningStatsStore } from "../../store/listeningStats";
import { pickBecauseYouListenArtist } from "../../services/homeHero";
import { HOME_EDITORIAL_SHELVES, artistEditorialShelves, dailySeededShuffle, editorialDayKey, editorialTopArtists } from "../../services/editorialTracks";
import { LinearGradient } from "expo-linear-gradient";
import { getFeaturedPlaylists, getDiscoveryTracks, searchYouTubeMusicTracks } from "../../services/youtubeMusic";
import type { ThemePalette } from "../../theme/colors";
import type { ThemeRadius } from "../../theme/themeModules";
import type { MusicTrack } from "../../types/music";

/** "#RGB" / "#RRGGBB" -> "rgba(r,g,b,alpha)"; anything else passes through. */
function hexToRgba(hex: string, alpha: number): string {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return hex;
  const digits = match[1].length === 3 ? match[1].split("").map((digit) => digit + digit).join("") : match[1];
  const value = parseInt(digits, 16);
  return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
}

/**
 * Apple Music "Listen Now" style Home: large title, then clean shelves —
 * Recently Played, Made for You, New Releases, Top Charts. Existing data
 * sources only; no decorative hero or quick-action clutter.
 */
export default function ListenScreen() {
  const { colors, radius, themeModule, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, radius, isDark), [colors, radius, isDark]);
  const { playTrack } = useAudioEngine();
  const recentTracks = useLibraryStore((state) => state.recentTracks);
  const statsDays = useListeningStatsStore((state) => state.days);
  // Hero artist comes from real listening time, not shelf order.
  const heroArtist = useMemo(() => pickBecauseYouListenArtist(statsDays, recentTracks), [statsDays, recentTracks]);
  const { data: tracks = [], isLoading, error, refetch } = useQuery({ queryKey: ["youtubeMusic", "trending", 20], queryFn: () => getDiscoveryTracks(20) });
  const { data: playlists = [], isLoading: playlistsLoading, refetch: refetchPlaylists } = useQuery({ queryKey: ["youtubeMusic", "trending-playlists", 8], queryFn: () => getFeaturedPlaylists(8) });
  const refreshHome = useCallback(async () => { await Promise.allSettled([refetch(), refetchPlaylists()]); }, [refetch, refetchPlaylists]);
  const { refreshing, onRefresh, assistantVisible } = useSiriRefresh(refreshHome);

  const play = (track: MusicTrack, queue: MusicTrack[]) => {
    void playTrack(track, queue).catch((playError: unknown) => {
      Alert.alert("Couldn't start playback", playError instanceof Error ? playError.message : "Please try again.");
    });
  };

  const trackCard = (track: MusicTrack, queue: MusicTrack[], size = 156) => (
    <Pressable key={track.id} onPress={() => play(track, queue)} accessibilityRole="button" accessibilityLabel={`Play ${track.title} by ${track.artist}`} style={({ pressed }) => [styles.card, { width: size, opacity: pressed ? 0.82 : 1 }]}>
      {track.artwork ? <Image source={{ uri: track.artwork }} style={[styles.cardArt, { width: size, height: size }]} /> : <View style={[styles.cardFallback, { width: size, height: size }]}><Ionicons name="musical-notes" size={30} color={colors.accent} /></View>}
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

  // Editorial/chart cards open a tracklist of individual songs (daily
  // refreshed, compilations filtered) instead of auto-playing the first
  // search result, which for chart queries was an hour-long compilation.
  const playEditorial = (query: string, title: string) => {
    pushOnce({ pathname: "/chart", params: { title, query } });
  };
  // Editorial covers are generated genre art (palette + pattern + logo)
  // only — never a song's artwork. Dressing cards in tracks[index].artwork
  // put a random lingerie cover on Hindi/Pop/Essentials. Placeholder
  // credits ("Unknown Artist") are filtered out of the artist shelves.
  const topArtists = editorialTopArtists(recentTracks.map((track) => track.artist));
  const genreShelves = [
    ...HOME_EDITORIAL_SHELVES.map((shelf) => ({ title: shelf.title, items: [...shelf.items] })),
    ...artistEditorialShelves(topArtists)
  ];
  // Editorial shelves reshuffle daily (stable within the day).
  genreShelves.forEach((shelf) => { shelf.items = dailySeededShuffle(shelf.items, `${editorialDayKey()}:${shelf.title}`); });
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

      {heroArtist ? (
        <View style={styles.heroWrap}>
        {/* Blurred artwork wash spilling past the hero and melting into
            the page background below (PR #176), under the full-bleed
            hero so the artwork colour bleeds out with no hard cut. */}
        {heroArtist.artwork ? <Image source={{ uri: heroArtist.artwork }} resizeMode="cover" blurRadius={24} style={styles.heroBleed} /> : null}
        <LinearGradient pointerEvents="none" colors={[hexToRgba(colors.background, 0), hexToRgba(colors.background, 0), colors.background]} locations={[0, 0.52, 1]} style={styles.heroBleedFade} />
        <View style={styles.hero}>
          {heroArtist.artwork ? <Image source={{ uri: heroArtist.artwork }} resizeMode="cover" style={StyleSheet.absoluteFill} /> : <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.surfaceElevated }]} />}
          {/* Bleed like Now Playing: artwork runs edge to edge and melts
              continuously into the page background — a dark scrim for the
              copy, then a multi-stop fade to the exact background colour
              at the hero's bottom edge, so there is no hard cut. */}
          <LinearGradient pointerEvents="none" colors={["rgba(0,0,0,0.10)", "rgba(0,0,0,0)", "rgba(0,0,0,0.38)", "rgba(0,0,0,0.68)"]} locations={[0, 0.30, 0.68, 1]} style={StyleSheet.absoluteFill} />
          <LinearGradient pointerEvents="none" colors={[hexToRgba(colors.background, 0), hexToRgba(colors.background, 0.45), hexToRgba(colors.background, 0.85), colors.background]} locations={[0.78, 0.90, 0.97, 1]} style={StyleSheet.absoluteFill} />
          <View style={styles.heroCopy}>
            <Text numberOfLines={1} style={styles.heroEyebrow}>Because you listen to <Text style={styles.heroEyebrowArtist}>{heroArtist.artist}</Text></Text>
            <Text numberOfLines={2} style={styles.heroTitle}>{heroArtist.topTrackTitle ? `${heroArtist.artist} — ${heroArtist.topTrackTitle}` : `${heroArtist.artist} Essentials`}</Text>
            <Pressable onPress={() => void playEditorial(`${heroArtist.artist} best songs`, `${heroArtist.artist} Essentials`)} accessibilityRole="button" accessibilityLabel={`View ${heroArtist.artist} essentials`} style={({ pressed }) => [styles.heroView, { opacity: pressed ? 0.82 : 1 }]}>
              <Text style={styles.heroViewText}>View</Text>
              <Ionicons name="arrow-forward" size={16} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>
        {/* Glass shadow: one continuous gradient starting inside the hero
            and extending below it (net layout height zero, like Now
            Playing's bleed shadow), so the artwork's glow/shadow spills
            onto the page instead of ending at a hard edge. */}
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(0,0,0,0)", isDark ? "rgba(0,0,0,0.42)" : "rgba(0,0,0,0.20)", isDark ? "rgba(0,0,0,0.30)" : "rgba(0,0,0,0.12)", "rgba(0,0,0,0)"]}
          locations={[0, 0.42, 0.62, 1]}
          style={styles.heroBleedShadow}
        />
        </View>
      ) : null}

      {themeModule.homeLayout === "hopIn" && recentShelf.length ? (
        <View style={styles.section}>
          {shelfHeading("Hop in")}
          <View style={styles.hopGrid}>
            {recentShelf.slice(0, 4).map((track) => (
              <Pressable key={track.id} onPress={() => play(track, recentShelf)} accessibilityRole="button" accessibilityLabel={`Play ${track.title} by ${track.artist}`} style={({ pressed }) => [styles.hopCard, { opacity: pressed ? 0.82 : 1 }]}>
                {track.artwork ? <Image source={{ uri: track.artwork }} style={styles.hopArt} /> : <View style={[styles.hopArt, styles.hopArtFallback]}><Ionicons name="musical-notes" size={20} color={colors.accent} /></View>}
                <View style={styles.hopCopy}>
                  <Text numberOfLines={1} style={styles.hopTitle}>{track.title}</Text>
                  <Text numberOfLines={1} style={styles.cardSubtitle}>{track.artist}</Text>
                </View>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      <View style={styles.section}>
        {shelfHeading(recentTracks.length ? "Recently Played" : "Trending Now", recentTracks.length ? "See all recently played in Library" : undefined, () => router.navigate("/(tabs)/library"))}
        {recentShelf.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
            {recentShelf.map((track) => trackCard(track, recentShelf, 140))}
          </ScrollView>
        ) : <Text style={styles.emptyText}>{isLoading ? "Finding music for you…" : "Trending tracks are unavailable right now. Pull down to try again."}</Text>}
      </View>

      {genreShelves.map((shelf) => (
        <View key={shelf.title} style={styles.section}>
          {shelfHeading(shelf.title)}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
            {shelf.items.map((item) => (
              <Pressable key={item.id} onPress={() => void playEditorial(item.query, item.title)} accessibilityRole="button" accessibilityLabel={`Play ${item.title}, LumaMusic`} style={({ pressed }) => [styles.editorialCard, { opacity: pressed ? 0.85 : 1 }]}>
                <View style={[styles.editorialCover, { backgroundColor: item.palette[0] }]}>
                  <View style={styles.editorialPattern}>
                    {[0, 1, 2, 3, 4, 5].map((n) => <View key={n} style={[styles.editorialDiamond, { backgroundColor: item.palette[1] }]} />)}
                  </View>
                  <View style={styles.editorialLogoPill}><LumaWordmark height={30} /></View>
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

function createStyles(colors: ThemePalette, radius: ThemeRadius, isDark: boolean) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 120 },
  heroWrap: { marginTop: 12, position: "relative" },
  heroBleed: { pointerEvents: "none", position: "absolute", left: 0, right: 0, top: 0, bottom: -120, opacity: 0.62 },
  heroBleedFade: { position: "absolute", left: 0, right: 0, top: 0, bottom: -120 },
  // Full-bleed: no side margins, no corner radius, no card edge — the
  // artwork itself is the surface and the gradients melt it out.
  hero: { height: 340, overflow: "hidden", justifyContent: "flex-end", backgroundColor: colors.background },
  heroBleedShadow: { height: 240, marginTop: -120, marginBottom: -120, zIndex: 1 },
  heroCopy: { paddingHorizontal: 20, paddingBottom: 34, gap: 6, zIndex: 2 },
  heroEyebrow: { color: "rgba(255,255,255,0.82)", fontSize: 15, lineHeight: 20 },
  heroEyebrowArtist: { color: "#FFFFFF", fontWeight: "700" },
  heroTitle: { color: "#FFFFFF", fontSize: 26, lineHeight: 31, fontWeight: "800", letterSpacing: -0.4 },
  heroView: { marginTop: 8, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(28,28,30,0.42)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.32)", borderRadius: 999, paddingHorizontal: 18, minHeight: 38, shadowColor: "#000000", shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.35, shadowRadius: 14, elevation: 6 },
  heroViewText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700" },
  section: { marginTop: 28, position: "relative", zIndex: 2 },
  sectionHeading: { paddingHorizontal: 20, flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 12 },
  sectionTitle: { color: colors.text, fontSize: 22, lineHeight: 28, fontWeight: "700", letterSpacing: -0.3, flex: 1, minWidth: 0 },
  seeAll: { flexDirection: "row", alignItems: "center", gap: 1, flexShrink: 0 },
  seeAllText: { color: colors.accent, fontSize: 15, flexShrink: 0, marginLeft: 12 },
  horizontal: { paddingHorizontal: 20, gap: 14 },
  card: { width: 156 },
  cardArt: { width: 156, height: 156, borderRadius: Math.max(8, radius.artwork - 2), backgroundColor: colors.surfaceElevated },
  cardFallback: { width: 156, height: 156, borderRadius: Math.max(8, radius.artwork - 2), backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  cardTitle: { color: colors.text, fontSize: 15, lineHeight: 20, marginTop: 8 },
  cardSubtitle: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  emptyText: { color: colors.muted, fontSize: 15, lineHeight: 20, paddingHorizontal: 20, paddingVertical: 8 },
  editorialCard: { width: 168 },
  editorialCover: { width: 168, height: 168, borderRadius: radius.artwork, overflow: "hidden", justifyContent: "flex-end", padding: 13 },
  editorialPattern: { ...StyleSheet.absoluteFill, flexDirection: "row", flexWrap: "wrap", padding: 14, gap: 13, alignContent: "center", justifyContent: "center" },
  editorialDiamond: { width: 34, height: 34, transform: [{ rotate: "45deg" }], opacity: 0.55, borderRadius: 6 },
  editorialLogoPill: { position: "absolute", top: 10, left: 10 },
  editorialLogo: { width: 74, height: 15 },
  editorialCoverTitle: { color: "#FFFFFF", fontSize: 27, lineHeight: 31, fontWeight: "800", letterSpacing: -0.5 },
  hopGrid: { paddingHorizontal: 20, flexDirection: "row", flexWrap: "wrap", gap: 12 },
  hopCard: { flexBasis: "47%", flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 10, padding: 8, borderRadius: radius.card, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  hopArt: { width: 52, height: 52, borderRadius: Math.max(8, radius.artwork - 4), backgroundColor: colors.surfaceElevated },
  hopArtFallback: { alignItems: "center", justifyContent: "center" },
  hopCopy: { flex: 1, minWidth: 0 },
  hopTitle: { color: colors.text, fontSize: 15, fontWeight: "600" },
  chartRow: { marginHorizontal: 20, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  chartRank: { color: colors.muted, fontSize: 17, fontWeight: "600", width: 24, textAlign: "center", fontVariant: ["tabular-nums"] },
  chartArt: { width: 48, height: 48, borderRadius: Math.max(6, radius.artwork - 6) },
  chartArtFallback: { width: 48, height: 48, borderRadius: Math.max(6, radius.artwork - 6), backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  chartCopy: { flex: 1, minWidth: 0 },
  chartTitle: { color: colors.text, fontSize: 16, lineHeight: 21 }
}); }
