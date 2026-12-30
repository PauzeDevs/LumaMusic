import { useMemo, useRef } from "react";
import { Alert } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { PageEntrance } from "../../components/PageEntrance";
import { AlbumArtwork } from "../../components/AlbumArtwork";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { ActivityIndicator, Animated, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { TrackRow } from "../../components/TrackRow";
import { BackButton } from "../../components/BackButton";
import { pushOnce } from "../../components/navigation";
import { usePlayerStore } from "../../store/player";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import type { ThemePalette } from "../../theme/colors";
import { useTheme } from "../../theme/useTheme";
import { getYouTubeMusicArtistTracks, getYouTubeMusicArtistReleases, type MusicRelease } from "../../services/youtubeMusic";
import { usePreferencesStore } from "../../store/preferences";

export default function ArtistScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { playTrack, toggleShuffle } = useAudioEngine();
  const isShuffled = usePlayerStore((state) => state.isShuffled);
  const { id, name, artwork } = useLocalSearchParams<{ id: string; name?: string; artwork?: string }>();
  const artistId = Array.isArray(id) ? id[0] : id;
  const artistName = Array.isArray(name) ? name[0] : name;
  const artistArtwork = Array.isArray(artwork) ? artwork[0] : artwork;
  const tracksQuery = useQuery({
    queryKey: ["youtubeMusic", "artist", artistId],
    queryFn: () => getYouTubeMusicArtistTracks(artistId ?? "", 120),
    enabled: Boolean(artistId?.startsWith("UC")),
    staleTime: 60_000
  });
  const tracks = tracksQuery.data ?? [];
  const releasesQuery = useQuery({
    queryKey: ["youtubeMusic", "artistReleases", artistId],
    queryFn: () => getYouTubeMusicArtistReleases(artistId ?? "", 120),
    enabled: Boolean(artistId?.startsWith("UC")),
    staleTime: 5 * 60_000
  });
  const releases = releasesQuery.data ?? [];
  const albums = releases.filter((release) => release.kind === "album");
  const eps = releases.filter((release) => release.kind === "ep");
  const singles = releases.filter((release) => release.kind === "single");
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
      artist: artistName || ""
    }
  });

  return (
    <PageEntrance>
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <FlatList
          data={tracks}
          keyExtractor={(track) => track.id}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews
          ListHeaderComponent={
            <>
              <BackButton label="Back" fallback="/(tabs)/search" />

              <View style={styles.hero}>
                <AlbumArtwork uri={artistArtwork ?? ""} size={180} radius={90} />
                <Text style={styles.title}>{artistName || "Artist"}</Text>
                <View style={styles.heroActions}>
                  <Pressable onPress={() => playArtist(false)} disabled={!tracks.length} style={[styles.playButton, !tracks.length && styles.disabled]} accessibilityRole="button" accessibilityLabel="Play artist" accessibilityState={{ disabled: !tracks.length }}>
                    <Ionicons name="play" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Play</Text>
                  </Pressable>
                  <Pressable onPress={() => playArtist(true)} disabled={!tracks.length} style={[styles.playButton, !tracks.length && styles.disabled]} accessibilityRole="button" accessibilityLabel="Shuffle artist" accessibilityState={{ disabled: !tracks.length }}>
                    <Ionicons name="shuffle" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Shuffle</Text>
                  </Pressable>
                </View>
              </View>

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

              <View style={styles.trackHeading}>
                <Text style={styles.sectionTitle}>Top Songs</Text>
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
            </>
          }
          renderItem={({ item: track, index }) => <TrackRow track={track} index={index} showIndex queue={tracks} />}
        />
      </SafeAreaView>
    </PageEntrance>
  );
}

function createStyles(colors: ThemePalette) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.background },
    content: { paddingHorizontal: 20, paddingBottom: 110 },
    back: { flexDirection: "row", alignItems: "center", gap: 2, paddingVertical: 12 },
    backText: { color: colors.accent, fontSize: 17 },
    hero: { alignItems: "center", paddingTop: 8, marginBottom: 28 },
    heroActions: { flexDirection: "row", alignSelf: "stretch", gap: 12, marginTop: 18 },
    playButton: { flex: 1, height: 46, borderRadius: 12, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
    playButtonText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
    disabled: { opacity: 0.4 },
    title: { color: colors.text, fontSize: 28, fontWeight: "700", letterSpacing: -0.4, textAlign: "center", marginTop: 16 },
    catalogueHeading: { marginBottom: 14 },
    sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
    releaseLoading: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 25 },
    releaseRetry: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15 },
    emptyShelf: { minHeight: 88, alignItems: "center", justifyContent: "center", gap: 8, marginBottom: 23, padding: 15 },
    trackHeading: { marginTop: 4, marginBottom: 6 },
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
    <View style={{ marginBottom: 25, paddingTop: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <Text style={{ color: colors.text, fontSize: 17, fontWeight: "600" }}>{title}</Text>
        
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 13, paddingRight: 20 }}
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
