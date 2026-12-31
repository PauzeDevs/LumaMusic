import { safeArtworkParam } from "../../services/artworkUrl";
import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { PageEntrance } from "../../components/PageEntrance";
import { AlbumArtwork } from "../../components/AlbumArtwork";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useMemo } from "react";
import { BackButton } from "../../components/BackButton";
import { SafeAreaView } from "react-native-safe-area-context";
import { Artwork } from "../../components/Artwork";
import { TrackRow } from "../../components/TrackRow";
import { Alert } from "react-native";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import { getYouTubeMusicReleaseTracks } from "../../services/youtubeMusic";
import { useTheme } from "../../theme/useTheme";
import { usePlayerStore } from "../../store/player";

export default function ReleaseScreen() {
  const { colors } = useTheme();
  const { playTrack, toggleShuffle } = useAudioEngine();
  const isShuffled = usePlayerStore((state) => state.isShuffled);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const params = useLocalSearchParams<{ id: string; title?: string; artwork?: string; kind?: string; artist?: string; subtitle?: string }>();
  const browseId = Array.isArray(params.id) ? params.id[0] : params.id;
  const title = Array.isArray(params.title) ? params.title[0] : params.title;
  const artwork = safeArtworkParam(params.artwork) || undefined;
  const kind = Array.isArray(params.kind) ? params.kind[0] : params.kind;
  const artist = Array.isArray(params.artist) ? params.artist[0] : params.artist;
  const subtitle = Array.isArray(params.subtitle) ? params.subtitle[0] : params.subtitle;
  const query = useQuery({
    // artist/artwork decorate the fetched tracks, so they are part of the
    // cache identity: the same release opened from another artist page
    // must not reuse tracks credited/artworked for the first one.
    queryKey: ["youtubeMusic", "release", browseId, artist ?? "", artwork ?? ""],
    queryFn: () => getYouTubeMusicReleaseTracks(browseId ?? "", 100, { artist, artwork }),
    enabled: Boolean(browseId),
    staleTime: 5 * 60_000
  });
  const tracks = query.data ?? [];
  const playRelease = (shuffle = false) => {
    if (!tracks.length) return;
    if (shuffle && !isShuffled) toggleShuffle();
    const first = shuffle ? tracks[Math.floor(Math.random() * tracks.length)] : tracks[0];
    playTrack(first, tracks).catch((error: unknown) => Alert.alert("Couldn't start release", error instanceof Error ? error.message : "Please try again."));
  };
  const kindLabel = kind === "ep" ? "EP" : kind === "single" ? "Single" : kind === "album" ? "Album" : "Release";
  const trackArtist = tracks[0]?.artist || "";
  // Preserve ALL album artists: opening from one artist's profile passes
  // only that artist (e.g. Gur Sidhu), while tracks credit everyone
  // (Cheema Y, Gur Sidhu). Prefer the fuller track credit whenever it
  // mentions the profile artist or is simply longer.
  const artistLabel = trackArtist && (!artist || trackArtist.toLowerCase().includes(artist.toLowerCase()) || trackArtist.length > artist.length)
    ? trackArtist
    : artist || trackArtist;
  const totalMinutes = Math.round(tracks.reduce((sum, track) => sum + (track.durationMs || 0), 0) / 60000);
  const durationLabel = totalMinutes >= 60 ? `${Math.floor(totalMinutes / 60)} hr ${totalMinutes % 60} minutes` : totalMinutes > 0 ? `${totalMinutes} ${totalMinutes === 1 ? "minute" : "minutes"}` : "";

  return <PageEntrance><SafeAreaView style={styles.safe} edges={["top"]}>
    <FlatList
      data={tracks}
      keyExtractor={(track, index) => track.id + "-" + index}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      initialNumToRender={10}
      maxToRenderPerBatch={10}
      updateCellsBatchingPeriod={50}
      windowSize={7}
      removeClippedSubviews
      renderItem={({ item, index }) => <TrackRow track={item} index={index} showIndex queue={tracks} />}
      ListHeaderComponent={<>
      <BackButton label="Back" fallback="/(tabs)/search" />
      <View style={styles.hero}>
        <AlbumArtwork uri={artwork ?? ""} size={240} radius={12} />
        <Text style={styles.title}>{title || "Release"}</Text>
        {artistLabel ? <Text style={styles.artist}>{artistLabel}</Text> : subtitle ? <Text style={styles.artist}>{subtitle}</Text> : null}
        <Text style={styles.copy}>{query.isLoading ? "Loading tracklist…" : `${kindLabel} · ${tracks.length} ${tracks.length === 1 ? "song" : "songs"}${durationLabel ? " · " + durationLabel : ""}`}</Text>
        <View style={styles.heroActions}>
          <Pressable onPress={() => playRelease(false)} disabled={!tracks.length} style={[styles.playButton, !tracks.length && styles.disabled]} accessibilityRole="button" accessibilityLabel="Play release">
            <Ionicons name="play" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Play</Text>
          </Pressable>
          <Pressable onPress={() => playRelease(true)} disabled={!tracks.length} style={[styles.playButton, !tracks.length && styles.disabled]} accessibilityRole="button" accessibilityLabel="Shuffle release">
            <Ionicons name="shuffle" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Shuffle</Text>
          </Pressable>
        </View>
      </View>
      {query.isLoading ? <View style={styles.state}><Ionicons name="musical-notes" size={24} color={colors.accent} /><Text style={styles.stateCopy}>Loading this release…</Text></View> : null}
      {query.isError ? <Pressable onPress={() => query.refetch()} style={styles.state} accessibilityRole="button" accessibilityLabel="Retry loading release"><Ionicons name="refresh" size={24} color={colors.accent} /><Text style={styles.stateTitle}>Couldn't load the tracklist</Text><Text style={styles.stateCopy}>Tap to try again</Text></Pressable> : null}
      {!query.isLoading && !query.isError && tracks.length === 0 ? <View style={styles.state}><Text style={styles.stateCopy}>No tracks were found for this release.</Text></View> : null}
      </>}
    />
  </SafeAreaView></PageEntrance>;
}

function createStyles(c: ReturnType<typeof useTheme>["colors"]) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.background },
  content: { paddingHorizontal: 20, paddingBottom: 110 },
  back: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 12 },
  backText: { color: c.accent, fontSize: 17 },
  hero: { alignItems: "center", paddingTop: 12, marginBottom: 22 },
  heroActions: { flexDirection: "row", alignSelf: "stretch", gap: 12, marginTop: 18 },
  playButton: { flex: 1, height: 46, borderRadius: 12, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  playButtonText: { color: c.accent, fontSize: 17, fontWeight: "600" },
  disabled: { opacity: 0.4 },
  title: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, textAlign: "center", marginTop: 18, alignSelf: "stretch" },
  artist: { color: c.accent, fontSize: 17, textAlign: "center", marginTop: 3, alignSelf: "stretch" },
  copy: { color: c.muted, fontSize: 15, marginTop: 4, alignSelf: "stretch", textAlign: "center" },
  state: { minHeight: 140, alignItems: "center", justifyContent: "center", gap: 9 },
  stateTitle: { color: c.text, fontSize: 20, fontWeight: "600" },
  stateCopy: { color: c.muted, fontSize: 15, textAlign: "center" }
}); }
