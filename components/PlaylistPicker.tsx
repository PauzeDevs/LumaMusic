import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { MusicTrack } from "../types/music";
import { useLibraryStore, type LocalPlaylist } from "../store/library";
import { LIMITS } from "../store/validation";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";

type OpenPicker = (track: MusicTrack) => void;
const PlaylistPickerContext = createContext<OpenPicker>(() => undefined);

/** Open the one shared "Add to playlist" picker for a track. */
export function usePlaylistPicker(): OpenPicker {
  return useContext(PlaylistPickerContext);
}

/**
 * One playlist picker for the whole app. Every TrackRow used to mount its
 * own Modal (hundreds in a long list, each subscribing and laying out);
 * rows now just call the shared opener and a single Modal renders.
 */
export function PlaylistPickerProvider({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [target, setTarget] = useState<{ track: MusicTrack; playlists: LocalPlaylist[] } | null>(null);
  const addTrackToPlaylist = useLibraryStore((state) => state.addTrackToPlaylist);

  const open = useCallback<OpenPicker>((track) => {
    // Read on demand so rows never subscribe to the playlist list.
    const playlists = useLibraryStore.getState().playlists;
    if (playlists.length === 0) {
      Alert.alert("No playlists yet", "Create a playlist in Your Library first.");
      return;
    }
    setTarget({ track, playlists });
  }, []);
  const close = useCallback(() => setTarget(null), []);

  return (
    <PlaylistPickerContext.Provider value={open}>
      {children}
      <Modal visible={target !== null} transparent animationType="fade" onRequestClose={close}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel="Close playlist picker" />
          <View style={styles.modalCard} accessibilityViewIsModal accessibilityLabel="Add to playlist">
            <Text style={styles.modalTitle} accessibilityRole="header">Add to playlist</Text>
            <Text numberOfLines={1} style={styles.modalSubtitle}>{target?.track.title}</Text>
            <ScrollView style={styles.playlistOptions} keyboardShouldPersistTaps="handled">
              {(target?.playlists ?? []).map((playlist) => {
                const track = target!.track;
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
                      close();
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
            <Pressable style={styles.modalClose} onPress={close} accessibilityRole="button" accessibilityLabel="Cancel">
              <Text style={styles.modalCloseText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </PlaylistPickerContext.Provider>
  );
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.76)", justifyContent: "center", padding: 22 },
  modalCard: { maxHeight: "75%", backgroundColor: colors.surfaceElevated, borderRadius: 22, borderWidth: 1, borderColor: colors.border, padding: 18 },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: "800" },
  modalSubtitle: { color: colors.muted, fontSize: 13, marginTop: 5, marginBottom: 14 },
  playlistOptions: { flexGrow: 0 },
  playlistOption: { flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 12, minHeight: 52, borderTopWidth: 1, borderTopColor: colors.border },
  playlistOptionAdded: { opacity: 0.6 },
  playlistCopy: { flex: 1 },
  playlistName: { color: colors.text, fontSize: 15, fontWeight: "600" },
  playlistCount: { color: colors.muted, fontSize: 13, marginTop: 3 },
  modalClose: { alignSelf: "flex-end", paddingHorizontal: 14, minHeight: 48, justifyContent: "center", marginTop: 8 },
  modalCloseText: { color: colors.muted, fontSize: 15, fontWeight: "600" }
}); }
