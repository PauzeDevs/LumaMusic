import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { memo, useEffect, useMemo, useRef } from "react";
import { prefetchTrackStream } from "../services/streamPrefetch";
import { Alert, Animated, Pressable, StyleSheet, Text, View } from "react-native";
import type { MusicTrack } from "../types/music";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";
import { usePreferencesStore } from "../store/preferences";
import { Artwork } from "./Artwork";
import { usePlayerStore } from "../store/player";
import { useLibraryStore } from "../store/library";
import { LIMITS } from "../store/validation";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { isLikedId } from "../services/likedSet";
import { usePlaylistPicker } from "./PlaylistPicker";

type Props = { track: MusicTrack; index?: number; showIndex?: boolean; queue?: MusicTrack[]; playlistId?: string };

/**
 * Memoized row for virtualized lists. It subscribes only to booleans about
 * itself (current / liked, via a shared liked-id Set) instead of whole
 * store slices, and opens the one shared playlist picker, so unrelated
 * library or playback changes do not re-render every row and no Modal is
 * mounted per row. No entrance animation: rows recycle while scrolling
 * and re-animating them caused flicker.
 */
export const TrackRow = memo(function TrackRow({ track, index, showIndex = false, queue, playlistId }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const compactRows = usePreferencesStore((state) => state.compactRows);
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const pressScale = useRef(new Animated.Value(1)).current;
  const isCurrent = usePlayerStore((state) => state.currentTrack?.id === track.id);
  const isLiked = useLibraryStore((state) => isLikedId(state.likedTracks, track.id));
  const toggleLike = useLibraryStore((state) => state.toggleLike);
  const removeTrackFromPlaylist = useLibraryStore((state) => state.removeTrackFromPlaylist);
  const { playTrack } = useAudioEngine();
  const openPlaylistPicker = usePlaylistPicker();

  // Likely-tap prefetch: top visible rows resolve their stream URL ahead
  // of the tap (bounded queue/concurrency, off under Data Saver), so the
  // tap itself skips extraction and starts from cache.
  useEffect(() => {
    if (index !== undefined && index < 6) prefetchTrackStream(track, 1);
  }, [track, index]);

  const animatePress = (pressed: boolean) => {
    if (motionStyle === "off") return;
    Animated.spring(pressScale, { toValue: pressed ? 0.985 : 1, damping: 18, stiffness: 360, useNativeDriver: true }).start();
  };

  const handlePlay = () => {
    // Pass the row's position so a long queue (liked/playlists past the
    // 500-track queue cap) windows around this track instead of playing
    // it ahead of track #1 with the wrong Next context.
    playTrack(track, queue ?? [track], queue ? index : 0).catch((error: unknown) => {
      Alert.alert("Couldn't open this track", error instanceof Error ? error.message : "Please try again.");
    });
  };

  const handleCollectionAction = () => {
    if (playlistId) {
      Alert.alert("Remove from playlist?", "This only removes the track from this local playlist.", [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => removeTrackFromPlaylist(playlistId, track.id, index) }
      ]);
      return;
    }
    openPlaylistPicker(track);
  };

  return (
    <Animated.View style={{ transform: [{ scale: pressScale }] }}>
      <View style={[styles.row, compactRows && styles.compactRow]}>
        {showIndex ? <Text style={[styles.index, isCurrent && { color: colors.accent }]}>{String((index ?? 0) + 1).padStart(2, "0")}</Text> : null}
        <Pressable
          onPress={handlePlay}
          onPressIn={() => { animatePress(true); prefetchTrackStream(track, 10); }}
          onPressOut={() => animatePress(false)}
          style={styles.main}
          accessibilityRole="button"
          accessibilityLabel={`Play ${track.title} by ${track.artist}${isCurrent ? ", currently playing" : ""}`}
          accessibilityState={{ selected: isCurrent }}
        >
          <Artwork uri={track.artwork} size={48} radius={6} />
          <View style={styles.copy}>
            <Text numberOfLines={1} style={[styles.title, isCurrent && styles.active]}>{track.title}</Text>
            <Text numberOfLines={1} style={styles.artist}>{track.artist}</Text>
          </View>
        </Pressable>
        <Pressable hitSlop={2} style={styles.more} onPress={handleCollectionAction} accessibilityRole="button" accessibilityLabel={playlistId ? `Remove ${track.title} from playlist` : `Add ${track.title} to playlist`}>
          <Ionicons name={playlistId ? "remove-circle-outline" : "add-circle-outline"} size={20} color={colors.muted} />
        </Pressable>
        <Pressable hitSlop={2} style={styles.more} onPress={() => {
          if (toggleLike(track) === "full") {
            Alert.alert("Liked Songs is full", `You have ${LIMITS.likedTracks.toLocaleString()} liked songs, the most LumaMusic stores. Unlike a song to make room — nothing was removed.`);
          }
        }} accessibilityRole="button" accessibilityLabel={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`} accessibilityState={{ selected: isLiked }}>
          <Ionicons name={isLiked ? "heart" : "heart-outline"} size={19} color={isLiked ? colors.accent : colors.muted} />
        </Pressable>
      </View>
    </Animated.View>
  );
});

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  compactRow: { paddingVertical: 5 },
  main: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0, minHeight: 48 },
  index: { width: 22, color: colors.muted, fontSize: 15, fontWeight: "400" },
  copy: { flex: 1, gap: 1, minWidth: 0 },
  title: { color: colors.text, fontSize: 16, fontWeight: "400" },
  artist: { color: colors.muted, fontSize: 13 },
  active: { color: colors.accent },
  more: { padding: 7, minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
}); }
