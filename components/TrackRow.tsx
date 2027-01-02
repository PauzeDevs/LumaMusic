import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { prefetchTrackStream } from "../services/streamPrefetch";
import { Alert, Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { MusicTrack } from "../types/music";
import type { LocalPlaylist } from "../store/library";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";
import { usePreferencesStore } from "../store/preferences";
import { Artwork } from "./Artwork";
import { usePlayerStore } from "../store/player";
import { useLibraryStore } from "../store/library";
import { LIMITS } from "../store/validation";
import { useAudioEngine } from "../providers/AudioPlayerProvider";

type Props = { track: MusicTrack; index?: number; showIndex?: boolean; queue?: MusicTrack[]; playlistId?: string };

/**
 * Memoized row for virtualized lists. It subscribes only to booleans about
 * itself (current / liked) instead of whole store slices, and reads the
 * playlist list on demand when the picker opens, so unrelated library or
 * playback changes do not re-render every row. No entrance animation: rows
 * recycle while scrolling and re-animating them caused flicker.
 */
export const TrackRow = memo(function TrackRow({ track, index, showIndex = false, queue, playlistId }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [pickerPlaylists, setPickerPlaylists] = useState<LocalPlaylist[] | null>(null);
  const compactRows = usePreferencesStore((state) => state.compactRows);
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const pressScale = useRef(new Animated.Value(1)).current;
  const isCurrent = usePlayerStore((state) => state.currentTrack?.id === track.id);
  const isLiked = useLibraryStore((state) => state.likedTracks.some((item) => item.id === track.id));
  const toggleLike = useLibraryStore((state) => state.toggleLike);
  const addTrackToPlaylist = useLibraryStore((state) => state.addTrackToPlaylist);
  const removeTrackFromPlaylist = useLibraryStore((state) => state.removeTrackFromPlaylist);
  const { playTrack } = useAudioEngine();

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
    const playlists = useLibraryStore.getState().playlists;
    if (playlists.length === 0) {
      Alert.alert("No playlists yet", "Create a playlist in Your Library first.");
      return;
    }
    setPickerPlaylists(playlists);
  };

  const closePicker = () => setPickerPlaylists(null);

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
        <Pressable hitSlop={10} style={styles.more} onPress={handleCollectionAction} accessibilityRole="button" accessibilityLabel={playlistId ? `Remove ${track.title} from playlist` : `Add ${track.title} to playlist`}>
          <Ionicons name={playlistId ? "remove-circle-outline" : "add-circle-outline"} size={20} color={colors.muted} />
        </Pressable>
        <Pressable hitSlop={10} style={styles.more} onPress={() => {
          if (toggleLike(track) === "full") {
            Alert.alert("Liked Songs is full", `You have ${LIMITS.likedTracks.toLocaleString()} liked songs, the most LumaMusic stores. Unlike a song to make room — nothing was removed.`);
          }
        }} accessibilityRole="button" accessibilityLabel={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`} accessibilityState={{ selected: isLiked }}>
          <Ionicons name={isLiked ? "heart" : "heart-outline"} size={19} color={isLiked ? colors.accent : colors.muted} />
        </Pressable>
        <Modal visible={pickerPlaylists !== null} transparent animationType="fade" onRequestClose={closePicker}>
          <View style={styles.modalBackdrop}>
            <Pressable style={StyleSheet.absoluteFill} onPress={closePicker} accessibilityRole="button" accessibilityLabel="Close playlist picker" />
            <View style={styles.modalCard} accessibilityViewIsModal accessibilityLabel="Add to playlist">
              <Text style={styles.modalTitle} accessibilityRole="header">Add to playlist</Text>
              <Text numberOfLines={1} style={styles.modalSubtitle}>{track.title}</Text>
              <ScrollView style={styles.playlistOptions} keyboardShouldPersistTaps="handled">
                {(pickerPlaylists ?? []).map((playlist) => {
                  const alreadyAdded = playlist.tracks.some((item) => item.id === track.id);
                  const playlistFull = !alreadyAdded && playlist.tracks.length >= LIMITS.tracksPerPlaylist;
                  return (
                    <Pressable
                      key={playlist.id}
                      style={[styles.playlistOption, (alreadyAdded || playlistFull) && styles.playlistOptionAdded]}
                      disabled={alreadyAdded || playlistFull}
                      accessibilityRole="button"
                      accessibilityLabel={alreadyAdded ? `${playlist.name}, already contains this track` : playlistFull ? `${playlist.name}, full` : `Add to ${playlist.name}`}
                      accessibilityState={{ disabled: alreadyAdded || playlistFull, selected: alreadyAdded }}
                      onPress={() => {
                        const result = addTrackToPlaylist(playlist.id, track);
                        if (result === "full") {
                          Alert.alert("Playlist is full", `"${playlist.name}" already has ${LIMITS.tracksPerPlaylist.toLocaleString()} tracks, the most a playlist holds. The song was not added.`);
                          return;
                        }
                        closePicker();
                      }}
                    >
                      <Ionicons name="albums-outline" size={18} color={colors.accent} />
                      <View style={styles.playlistCopy}>
                        <Text numberOfLines={1} style={styles.playlistName}>{playlist.name}</Text>
                        <Text style={styles.playlistCount}>{alreadyAdded ? "Already in this playlist" : playlistFull ? `Full · ${playlist.tracks.length.toLocaleString()} tracks` : `${playlist.tracks.length} tracks`}</Text>
                      </View>
                      <Ionicons name={alreadyAdded ? "checkmark" : "add"} size={18} color={alreadyAdded ? colors.accent : colors.muted} />
                    </Pressable>
                  );
                })}
              </ScrollView>
              <Pressable style={styles.modalClose} onPress={closePicker} accessibilityRole="button" accessibilityLabel="Cancel">
                <Text style={styles.modalCloseText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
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
  more: { padding: 7, minWidth: 36, minHeight: 44, alignItems: "center", justifyContent: "center" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.76)", justifyContent: "center", padding: 22 },
  modalCard: { maxHeight: "75%", backgroundColor: colors.surfaceElevated, borderRadius: 22, borderWidth: 1, borderColor: colors.border, padding: 18 },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: "800" },
  modalSubtitle: { color: colors.muted, fontSize: 11, marginTop: 5, marginBottom: 14 },
  playlistOptions: { flexGrow: 0 },
  playlistOption: { flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 12, minHeight: 52, borderTopWidth: 1, borderTopColor: colors.border },
  playlistOptionAdded: { opacity: 0.6 },
  playlistCopy: { flex: 1 },
  playlistName: { color: colors.text, fontSize: 12, fontWeight: "700" },
  playlistCount: { color: colors.subtle, fontSize: 10, marginTop: 3 },
  modalClose: { alignSelf: "flex-end", paddingHorizontal: 14, paddingVertical: 10, marginTop: 8 },
  modalCloseText: { color: colors.muted, fontSize: 11, fontWeight: "700" }
}); }
