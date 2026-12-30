import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Animated, Image, Pressable, ScrollView, StyleSheet, Text, View, RefreshControl } from "react-native";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../../theme/useTheme";
import { ScrollReveal } from "../../components/ScrollReveal";
import { GlassActionPill } from "../../components/GlassPills";
import { ScreenHeader } from "../../components/ScreenHeader";
import { useSiriRefresh, SiriRefreshOverlay } from "../../components/SiriRefresh";
import { pushOnce } from "../../components/navigation";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import { useLibraryStore } from "../../store/library";
import { usePreferencesStore } from "../../store/preferences";
import { getFeaturedPlaylists, getDiscoveryTracks } from "../../services/youtubeMusic";
import type { ThemePalette } from "../../theme/colors";
import type { MusicTrack } from "../../types/music";

export default function ListenScreen() {
  const { colors, blurTint, isDark } = useTheme();
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const { playTrack } = useAudioEngine();
  const recentTracks = useLibraryStore((state) => state.recentTracks);
  const [heroFailed, setHeroFailed] = useState(false);
  const heroFade = useRef(new Animated.Value(1)).current;
  const scrollY = useRef(new Animated.Value(0)).current;
  const { data: tracks = [], isLoading, error, refetch } = useQuery({ queryKey: ["youtubeMusic", "trending", 20], queryFn: () => getDiscoveryTracks(20) });
  const { data: playlists = [], isLoading: playlistsLoading, refetch: refetchPlaylists } = useQuery({ queryKey: ["youtubeMusic", "trending-playlists", 8], queryFn: () => getFeaturedPlaylists(8) });
  const refreshHome = useCallback(async () => { await Promise.allSettled([refetch(), refetchPlaylists()]); }, [refetch, refetchPlaylists]);
  const { refreshing, onRefresh, assistantVisible } = useSiriRefresh(refreshHome);
  const heroTrack = recentTracks[0] ?? tracks[0];
  const horizontalRecent = recentTracks.length ? recentTracks : tracks.slice(0, 10);

  useEffect(() => {
    setHeroFailed(false);
    heroFade.stopAnimation();
    if (motionStyle === "off") {
      heroFade.setValue(1);
      return;
    }
    heroFade.setValue(0);
    Animated.timing(heroFade, {
      toValue: 1,
      duration: motionStyle === "subtle" ? 300 : 650,
      useNativeDriver: true
    }).start();
  }, [heroTrack?.id, heroTrack?.artwork, motionStyle, heroFade]);

  const play = (track: MusicTrack, queue: MusicTrack[]) => {
    void playTrack(track, queue).catch((error: unknown) => {
      Alert.alert("Couldn't start playback", error instanceof Error ? error.message : "Please try again.");
    });
  };

  return <SafeAreaView style={styles.safe} edges={["top"]}>
    <Animated.ScrollView onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })} scrollEventThrottle={8} showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.surface} />}>
      <ScreenHeader title="Home" trailing={
        <Pressable onPress={() => router.navigate("/(tabs)/profile")} accessibilityRole="button" accessibilityLabel="Your profile" hitSlop={8}>
          <Ionicons name="person-circle-outline" size={34} color={colors.accent} />
        </Pressable>
      } />

      <ScrollReveal scrollY={scrollY}>
      <View style={styles.hero}>
        {heroTrack?.artwork && !heroFailed
          ? <Animated.Image key={heroTrack.artwork} source={{ uri: heroTrack.artwork }} style={[styles.heroImage, { opacity: heroFade }]} onError={() => setHeroFailed(true)} />
          : <View style={styles.heroFallback}><Ionicons name="musical-notes" size={54} color={colors.accent} /></View>}
        <View style={styles.heroShade} />
        <View style={styles.heroTop}>
          <View style={styles.liveTag}><View style={styles.dot} /><Text style={styles.tagText}>YOUR DAILY SOUNDTRACK</Text></View>
          <Ionicons name="sparkles" size={21} color="#FFFFFF" />
        </View>
        <View style={styles.heroCopy}>
          <Text style={styles.kicker}>{recentTracks.length ? "PICK UP WHERE YOU LEFT OFF" : "MADE FOR YOUR ROTATION"}</Text>
          <Text numberOfLines={2} style={styles.heroTitle}>{heroTrack?.title ?? "Find your next favourite."}</Text>
          <Text numberOfLines={1} style={styles.heroArtist}>{heroTrack?.artist ?? "A soundtrack for right now"}</Text>
          <Pressable onPress={() => heroTrack ? play(heroTrack, recentTracks.length ? recentTracks : tracks) : router.navigate("/(tabs)/search")} style={styles.viewButton} accessibilityRole="button" accessibilityLabel={heroTrack ? `Listen now: ${heroTrack.title} by ${heroTrack.artist}` : "Explore music"}>
            <Text style={styles.viewText}>{heroTrack ? "Listen now" : "Explore music"}</Text>
            <Ionicons name="arrow-forward" size={17} color="#101014" />
          </Pressable>
        </View>
      </View>
      </ScrollReveal>

      <ScrollReveal scrollY={scrollY}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickActions}>
          <GlassActionPill icon="play" label="Play mix" onPress={() => heroTrack ? play(heroTrack, recentTracks.length ? recentTracks : tracks) : router.navigate("/(tabs)/search")} active />
          <GlassActionPill icon="compass-outline" label="Discover" onPress={() => router.navigate("/(tabs)/search")} />
          <GlassActionPill icon="heart-outline" label="Liked" onPress={() => router.navigate("/liked")} />
          <GlassActionPill icon="albums-outline" label="Library" onPress={() => router.navigate("/(tabs)/library")} />
        </ScrollView>
      </ScrollReveal>

      <ScrollReveal scrollY={scrollY}><View style={styles.section}>
        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle} accessibilityRole="header">{recentTracks.length ? "Recently Played" : "Trending Now"}</Text>
          {recentTracks.length ? <Pressable onPress={() => router.navigate("/(tabs)/library")} style={styles.seeAll} accessibilityRole="button" accessibilityLabel="See all recently played in Library"><Text style={styles.seeAllText}>See all</Text><Ionicons name="chevron-forward" size={16} color={colors.muted} /></Pressable> : null}
        </View>
        {horizontalRecent.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
          {horizontalRecent.slice(0, 12).map((track) => <Pressable key={track.id} onPress={() => play(track, horizontalRecent)} accessibilityRole="button" accessibilityLabel={`Play ${track.title} by ${track.artist}`} style={({ pressed }) => [styles.albumCard, { opacity: pressed ? 0.82 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
            {track.artwork ? <Image source={{ uri: track.artwork }} style={styles.albumArt} /> : <View style={styles.albumFallback}><Ionicons name="musical-notes" size={30} color={colors.accent} /></View>}
            <Text numberOfLines={1} style={styles.albumTitle}>{track.title}</Text>
            <Text numberOfLines={1} style={styles.albumArtist}>{track.artist}</Text>
          </Pressable>)}
        </ScrollView> : <Text style={styles.emptyText}>{isLoading ? "Finding music for you…" : "Trending tracks are unavailable right now. Pull down to try again."}</Text>}
      </View></ScrollReveal>

      <ScrollReveal scrollY={scrollY} delay={70}><View style={styles.section}>
        <View style={styles.sectionHeading}><Text style={styles.sectionTitle} accessibilityRole="header">Made for you</Text><Pressable onPress={() => router.navigate("/(tabs)/search")} accessibilityRole="button" accessibilityLabel="Explore playlists in Search" hitSlop={8}><Text style={styles.seeAllText}>Explore</Text></Pressable></View>
        {playlistsLoading ? <Text style={styles.emptyText}>Curating your mix…</Text> : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontal}>
          {playlists.slice(0, 10).map((playlist) => <Pressable key={playlist.id} disabled={!playlist.sourcePlaylistId} accessibilityRole="button" accessibilityLabel={playlist.sourcePlaylistId ? `Open playlist ${playlist.title}` : `${playlist.title}, unavailable`} accessibilityState={{ disabled: !playlist.sourcePlaylistId }} onPress={() => { if (playlist.sourcePlaylistId) pushOnce({ pathname: "/playlist/[id]", params: { id: playlist.sourcePlaylistId, title: playlist.title, artwork: playlist.artwork } }); }} style={[styles.playlistCard, !playlist.sourcePlaylistId && { opacity: 0.55 }]}>
            {playlist.artwork ? <Image source={{ uri: playlist.artwork }} style={styles.albumArt} /> : <View style={styles.albumFallback}><Ionicons name="albums" size={30} color={colors.accent} /></View>}
            <Text numberOfLines={1} style={styles.albumTitle}>{playlist.title}</Text><Text numberOfLines={1} style={styles.albumArtist}>{playlist.subtitle ?? "Playlist"}</Text>
          </Pressable>)}
        </ScrollView>}
      </View></ScrollReveal>

      <ScrollReveal scrollY={scrollY} delay={110}><View style={styles.section}>
        <View style={styles.sectionHeading}><Text style={styles.sectionTitle} accessibilityRole="header">Discover something new</Text><Pressable onPress={() => { void refetch(); }} accessibilityRole="button" accessibilityLabel="Refresh recommendations" hitSlop={10}><Ionicons name="refresh" size={18} color={colors.muted} /></Pressable></View>
        {error ? <Text style={styles.emptyText}>Could not load recommendations. Pull down to try again.</Text> : tracks.slice(0, 6).map((track) => <Pressable key={track.id} onPress={() => play(track, tracks)} style={styles.trackRow} accessibilityRole="button" accessibilityLabel={`Play ${track.title} by ${track.artist}`}>
          {track.artwork ? <Image source={{ uri: track.artwork }} style={styles.trackArt} /> : <View style={styles.trackArtFallback}><Ionicons name="musical-notes" color={colors.accent} size={18} /></View>}
          <View style={styles.trackCopy}><Text numberOfLines={1} style={styles.albumTitle}>{track.title}</Text><Text numberOfLines={1} style={styles.albumArtist}>{track.artist}</Text></View>
        </Pressable>)}
      </View></ScrollReveal>
    </Animated.ScrollView>
    <SiriRefreshOverlay visible={assistantVisible} refreshing={refreshing} onPress={onRefresh} />
  </SafeAreaView>;
}

function createStyles(colors: ThemePalette, isDark: boolean) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 120 },
  header: { height: 82, paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: colors.border },
  brand: { flexDirection: "row", alignItems: "center", gap: 12 },
  logo: { width: 46, height: 46, borderRadius: 14 },
  brandName: { color: colors.text, fontSize: 25, fontWeight: "900", letterSpacing: -1.1 },
  menuButton: { width: 54, height: 54, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.045)", borderWidth: 1, borderColor: colors.border },
  hero: { height: 320, marginHorizontal: 20, marginTop: 2, marginBottom: 26, overflow: "hidden", borderRadius: 16, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" },
  heroImage: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
  heroFallback: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated },
  heroShade: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.43)" },
  heroTop: { position: "absolute", top: 20, left: 20, right: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  liveTag: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(0,0,0,0.38)", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent },
  tagText: { color: "#FFFFFF", fontSize: 10, fontWeight: "800", letterSpacing: 1.5 },
  heroCopy: { position: "absolute", left: 22, right: 22, bottom: 25 },
  kicker: { color: "rgba(255,255,255,0.78)", fontSize: 10, fontWeight: "800", letterSpacing: 1.7, marginBottom: 8 },
  heroTitle: { color: "#FFFFFF", fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.4 },
  heroArtist: { color: "rgba(255,255,255,0.78)", fontSize: 15, fontWeight: "600", marginTop: 7 },
  viewButton: { alignSelf: "flex-start", marginTop: 18, borderRadius: 24, paddingHorizontal: 19, paddingVertical: 12, backgroundColor: "rgba(255,255,255,0.96)", flexDirection: "row", alignItems: "center", gap: 12 },
  viewText: { color: "#101014", fontSize: 13, fontWeight: "800" },
  quickActions: { paddingHorizontal: 20, paddingTop: 2, paddingBottom: 30, gap: 12 },
  section: { marginBottom: 30 },
  sectionHeading: { paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 15 },
  sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  seeAll: { flexDirection: "row", alignItems: "center", gap: 2 },
  seeAllText: { color: colors.accent, fontSize: 15, fontWeight: "400" },
  horizontal: { paddingHorizontal: 20, gap: 14 },
  albumCard: { width: 150 },
  playlistCard: { width: 150 },
  albumArt: { width: 150, height: 150, borderRadius: 12, backgroundColor: colors.surfaceElevated },
  albumFallback: { width: 150, height: 150, borderRadius: 12, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  albumTitle: { color: colors.text, fontSize: 15, fontWeight: "400", marginTop: 8 },
  albumArtist: { color: colors.muted, fontSize: 13, marginTop: 1 },
  emptyText: { color: colors.muted, fontSize: 12, paddingHorizontal: 20, paddingVertical: 16 },
  trackRow: { marginHorizontal: 20, paddingVertical: 9, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  trackArt: { width: 48, height: 48, borderRadius: 6 },
  trackArtFallback: { width: 48, height: 48, borderRadius: 6, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  trackCopy: { flex: 1 }
}); }
