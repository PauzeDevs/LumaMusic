import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { router } from "expo-router";
import { Animated, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { pushOnce } from "../../components/navigation";
import { SafeAreaView } from "react-native-safe-area-context";
import { ArtistRow } from "../../components/ArtistRow";
import { PlaylistRow } from "../../components/PlaylistRow";
import { ScrollReveal } from "../../components/ScrollReveal";
import { SiriRefreshOverlay, useSiriRefresh } from "../../components/SiriRefresh";
import { TrackRow } from "../../components/TrackRow";
import { Artwork } from "../../components/Artwork";
import { useBottomContentPadding } from "../../components/bottomChrome";
import { artworkUrlForSize } from "../../services/artworkUrl";
import { GlassSegmentedPill } from "../../components/GlassPills";
import { ScreenHeader } from "../../components/ScreenHeader";
import type { ThemePalette } from "../../theme/colors";
import { useTheme } from "../../theme/useTheme";
import {
  searchYouTubeMusicAlbums,
  searchYouTubeMusicArtists,
  searchYouTubeMusicAll,
  searchYouTubeMusicPlaylists,
  searchYouTubeMusicTracks
} from "../../services/youtubeMusic";
import { EDITORIAL_PLAYLISTS, dailySeededShuffle, editorialDayKey } from "../../services/editorialTracks";

const filters = ["All", "Songs", "Artists", "Albums", "Playlists"] as const;
type SearchFilter = typeof filters[number];

const moods = [
  { label: "Chill", query: "chill music", tint: "#536779", icon: "moon-outline" },
  { label: "Commute", query: "commute music", tint: "#75652F", icon: "car-outline" },
  { label: "Energize", query: "high energy hits", tint: "#687044", icon: "flash-outline" },
  { label: "Feel good", query: "feel good pop", tint: "#3F6958", icon: "sunny-outline" },
  { label: "Focus", query: "focus music", tint: "#4D5D70", icon: "book-outline" },
  { label: "Gaming", query: "gaming music", tint: "#594B79", icon: "game-controller-outline" },
  { label: "Late night", query: "late night music", tint: "#51436C", icon: "moon" },
  { label: "Punjabi", query: "Punjabi hits", tint: "#765044", icon: "musical-notes-outline" }
] as const;

export default function SearchScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const scrollY = useRef(new Animated.Value(0)).current;
  const inputRef = useRef<TextInput>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<SearchFilter>("All");
  const bottomPadding = useBottomContentPadding(true);
  const debouncedRef = useRef("");
  debouncedRef.current = debouncedQuery;

  useEffect(() => {
    const trimmed = query.trim();
    // Clearing is instant (browse comes straight back) and the first
    // search of a session fires fast; refining an existing query waits
    // ~300ms so half-typed terms don't burn requests or flash stale
    // results. Submitting the keyboard search also fires immediately.
    if (!trimmed) { setDebouncedQuery(""); return; }
    const delay = debouncedRef.current ? 300 : 120;
    const timer = setTimeout(() => setDebouncedQuery(trimmed), delay);
    return () => clearTimeout(timer);
  }, [query]);

  const moodQueries = useQueries({
    queries: moods.map((mood) => ({
      queryKey: ["youtubeMusic", "mood-art", mood.query],
      queryFn: ({ signal }) => searchYouTubeMusicTracks(mood.query, 3, signal),
      enabled: !query.trim(),
      staleTime: 1000 * 60 * 30,
      retry: false
    }))
  });

  // "All" = ONE unfiltered request parsed into every category, instead of
  // four filtered searches competing (the main search-latency cost).
  const allQuery = useQuery({
    queryKey: ["youtubeMusic", "search", "all", debouncedQuery],
    queryFn: ({ signal }) => searchYouTubeMusicAll(debouncedQuery, signal),
    enabled: Boolean(debouncedQuery) && activeFilter === "All",
    staleTime: 15 * 60_000,
    gcTime: 15 * 60_000,
    placeholderData: (previous) => previous,
    retry: false
  });
  const songsQuery = useQuery({
    queryKey: ["youtubeMusic", "search", "songs", debouncedQuery],
    queryFn: ({ signal }) => searchYouTubeMusicTracks(debouncedQuery, 20, signal),
    enabled: Boolean(debouncedQuery) && activeFilter === "Songs",
    staleTime: 15 * 60_000,
    gcTime: 15 * 60_000,
    placeholderData: (previous) => previous,
    retry: false
  });
  const artistsQuery = useQuery({
    queryKey: ["youtubeMusic", "search", "artists", debouncedQuery],
    queryFn: ({ signal }) => searchYouTubeMusicArtists(debouncedQuery, 20, signal),
    enabled: Boolean(debouncedQuery) && activeFilter === "Artists",
    staleTime: 15 * 60_000,
    gcTime: 15 * 60_000,
    placeholderData: (previous) => previous,
    retry: false
  });
  const albumsQuery = useQuery({
    queryKey: ["youtubeMusic", "search", "albums", debouncedQuery],
    queryFn: ({ signal }) => searchYouTubeMusicAlbums(debouncedQuery, 20, signal),
    enabled: Boolean(debouncedQuery) && activeFilter === "Albums",
    staleTime: 15 * 60_000,
    gcTime: 15 * 60_000,
    placeholderData: (previous) => previous,
    retry: false
  });
  const playlistsQuery = useQuery({
    queryKey: ["youtubeMusic", "search", "playlists", debouncedQuery],
    queryFn: ({ signal }) => searchYouTubeMusicPlaylists(debouncedQuery, 20, signal),
    enabled: Boolean(debouncedQuery) && activeFilter === "Playlists",
    staleTime: 15 * 60_000,
    gcTime: 15 * 60_000,
    placeholderData: (previous) => previous,
    retry: false
  });

  const songs = activeFilter === "All" ? allQuery.data?.songs ?? [] : songsQuery.data ?? [];
  const artists = activeFilter === "All" ? allQuery.data?.artists ?? [] : artistsQuery.data ?? [];
  const albums = activeFilter === "All" ? allQuery.data?.albums ?? [] : albumsQuery.data ?? [];
  const playlists = activeFilter === "All" ? allQuery.data?.playlists ?? [] : playlistsQuery.data ?? [];
  const visibleQueries = activeFilter === "All"
    ? [allQuery]
    : activeFilter === "Songs" ? [songsQuery]
    : activeFilter === "Artists" ? [artistsQuery]
    : activeFilter === "Albums" ? [albumsQuery] : [playlistsQuery];
  const loading = visibleQueries.some((item) => item.isLoading);
  const error = activeFilter === "All" ? undefined : visibleQueries.find((item) => item.error)?.error;
  const categoryErrors = activeFilter === "All" && allQuery.isError
    ? [{ label: "Search", query: allQuery }]
    : [];
  const count = activeFilter === "All" ? songs.length + artists.length + albums.length + playlists.length
    : activeFilter === "Songs" ? songs.length
    : activeFilter === "Artists" ? artists.length
    : activeFilter === "Albums" ? albums.length : playlists.length;

  // Placeholder data keeps the previous query's results on screen while
  // the next loads; they must never pose as results for the new query.
  const stale = Boolean(debouncedQuery) && count > 0 &&
    (visibleQueries.some((item) => item.isPlaceholderData) || query.trim() !== debouncedQuery);

  // Pull-to-refresh only refetches this screen's visible search queries.
  // Mood artwork is decorative and cached for 30 minutes; refetching its
  // eight searches on every pull (or on pulls from other tabs) was wasteful.
  const refreshSearch = useCallback(async () => {
    if (!debouncedQuery) return;
    await Promise.allSettled(visibleQueries.map((item) => item.refetch()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery, activeFilter]);
  const { refreshing, onRefresh, assistantVisible } = useSiriRefresh(refreshSearch);

  type ResultItem =
    | { kind: "heading"; id: string; title: string }
    | { kind: "song"; id: string; index: number }
    | { kind: "artist"; id: string; index: number }
    | { kind: "albums"; id: string }
    | { kind: "playlist"; id: string; index: number };
  const resultItems = useMemo<ResultItem[]>(() => {
    if (!debouncedQuery || error) return [];
    const items: ResultItem[] = [];
    if ((activeFilter === "All" || activeFilter === "Songs") && songs.length) {
      items.push({ kind: "heading", id: "h-songs", title: "Songs" });
      songs.forEach((track, index) => items.push({ kind: "song", id: "song:" + track.id, index }));
    }
    if ((activeFilter === "All" || activeFilter === "Artists") && artists.length) {
      items.push({ kind: "heading", id: "h-artists", title: "Artists" });
      artists.forEach((artist, index) => items.push({ kind: "artist", id: "artist:" + artist.id, index }));
    }
    if ((activeFilter === "All" || activeFilter === "Albums") && albums.length) {
      items.push({ kind: "heading", id: "h-albums", title: "Albums & EPs" });
      items.push({ kind: "albums", id: "albums-rail" });
    }
    if ((activeFilter === "All" || activeFilter === "Playlists") && playlists.length) {
      items.push({ kind: "heading", id: "h-playlists", title: "Playlists" });
      playlists.forEach((playlist, index) => items.push({ kind: "playlist", id: "playlist:" + playlist.id, index }));
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery, error, activeFilter, songs, artists, albums, playlists]);

  const chooseMood = (moodQuery: string) => {
    setQuery(moodQuery);
    setActiveFilter("All");
    inputRef.current?.blur();
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <Animated.FlatList
        data={resultItems}
        keyExtractor={(item) => item.id}
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        updateCellsBatchingPeriod={50}
        windowSize={7}
        removeClippedSubviews
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })}
        scrollEventThrottle={8}
        contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} colors={[colors.accent]} progressBackgroundColor={colors.surface} />}
        ListHeaderComponent={<>
        <ScrollReveal scrollY={scrollY}>
          <ScreenHeader title="Search" horizontalPadding={0} trailing={
            <Pressable onPress={() => router.navigate("/(tabs)/profile")} accessibilityRole="button" accessibilityLabel="Your profile" hitSlop={10}>
              <Ionicons name="person-circle-outline" size={34} color={colors.accent} />
            </Pressable>
          } />

          <View style={styles.searchBar}>
            <Ionicons name="search" size={19} color={colors.muted} />
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={setQuery}
              placeholder="Songs, artists, albums and playlists"
              placeholderTextColor={colors.subtle}
              style={styles.input}
              returnKeyType="search"
              onSubmitEditing={() => setDebouncedQuery(query.trim())}
              autoCorrect={false}
              autoCapitalize="none"
              accessibilityLabel="Search songs, artists, albums and playlists"
            />
            {query.length > 0 ? (
              <Pressable onPress={() => { setQuery(""); setDebouncedQuery(""); setActiveFilter("All"); inputRef.current?.focus(); }} hitSlop={14} style={styles.clearButton} accessibilityRole="button" accessibilityLabel="Clear search">
                <Ionicons name="close-circle" size={19} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>

          {debouncedQuery ? (
            <View style={{ marginTop: 14 }}>
              <GlassSegmentedPill values={filters} selected={activeFilter} onSelect={setActiveFilter} />
            </View>
          ) : null}
        </ScrollReveal>

        {!debouncedQuery ? (
          <ScrollReveal scrollY={scrollY}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Editorial Playlists</Text>
              <Text style={styles.sectionHint}>Updated daily by LumaMusic</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.albumRail}>
              {dailySeededShuffle(EDITORIAL_PLAYLISTS, editorialDayKey()).map((item) => (
                <Pressable key={item.id} onPress={() => pushOnce({ pathname: "/chart", params: { title: item.title, query: item.query } })} style={styles.albumCard} accessibilityRole="button" accessibilityLabel={`Open ${item.title}, LumaMusic`}>
                  <View style={[styles.editorialCover, { backgroundColor: item.palette[0] }]}>
                    <Text style={styles.editorialCoverTitle}>{item.cover}</Text>
                  </View>
                  <Text numberOfLines={1} style={styles.albumTitle}>{item.title}</Text>
                  <Text numberOfLines={1} style={styles.albumSubtitle}>LumaMusic</Text>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Browse Categories</Text>
              <Text style={styles.sectionHint}>Moods, moments and genres</Text>
            </View>
            <View style={styles.moodGrid}>
              {moods.map((mood, index) => {
                const art = moodQueries[index]?.data ?? [];
                return (
                  <Pressable key={mood.label} onPress={() => chooseMood(mood.query)} style={[styles.moodCard, { backgroundColor: mood.tint }]} accessibilityRole="button" accessibilityLabel={`Browse ${mood.label} music`}>
                    {art[0]?.artwork ? <Image source={{ uri: artworkUrlForSize(art[0].artwork, 306) }} style={styles.moodArtwork} /> : null}
                    {art[1]?.artwork ? <Image source={{ uri: artworkUrlForSize(art[1].artwork, 198) }} style={styles.moodArtworkSmall} /> : null}
                    <View style={styles.moodShade} />
                    <View style={styles.moodCardTop}>
                      <Text style={styles.moodLabel}>{mood.label}</Text>
                      <Ionicons name={mood.icon as never} size={17} color="#FFFFFF" />
                    </View>
                    {art[2]?.artwork ? <Image source={{ uri: artworkUrlForSize(art[2].artwork, 126) }} style={styles.moodArtworkTiny} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </ScrollReveal>
        ) : (
          <ScrollReveal scrollY={scrollY}>
            <View style={styles.resultsHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>Search results</Text>
                <Text style={styles.sectionHint} numberOfLines={1}>{stale ? `Previous results — updating for “${query.trim()}”…` : `For “${debouncedQuery}”`}</Text>
              </View>
              {!stale && (count > 0 || (!loading && !error)) ? <Text style={styles.resultCount}>{count} found</Text> : null}
            </View>
            {loading && count === 0 ? <View style={styles.stateCard}><Ionicons name="search" size={24} color={colors.muted} /><Text style={styles.stateTitle}>Searching everything</Text><Text style={styles.stateText}>Finding tracks, artists, albums and playlists</Text></View> : null}
            {error ? <View style={styles.stateCard}><Ionicons name="cloud-offline-outline" size={24} color={colors.danger} /><Text style={styles.stateTitle}>Search couldn't load</Text><Text style={styles.stateText}>{error instanceof Error ? error.message : "Check your connection and try again."}</Text></View> : null}
            {categoryErrors.map(({ label, query: failedQuery }) => (
              <View key={label} style={styles.categoryError}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.categoryErrorTitle}>{label} couldn’t load</Text>
                  <Text style={styles.categoryErrorText}>{failedQuery.error instanceof Error ? failedQuery.error.message : "Try this category again."}</Text>
                </View>
                <Pressable onPress={() => failedQuery.refetch()} disabled={failedQuery.isFetching} style={styles.retryButton} accessibilityRole="button" accessibilityLabel={`Retry ${label} search`}>
                  <Ionicons name="refresh" size={16} color={colors.text} />
                  <Text style={styles.retryText}>{failedQuery.isFetching ? "Retrying" : "Retry"}</Text>
                </Pressable>
              </View>
            ))}
            {!loading && !error && categoryErrors.length === 0 && count === 0 ? <View style={styles.stateCard}><Ionicons name="musical-notes-outline" size={25} color={colors.subtle} /><Text style={styles.stateTitle}>No matches yet</Text><Text style={styles.stateText}>{activeFilter === "All" ? "Try another title, artist or mood." : `No ${activeFilter.toLowerCase()} matched. Other categories may have results.`}</Text>{activeFilter !== "All" ? <Pressable onPress={() => setActiveFilter("All")} style={styles.retryButton} accessibilityRole="button" accessibilityLabel="Show all search results"><Text style={styles.retryText}>Show all results</Text></Pressable> : null}</View> : null}

          </ScrollReveal>
        )}
        </>}
        renderItem={({ item }) => {
          const wrap = (node: ReactNode) => stale
            ? <View style={styles.staleResults} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{node}</View>
            : <>{node}</>;
          if (item.kind === "heading") return wrap(<Text style={[styles.groupTitle, styles.groupHeading]} accessibilityRole="header">{item.title}</Text>);
          if (item.kind === "song") { const track = songs[item.index]; return track ? wrap(<TrackRow track={track} index={item.index} showIndex queue={songs} />) : null; }
          if (item.kind === "artist") { const artist = artists[item.index]; return artist ? wrap(<ArtistRow artist={artist} />) : null; }
          if (item.kind === "playlist") { const playlist = playlists[item.index]; return playlist ? wrap(<PlaylistRow playlist={playlist} />) : null; }
          return wrap(
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.albumRail} style={styles.resultGroup}>
              {albums.map((album) => (
                <Pressable key={album.id} onPress={() => pushOnce({ pathname: "/release/[id]", params: { id: album.browseId, title: album.title, artwork: album.artwork ?? "", kind: album.kind, subtitle: album.subtitle, artist: album.artist ?? "" } })} style={styles.albumCard} accessibilityRole="button" accessibilityLabel={`Open ${album.title}`}>
                  {album.artwork ? <Artwork uri={album.artwork} size={126} radius={12} /> : <View style={styles.albumArtFallback}><Ionicons name="disc-outline" size={28} color={colors.muted} /></View>}
                  <Text numberOfLines={2} style={styles.albumTitle}>{album.title}</Text>
                  <Text numberOfLines={1} style={styles.albumSubtitle}>{album.subtitle}</Text>
                </Pressable>
              ))}
            </ScrollView>
          );
        }}
      />

      <SiriRefreshOverlay visible={assistantVisible} refreshing={refreshing} onPress={onRefresh} />
    </SafeAreaView>
  );
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 120 },
  staleResults: { opacity: 0.45 },
  clearButton: { minWidth: 24, minHeight: 24, alignItems: "center", justifyContent: "center" },
  topLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 9, marginBottom: 18 },
  title: { color: colors.text, fontSize: 31, fontWeight: "800", letterSpacing: -1.1 },
  profileButton: { width: 38, height: 38, borderRadius: 20, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  searchBar: { minHeight: 44, borderRadius: 12, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8 },
  input: { flex: 1, color: colors.text, fontSize: 17, paddingVertical: 10 },
  filters: { gap: 8, paddingTop: 14, paddingBottom: 7 },
  filter: { paddingHorizontal: 15, paddingVertical: 8, borderRadius: 18, backgroundColor: colors.surface },
  filterActive: { backgroundColor: colors.surfaceSoft },
  filterText: { color: colors.muted, fontSize: 11, fontWeight: "700" },
  filterTextActive: { color: colors.text },
  sectionHeader: { marginTop: 31, marginBottom: 15 },
  sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  sectionHint: { color: colors.muted, fontSize: 13, marginTop: 2 },
  moodGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 11 },
  moodCard: { width: "48.5%", height: 104, borderRadius: 12, overflow: "hidden", padding: 13, justifyContent: "space-between" },
  moodArtwork: { position: "absolute", width: 102, height: 102, right: 5, bottom: -8, borderRadius: 15, transform: [{ rotate: "-10deg" }] },
  moodArtworkSmall: { position: "absolute", width: 66, height: 66, right: 58, bottom: 0, borderRadius: 11, transform: [{ rotate: "9deg" }] },
  moodArtworkTiny: { position: "absolute", width: 42, height: 42, right: 12, bottom: 5, borderRadius: 8, transform: [{ rotate: "12deg" }] },
  moodShade: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.24)" },
  moodCardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  moodLabel: { color: "#FFFFFF", fontSize: 17, fontWeight: "600", textShadowColor: "rgba(0,0,0,0.5)", textShadowRadius: 5 },
  resultsHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 27, marginBottom: 17 },
  resultCount: { color: colors.muted, fontSize: 13, fontWeight: "400" },
  stateCard: { width: '100%', alignSelf: 'stretch', minHeight: 160, borderRadius: 18, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center", padding: 22, gap: 9 },
  stateTitle: { color: colors.text, fontSize: 17, fontWeight: "600" },
  stateText: { color: colors.muted, fontSize: 15, textAlign: "center", lineHeight: 20, flexShrink: 1, paddingHorizontal: 8 },
  categoryError: { minHeight: 76, borderRadius: 14, backgroundColor: colors.surface, padding: 13, marginBottom: 10, flexDirection: "row", alignItems: "center", gap: 12 },
  categoryErrorTitle: { color: colors.text, fontSize: 12, fontWeight: "800" },
  categoryErrorText: { color: colors.muted, fontSize: 10, marginTop: 4, flexShrink: 1 },
  retryButton: { minHeight: 48, paddingHorizontal: 11, borderRadius: 18, backgroundColor: colors.surfaceSoft, flexDirection: "row", alignItems: "center", gap: 5 },
  retryText: { color: colors.text, fontSize: 10, fontWeight: "800" },
  resultGroup: { marginBottom: 25 },
  groupHeading: { marginTop: 18 },
  groupTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginBottom: 12 },
  albumRail: { gap: 13, paddingRight: 12 },
  albumCard: { width: 126 },
  albumArt: { width: 126, height: 126, borderRadius: 12, backgroundColor: colors.surface },
  albumArtFallback: { width: 126, height: 126, borderRadius: 12, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  albumTitle: { color: colors.text, fontSize: 15, fontWeight: "400", marginTop: 8 },
  albumSubtitle: { color: colors.muted, fontSize: 13, marginTop: 1 },
  editorialCover: { width: 126, height: 126, borderRadius: 12, justifyContent: "flex-end", padding: 10 },
  editorialCoverTitle: { color: "#FFFFFF", fontSize: 22, fontWeight: "800", letterSpacing: -0.4 }
}); }
