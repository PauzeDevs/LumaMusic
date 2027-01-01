import { artworkUrlForSize, safeArtworkParam } from "../../services/artworkUrl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Animated, FlatList, Image, Pressable, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions, ActivityIndicator } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PageEntrance } from "../../components/PageEntrance";
import { AlbumArtwork } from "../../components/AlbumArtwork";
import { TrackRow } from "../../components/TrackRow";
import { goBackOr, pushOnce } from "../../components/navigation";
import { usePlayerStore } from "../../store/player";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import type { ThemePalette } from "../../theme/colors";
import { useTheme } from "../../theme/useTheme";
import { getYouTubeMusicArtistTracks, getYouTubeMusicArtistReleases, type MusicRelease } from "../../services/youtubeMusic";
import { usePreferencesStore } from "../../store/preferences";
import { useLibraryStore } from "../../store/library";
import { useBottomContentPadding } from "../../components/bottomChrome";

// There is no artist-following API in the app (see app/notifications.tsx), so
// the star is a purely local favourite-artist marker. It lives in the
// persisted library store (surfaced in Library, removed by clear-data);
// the legacy AsyncStorage key is migrated there on launch.

/** "#RGB" / "#RRGGBB" -> "rgba(r,g,b,alpha)"; anything else passes through. */
function hexToRgba(hex: string, alpha: number): string {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return hex;
  const digits = match[1].length === 3 ? match[1].split("").map((digit) => digit + digit).join("") : match[1];
  const value = parseInt(digits, 16);
  return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
}

export default function ArtistScreen() {
  const { colors, isDark } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const heroHeight = Math.round(Math.min(540, Math.max(380, windowHeight * 0.45)));
  const { playTrack, toggleShuffle } = useAudioEngine();
  const isShuffled = usePlayerStore((state) => state.isShuffled);
  const { id, name, artwork } = useLocalSearchParams<{ id: string; name?: string; artwork?: string }>();
  const artistId = Array.isArray(id) ? id[0] : id;
  const artistName = Array.isArray(name) ? name[0] : name;
  const artistArtwork = safeArtworkParam(artwork);
  const displayName = artistName || "Artist";
  const [heroFailedUri, setHeroFailedUri] = useState<string | null>(null);
  // Hero fallback chain: 1200px -> 768px -> placeholder, fading in on load
  // instead of popping over the gradient.
  const [heroFallbackUri, setHeroFallbackUri] = useState<string | null>(null);
  const heroFade = useRef(new Animated.Value(0)).current;
  const favouriteArtists = useLibraryStore((state) => state.favouriteArtists);
  const favouriteArtistsReady = useLibraryStore((state) => state.favouriteArtistsReady);
  const toggleFavouriteArtist = useLibraryStore((state) => state.toggleFavouriteArtist);
  const refreshFavouriteArtist = useLibraryStore((state) => state.refreshFavouriteArtist);
  const isFavourite = Boolean(artistId) && favouriteArtists.some((artist) => artist.id === artistId);

  const toggleFavourite = () => {
    // Disabled until stored favourites have loaded (see the Pressable):
    // toggling against an unloaded list used to overwrite every stored
    // favourite with just this artist.
    if (!artistId || !favouriteArtistsReady) return;
    const result = toggleFavouriteArtist({
      id: artistId,
      name: displayName === "Artist" ? "" : displayName,
      artwork: artistArtwork ?? ""
    });
    if (result === "full") {
      Alert.alert("Favourite artists is full", "You already have 200 favourite artists, the most LumaMusic stores. Remove one to add another.");
    }
  };

  // Legacy migrated favourites carry only an id; fill in the name/artwork
  // the first time the artist page is opened so the Library shelf is useful.
  useEffect(() => {
    if (!artistId || !favouriteArtistsReady || !isFavourite) return;
    refreshFavouriteArtist({
      id: artistId,
      name: displayName === "Artist" ? "" : displayName,
      artwork: artistArtwork ?? ""
    });
  }, [artistId, artistArtwork, displayName, favouriteArtistsReady, isFavourite, refreshFavouriteArtist]);

  const tracksQuery = useQuery({
    queryKey: ["youtubeMusic", "artist", artistId],
    queryFn: () => getYouTubeMusicArtistTracks(artistId ?? "", 50),
    enabled: Boolean(artistId?.startsWith("UC")),
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  });
  // Stamp the artist's channel id/photo onto their tracks so listening
  // stats capture the artist image (Re'cap top-artist card), not just the
  // song artwork.
  const tracks = (tracksQuery.data ?? []).map((track) => ({
    ...track,
    artistId: track.artistId ?? (artistId?.startsWith("UC") ? artistId : undefined),
    artistArtwork: track.artistArtwork ?? (artistArtwork || undefined)
  }));
  const releasesQuery = useQuery({
    queryKey: ["youtubeMusic", "artistReleases", artistId],
    queryFn: () => getYouTubeMusicArtistReleases(artistId ?? "", 60),
    enabled: Boolean(artistId?.startsWith("UC")),
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000
  });
  const releases = releasesQuery.data ?? [];
  const albums = releases.filter((release) => release.kind === "album");
  const eps = releases.filter((release) => release.kind === "ep");
  const singles = releases.filter((release) => release.kind === "single");
  const latestRelease = releases[0];
  const playArtist = (shuffle = false) => {
    if (!tracks.length) return;
    // Match playlist/release shuffle: keep the queue order, start from a
    // random track and turn shuffle mode on (a biased sort() shuffle of the
    // queue itself was inconsistent and could not be undone).
    if (shuffle && !isShuffled) toggleShuffle();
    const first = shuffle ? tracks[Math.floor(Math.random() * tracks.length)] : tracks[0];
    playTrack(first, tracks).catch((error: unknown) => Alert.alert("Couldn't start artist mix", error instanceof Error ? error.message : "Please try again."));
  };

  const openRelease = (release: MusicRelease) => pushOnce({
    pathname: "/release/[id]",
    params: {
      id: release.browseId,
      title: release.title,
      artwork: release.artwork,
      kind: release.kind,
      artist: release.artist || artistName || ""
    }
  });

  const shareArtist = () => {
    Share.share({ title: displayName, message: `Listen to ${displayName} on LumaMusic` }).catch(() => undefined);
  };

  const openArtistMenu = () => {
    Alert.alert(displayName, undefined, [
      { text: "Play", onPress: () => playArtist(false) },
      { text: "Shuffle", onPress: () => playArtist(true) },
      { text: "Cancel", style: "cancel" }
    ]);
  };

  const showArtistInfo = () => {
    const breakdown = [
      albums.length ? `${albums.length} ${albums.length === 1 ? "album" : "albums"}` : null,
      eps.length ? `${eps.length} ${eps.length === 1 ? "EP" : "EPs"}` : null,
      singles.length ? `${singles.length} ${singles.length === 1 ? "single" : "singles"}` : null
    ].filter(Boolean).join(" · ");
    const lines = [
      tracksQuery.isLoading ? "Top songs are still loading." : `${tracks.length} top ${tracks.length === 1 ? "song" : "songs"}`,
      releasesQuery.isLoading ? "Releases are still loading." : `${releases.length} ${releases.length === 1 ? "release" : "releases"}${breakdown ? ` — ${breakdown}` : ""}`
    ];
    Alert.alert(displayName, lines.join("\n"));
  };

  const background = colors.background;
  const heroUri = heroFallbackUri === artistArtwork && artistArtwork
    ? artworkUrlForSize(artistArtwork, 768)
    : artistArtwork;
  const showHeroImage = Boolean(artistArtwork) && heroFailedUri !== artistArtwork;

  return (
    <PageEntrance>
      {/* The hero photo runs under the status bar and is always dark-scrimmed,
          so status icons stay light in both themes while this screen shows. */}
      <StatusBar style="light" />
      <View style={styles.safe}>
        <FlatList
          data={tracks}
          keyExtractor={(track, index) => track.id + "-" + index}
          contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]}
          showsVerticalScrollIndicator={false}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews
          ListHeaderComponent={
            <>
              <View style={[styles.hero, { height: heroHeight }]}>
                <LinearGradient colors={["#2C2C2E", "#101012"]} style={StyleSheet.absoluteFill} />
                {showHeroImage ? (
                  <Animated.Image
                    key={heroUri}
                    source={{ uri: heroUri }}
                    resizeMode="cover"
                    onLoad={() => Animated.timing(heroFade, { toValue: 1, duration: 300, useNativeDriver: true }).start()}
                    onError={() => {
                      if (heroFallbackUri !== artistArtwork && artworkUrlForSize(artistArtwork ?? "", 768) !== artistArtwork) {
                        heroFade.setValue(0);
                        setHeroFallbackUri(artistArtwork ?? null);
                      } else setHeroFailedUri(artistArtwork ?? null);
                    }}
                    style={[StyleSheet.absoluteFill, { opacity: heroFade }]}
                    accessibilityIgnoresInvertColors
                  />
                ) : (
                  <View style={styles.heroFallback}>
                    <Ionicons name="musical-notes" size={72} color="rgba(255,255,255,0.35)" />
                  </View>
                )}
                {/* Dark scrim keeps the white name/controls legible over any
                    photo; the second gradient then fades the photo's bottom
                    edge continuously into the theme background (multi-stop
                    to avoid banding), below the controls. */}
                <LinearGradient
                  pointerEvents="none"
                  colors={["rgba(0,0,0,0.45)", "rgba(0,0,0,0.08)", "rgba(0,0,0,0.08)", "rgba(0,0,0,0.55)", "rgba(0,0,0,0.78)"]}
                  locations={[0, 0.24, 0.48, 0.78, 1]}
                  style={StyleSheet.absoluteFill}
                />
                <LinearGradient
                  pointerEvents="none"
                  colors={[hexToRgba(background, 0), hexToRgba(background, 0.45), hexToRgba(background, 0.82), background]}
                  locations={[0.86, 0.93, 0.97, 1]}
                  style={StyleSheet.absoluteFill}
                />

                <View style={[styles.heroTopBar, { paddingTop: insets.top + 8 }]}>
                  <Pressable onPress={() => goBackOr("/(tabs)/search")} style={styles.glassButton} hitSlop={8} accessibilityRole="button" accessibilityLabel="Go back">
                    <Ionicons name="chevron-back" size={21} color="#FFFFFF" />
                  </Pressable>
                  <View style={styles.heroTopActions}>
                    <Pressable onPress={shareArtist} style={styles.glassButton} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Share ${displayName}`}>
                      <Ionicons name="share-outline" size={19} color="#FFFFFF" />
                    </Pressable>
                    <Pressable onPress={openArtistMenu} style={styles.glassButton} hitSlop={8} accessibilityRole="button" accessibilityLabel="More options">
                      <Ionicons name="ellipsis-horizontal" size={20} color="#FFFFFF" />
                    </Pressable>
                  </View>
                </View>

                <View style={styles.heroBottom}>
                  <Text style={styles.title} numberOfLines={2}>{displayName}</Text>
                  <View style={styles.heroActions}>
                    <Pressable onPress={showArtistInfo} style={styles.heroCircleButton} hitSlop={8} accessibilityRole="button" accessibilityLabel={`About ${displayName}`}>
                      <Ionicons name="information" size={22} color="#FFFFFF" />
                    </Pressable>
                    <Pressable
                      onPress={() => playArtist(false)}
                      disabled={!tracks.length}
                      style={[styles.heroPlayButton, !tracks.length && styles.disabled]}
                      accessibilityRole="button"
                      accessibilityLabel="Play artist"
                      accessibilityState={{ disabled: !tracks.length }}
                    >
                      <Ionicons name="play" size={30} color="#000000" style={styles.heroPlayIcon} />
                    </Pressable>
                    <Pressable
                      onPress={toggleFavourite}
                      disabled={!artistId || !favouriteArtistsReady}
                      style={[styles.heroCircleButton, (!artistId || !favouriteArtistsReady) && styles.disabled]}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={isFavourite ? `Remove ${displayName} from favourite artists` : `Add ${displayName} to favourite artists`}
                      accessibilityState={{ selected: isFavourite, disabled: !artistId || !favouriteArtistsReady }}
                    >
                      <Ionicons name={isFavourite ? "star" : "star-outline"} size={21} color="#FFFFFF" />
                    </Pressable>
                  </View>
                </View>
              </View>

              <View style={styles.section}>
                {latestRelease ? (
                  <Pressable
                    onPress={() => openRelease(latestRelease)}
                    style={[styles.latestCard, { backgroundColor: hexToRgba(colors.surface, isDark ? 0.72 : 0.9) }]}
                    accessibilityRole="button"
                    accessibilityLabel={`Open latest release ${latestRelease.title}`}
                  >
                    <AlbumArtwork uri={latestRelease.artwork} size={56} radius={8} />
                    <View style={styles.latestCopy}>
                      <Text numberOfLines={1} style={styles.latestEyebrow}>{latestRelease.subtitle || "Latest Release"}</Text>
                      <Text numberOfLines={1} style={styles.latestTitle}>{latestRelease.title}</Text>
                      <Text numberOfLines={1} style={styles.latestKind}>{latestRelease.kind === "ep" ? "EP" : latestRelease.kind === "single" ? "Single" : "Album"}</Text>
                    </View>
                    <Pressable
                      onPress={() => openRelease(latestRelease)}
                      style={styles.latestAddButton}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${latestRelease.title}`}
                    >
                      <Ionicons name="add" size={20} color={colors.text} />
                    </Pressable>
                  </Pressable>
                ) : null}

                <View style={styles.trackHeading}>
                  <Text style={styles.sectionTitle}>Top Songs</Text>
                  <Ionicons name="chevron-forward" size={19} color={colors.subtle} />
                </View>

                {tracksQuery.isLoading ? (
                  <View style={styles.state}>
                    <ActivityIndicator color={colors.accent} />
                    <Text style={styles.stateTitle}>Finding tracks</Text>
                    <Text style={styles.stateCopy}>Loading this artist's catalogue…</Text>
                  </View>
                ) : null}
                {tracksQuery.isError ? (
                  <View style={styles.state}>
                    <Ionicons name="cloud-offline-outline" size={23} color={colors.danger} />
                    <Text style={styles.stateTitle}>Couldn't load this artist</Text>
                    <Text style={styles.stateCopy}>{tracksQuery.error instanceof Error ? tracksQuery.error.message : "Please try again."}</Text>
                    <Pressable onPress={() => tracksQuery.refetch()} style={styles.retry} accessibilityRole="button">
                      <Text style={styles.retryButtonText}>Try again</Text>
                    </Pressable>
                  </View>
                ) : null}
                {!artistId?.startsWith("UC") ? (
                  <View style={styles.state}>
                    <Ionicons name="person-outline" size={23} color={colors.subtle} />
                    <Text style={styles.stateTitle}>Artist unavailable</Text>
                    <Text style={styles.stateCopy}>This artist link could not be opened. Try searching for the artist instead.</Text>
                  </View>
                ) : null}
                {artistId?.startsWith("UC") && !tracksQuery.isLoading && !tracksQuery.isError && tracks.length === 0 ? (
                  <View style={styles.state}>
                    <Ionicons name="musical-notes-outline" size={23} color={colors.subtle} />
                    <Text style={styles.stateTitle}>No tracks found</Text>
                    <Text style={styles.stateCopy}>This artist's catalogue isn't available right now.</Text>
                  </View>
                ) : null}
              </View>
            </>
          }
          renderItem={({ item: track, index }) => (
            <View style={styles.trackRowWrap}>
              <TrackRow track={track} index={index} showIndex queue={tracks} />
            </View>
          )}
          ListFooterComponent={
            <View style={styles.section}>
              <View style={styles.catalogueHeading}>
                <Text style={styles.sectionTitle}>Discography</Text>
              </View>

              {releasesQuery.isLoading ? (
                <View style={styles.releaseLoading}>
                  <ActivityIndicator color={colors.accent} />
                  <Text style={styles.stateCopy}>Finding albums and releases…</Text>
                </View>
              ) : null}
              {releasesQuery.isError ? (
                <Pressable onPress={() => releasesQuery.refetch()} style={styles.releaseRetry} accessibilityRole="button">
                  <Ionicons name="refresh" size={15} color={colors.accent} />
                  <Text style={styles.retryText}>Couldn't load releases · Tap to retry</Text>
                </Pressable>
              ) : null}
              {!releasesQuery.isLoading && !releasesQuery.isError && releases.length === 0 ? (
                <View style={styles.emptyShelf}>
                  <Ionicons name="disc-outline" size={21} color={colors.subtle} />
                  <Text style={styles.stateCopy}>No releases are available for this artist yet.</Text>
                </View>
              ) : null}
              {albums.length > 0 ? <ReleaseShelf title="Albums" releases={albums} colors={colors} onOpen={openRelease} /> : null}
              {eps.length > 0 ? <ReleaseShelf title="EPs" releases={eps} colors={colors} onOpen={openRelease} /> : null}
              {singles.length > 0 ? <ReleaseShelf title="Singles" releases={singles} colors={colors} onOpen={openRelease} /> : null}
            </View>
          }
        />
      </View>
    </PageEntrance>
  );
}

function createStyles(colors: ThemePalette) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    // No horizontal padding here: the hero is full-bleed and each section
    // below it pads itself (TrackRow has no horizontal padding of its own).
    content: { paddingBottom: 110 },
    section: { paddingHorizontal: 20 },
    hero: { width: "100%", overflow: "hidden", backgroundColor: "#101012" },
    heroFallback: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
    heroTopBar: {
      position: "absolute", top: 0, left: 0, right: 0,
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      paddingHorizontal: 20
    },
    heroTopActions: { flexDirection: "row", gap: 10 },
    glassButton: {
      width: 48, height: 48, borderRadius: 24,
      alignItems: "center", justifyContent: "center",
      backgroundColor: "rgba(28,28,30,0.42)",
      borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.28)"
    },
    heroBottom: {
      position: "absolute", left: 0, right: 0, bottom: 0,
      alignItems: "center", paddingHorizontal: 24, paddingBottom: 40
    },
    title: {
      color: "#FFFFFF", fontSize: 34, lineHeight: 40, fontWeight: "700",
      letterSpacing: -0.5, textAlign: "center",
      textShadowColor: "rgba(0,0,0,0.45)", textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 8
    },
    heroActions: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 24, marginTop: 18 },
    heroCircleButton: {
      width: 48, height: 48, borderRadius: 24,
      alignItems: "center", justifyContent: "center",
      backgroundColor: "rgba(28,28,30,0.42)",
      borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.28)"
    },
    heroPlayButton: {
      width: 64, height: 64, borderRadius: 32,
      alignItems: "center", justifyContent: "center",
      backgroundColor: "#FFFFFF",
      shadowColor: "#000000", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.35, shadowRadius: 12, elevation: 6
    },
    heroPlayIcon: { marginLeft: 3 },
    disabled: { opacity: 0.45 },
    latestCard: {
      flexDirection: "row", alignItems: "center", gap: 13,
      borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
      padding: 12, marginTop: 8
    },
    latestCopy: { flex: 1, minWidth: 0, gap: 1 },
    latestEyebrow: { color: colors.muted, fontSize: 12, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase" },
    latestTitle: { color: colors.text, fontSize: 17, fontWeight: "600" },
    latestKind: { color: colors.muted, fontSize: 13 },
    latestAddButton: {
      width: 32, height: 32, borderRadius: 16,
      alignItems: "center", justifyContent: "center",
      backgroundColor: colors.surfaceSoft
    },
    trackHeading: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: 26, marginBottom: 6 },
    trackRowWrap: { paddingHorizontal: 20 },
    catalogueHeading: { marginTop: 30, marginBottom: 14 },
    sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
    releaseLoading: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 25 },
    releaseRetry: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15 },
    emptyShelf: { minHeight: 88, alignItems: "center", justifyContent: "center", gap: 8, marginBottom: 23, padding: 15 },
    state: { minHeight: 165, alignItems: "center", justifyContent: "center", padding: 22, gap: 9 },
    stateTitle: { color: colors.text, fontSize: 20, fontWeight: "600" },
    stateCopy: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: "center" },
    retry: { marginTop: 8, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12, backgroundColor: colors.surface },
    retryButtonText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
    retryText: { color: colors.accent, fontSize: 15, fontWeight: "500" }
  });
}

function ReleaseShelf({ title, releases, colors, onOpen }: { title: string; releases: MusicRelease[]; colors: ThemePalette; onOpen: (release: MusicRelease) => void }) {
  return (
    // Bleed past the footer's 20pt section padding so cards scroll edge-to-edge.
    <View style={{ marginBottom: 25, paddingTop: 2, marginHorizontal: -20 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12, paddingHorizontal: 20 }}>
        <Text style={{ color: colors.text, fontSize: 17, fontWeight: "600" }}>{title}</Text>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 13, paddingHorizontal: 20 }}
        snapToInterval={163}
        snapToAlignment="start"
        decelerationRate="fast"
        directionalLockEnabled
      >
        {releases.map((release) => <ReleaseCard key={release.id} release={release} colors={colors} onPress={() => onOpen(release)} />)}
      </ScrollView>
    </View>
  );
}

function ReleaseCard({ release, colors, onPress }: { release: MusicRelease; colors: ThemePalette; onPress: () => void }) {
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const pressScale = useRef(new Animated.Value(1)).current;
  const pressOpacity = useRef(new Animated.Value(1)).current;
  const animatePress = (pressed: boolean) => {
    if (motionStyle === "off") return;
    Animated.parallel([
      Animated.spring(pressScale, { toValue: pressed ? 0.975 : 1, speed: 28, bounciness: 4, useNativeDriver: true }),
      Animated.timing(pressOpacity, { toValue: pressed ? 0.86 : 1, duration: pressed ? 90 : 140, useNativeDriver: true })
    ]).start();
  };

  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => animatePress(true)}
      onPressOut={() => animatePress(false)}
      accessibilityRole="button"
      accessibilityLabel={`Open ${release.title}, ${release.kind}`}
    >
      <Animated.View style={{
        width: 150,
        opacity: pressOpacity,
        transform: [{ scale: pressScale }]
      }}>
        <AlbumArtwork uri={release.artwork} size={150} radius={12} />
        <Text numberOfLines={2} style={{ color: colors.text, fontSize: 15, lineHeight: 19, marginTop: 8 }}>{release.title}</Text>
        <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13, marginTop: 2 }}>{release.subtitle}</Text>
      </Animated.View>
    </Pressable>
  );
}
