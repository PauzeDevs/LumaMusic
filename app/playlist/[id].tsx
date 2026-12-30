import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { PageEntrance } from "../../components/PageEntrance";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useQuery } from "@tanstack/react-query";
import { Alert, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { TrackRow } from "../../components/TrackRow";
import { BackButton } from "../../components/BackButton";
import { goBackOr } from "../../components/navigation";
import { PlaylistRecommendations } from "../../components/PlaylistRecommendations";
import { Artwork } from "../../components/Artwork";
import { getYouTubeMusicPlaylistTracks } from "../../services/youtubeMusic";
import { useAudioEngine } from "../../providers/AudioPlayerProvider";
import { useLibraryStore } from "../../store/library";
import { usePlayerStore } from "../../store/player";
import { useTheme } from "../../theme/useTheme";
import type { MusicTrack } from "../../types/music";
import { resolveManagedUri, safeFileExtension, toRelativeManagedPath } from "../../services/localStorage";

export default function PlaylistScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const params = useLocalSearchParams<{ id: string; title?: string; artwork?: string }>();
  const id = String(params.id ?? "");
  const localPlaylist = useLibraryStore((state) => state.playlists.find((playlist) => playlist.id === id));
  const deletePlaylist = useLibraryStore((state) => state.deletePlaylist);
  const renamePlaylist = useLibraryStore((state) => state.renamePlaylist);
  const updatePlaylistDetails = useLibraryStore((state) => state.updatePlaylistDetails);
  const [renameVisible, setRenameVisible] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftCoverUri, setDraftCoverUri] = useState("");
  // A newly picked cover is only remembered here and copied into managed
  // storage on Save (to a unique relative path), so cancelling the edit
  // neither overwrites the saved cover nor orphans a copied file.
  const [pendingCover, setPendingCover] = useState<{ sourceUri: string; name: string } | null>(null);
  const { playTrack, toggleShuffle } = useAudioEngine();
  const isShuffled = usePlayerStore((state) => state.isShuffled);
  const createPlaylistWithTracks = useLibraryStore((state) => state.createPlaylistWithTracks);
  const [filter, setFilter] = useState("");
  const remoteTitle = String(params.title ?? "Playlist");
  const remoteArtwork = String(params.artwork ?? "");
  const remotePlaylist = !localPlaylist && Boolean(id);
  const remoteTracksQuery = useQuery({
    queryKey: ["youtubeMusic", "playlist", id],
    queryFn: () => getYouTubeMusicPlaylistTracks(id),
    enabled: remotePlaylist,
    staleTime: 5 * 60 * 1000
  });
  const remoteTracks = remoteTracksQuery.data ?? [];

  const startPlayback = (queue: MusicTrack[], first: MusicTrack) => {
    playTrack(first, queue).catch((error: unknown) => {
      Alert.alert("Couldn't start playlist", error instanceof Error ? error.message : "Please try again.");
    });
  };

  const playAll = () => {
    const tracks = localPlaylist?.tracks ?? remoteTracks;
    if (tracks.length === 0) return;
    startPlayback(tracks, tracks[0]);
  };

  const shufflePlay = () => {
    const tracks = localPlaylist?.tracks ?? remoteTracks;
    if (tracks.length === 0) return;
    if (!isShuffled) toggleShuffle();
    startPlayback(tracks, tracks[Math.floor(Math.random() * tracks.length)]);
  };

  const savedCopy = useLibraryStore((state) => state.playlists.find((playlist) =>
    playlist.name === remoteTitle &&
    playlist.tracks.length === remoteTracks.length &&
    remoteTracks.length > 0 &&
    playlist.tracks.every((track, index) => track.id === remoteTracks[index]?.id)
  ));
  const saveToLibrary = () => {
    if (localPlaylist || remoteTracks.length === 0 || savedCopy) return;
    createPlaylistWithTracks(remoteTitle, remoteTracks, remoteArtwork || undefined);
    Alert.alert("Saved to Library", `"${remoteTitle}" is now in your playlists.`);
  };


  const openEdit = () => {
    if (!localPlaylist) return;
    setDraftName(localPlaylist.name);
    setDraftDescription(localPlaylist.description ?? "");
    setDraftCoverUri(localPlaylist.coverUri ?? "");
    setPendingCover(null);
    setRenameVisible(true);
  };

  const chooseCover = async () => {
    if (!localPlaylist) return;
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ["image/*"], copyToCacheDirectory: true, multiple: false });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      if (typeof asset.size === "number" && asset.size > 25 * 1024 * 1024) {
        throw new Error("Choose an image smaller than 25 MB.");
      }
      if (!safeFileExtension(asset.name, "image")) throw new Error("That file type isn't a supported cover image.");
      // Only remember the pick; the file is copied on Save so cancelling the
      // edit never orphans a copied cover in managed storage.
      setPendingCover({ sourceUri: asset.uri, name: asset.name });
      setDraftCoverUri(asset.uri);
    } catch (error) {
      Alert.alert("Couldn't add cover", error instanceof Error ? error.message : "Please try another image.");
    }
  };

  const cancelEdit = () => {
    // Nothing was copied yet, so cancelling just forgets the pick.
    setPendingCover(null);
    setRenameVisible(false);
  };

  const deleteManagedCover = async (coverUri: string | undefined) => {
    if (!coverUri) return;
    const resolved = resolveManagedUri(coverUri, FileSystem.documentDirectory);
    if (resolved) await FileSystem.deleteAsync(resolved, { idempotent: true }).catch(() => undefined);
  };

  const saveEdit = async () => {
    const nextName = draftName.trim();
    if (!nextName || !localPlaylist) return;
    const playlistId = localPlaylist.id;
    const previousCover = localPlaylist.coverUri;
    try {
      let nextCover: string | undefined;
      if (pendingCover) {
        const directory = FileSystem.documentDirectory;
        if (!directory) throw new Error("LumaMusic could not access its permanent storage directory.");
        const folder = directory + "playlist-covers/";
        await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
        const extension = safeFileExtension(pendingCover.name, "image") || ".jpg";
        // Filename is derived from the playlist id + timestamp, never from
        // the picked file's name (path-traversal safe).
        const filename = encodeURIComponent(playlistId).replace(/%/g, "_") + "-" + Date.now().toString(36) + extension;
        await FileSystem.copyAsync({ from: pendingCover.sourceUri, to: folder + filename });
        nextCover = "playlist-covers/" + filename;
      } else if (draftCoverUri) {
        nextCover = toRelativeManagedPath(draftCoverUri) ?? previousCover;
      } else {
        nextCover = undefined;
      }
      renamePlaylist(playlistId, nextName);
      updatePlaylistDetails(playlistId, { description: draftDescription.trim(), coverUri: nextCover ?? "" });
      if (previousCover && previousCover !== nextCover) await deleteManagedCover(previousCover);
      setPendingCover(null);
      setRenameVisible(false);
    } catch (error) {
      Alert.alert("Couldn't save playlist", error instanceof Error ? error.message : "Please try again.");
    }
  };

  const confirmDelete = () => {
    if (!localPlaylist) return;
    Alert.alert("Delete playlist?", "This permanently removes the local playlist from this device.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => {
        const cover = localPlaylist.coverUri;
        deletePlaylist(localPlaylist.id);
        void deleteManagedCover(cover);
        goBackOr("/(tabs)/library");
      } }
    ]);
  };

  const tracks: MusicTrack[] = localPlaylist?.tracks ?? remoteTracks;
  const visibleTracks = filter.trim()
    ? tracks.filter((track) => `${track.title} ${track.artist}`.toLowerCase().includes(filter.trim().toLowerCase()))
    : tracks;
  const totalMinutes = Math.round(tracks.reduce((sum, track) => sum + (track.durationMs || 0), 0) / 60000);
  const durationLabel = totalMinutes >= 60
    ? `${Math.floor(totalMinutes / 60)} hr ${totalMinutes % 60} min`
    : totalMinutes > 0 ? `${totalMinutes} min` : "";
  const loading = remotePlaylist && remoteTracksQuery.isLoading;
  const failed = remotePlaylist && remoteTracksQuery.isError;

  const filtering = filter.trim().length > 0;
  const emptyContent = filtering && tracks.length > 0 ? (
    <View style={styles.empty}>
      <Ionicons name="search-outline" size={30} color={colors.subtle} />
      <Text style={styles.emptyTitle}>No matches in this playlist</Text>
      <Text style={styles.emptyCopy}>Nothing here matches “{filter.trim()}”.</Text>
      <Pressable style={styles.secondaryButton} onPress={() => setFilter("")} accessibilityRole="button" accessibilityLabel="Clear playlist search"><Text style={styles.secondaryText}>Clear search</Text></Pressable>
    </View>
  ) : localPlaylist ? (
    <View style={styles.empty}>
      <Ionicons name="add-circle-outline" size={30} color={colors.subtle} />
      <Text style={styles.emptyTitle}>Your playlist is empty</Text>
      <Text style={styles.emptyCopy}>Search for tracks, then tap the add icon beside a song to save it here.</Text>
      <Pressable style={styles.secondaryButton} onPress={() => router.navigate("/(tabs)/search")} accessibilityRole="button" accessibilityLabel="Find tracks in Search"><Text style={styles.secondaryText}>Find tracks</Text></Pressable>
    </View>
  ) : loading ? (
    <Text style={styles.emptyCopy}>Fetching playlist tracks…</Text>
  ) : failed ? (
    <View style={styles.empty}>
      <Ionicons name="cloud-offline-outline" size={30} color={colors.subtle} />
      <Text style={styles.emptyTitle}>Playlist unavailable</Text>
      <Text style={styles.emptyCopy}>The catalogue didn't return this playlist. Check your connection and try opening it again later.</Text>
    </View>
  ) : (
    <View style={styles.empty}>
      <Ionicons name="musical-notes-outline" size={30} color={colors.subtle} />
      <Text style={styles.emptyTitle}>No tracks found</Text>
      <Text style={styles.emptyCopy}>This playlist may be private, unavailable, or unsupported by the catalogue.</Text>
    </View>
  );

  return (
    <PageEntrance><SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <BackButton label="Back" fallback="/(tabs)/library" />
        {localPlaylist ? <View style={styles.headerActions}>
          <Pressable onPress={openEdit} style={styles.headerAction} accessibilityRole="button" accessibilityLabel="Edit playlist"><Ionicons name="pencil-outline" size={18} color={colors.muted} /></Pressable>
          <Pressable onPress={confirmDelete} style={styles.headerAction} accessibilityRole="button" accessibilityLabel="Delete playlist"><Ionicons name="trash-outline" size={18} color={colors.muted} /></Pressable>
        </View> : null}
      </View>
      <FlatList<MusicTrack>
        data={visibleTracks}
        keyExtractor={(track) => track.id}
        renderItem={({ item }) => <TrackRow track={item} index={tracks.indexOf(item)} showIndex queue={tracks} playlistId={localPlaylist?.id} />}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View>
            <View style={styles.hero}>
              {localPlaylist ? (localPlaylist.coverUri || localPlaylist.tracks[0]?.artwork ? <Artwork uri={localPlaylist.coverUri || localPlaylist.tracks[0]?.artwork} size={240} radius={12} /> : <View style={styles.artwork}><Ionicons name="musical-notes" size={72} color={colors.accent} /></View>)
                : remoteArtwork ? <Artwork uri={remoteArtwork} size={240} radius={12} />
                : <View style={styles.artwork}><Ionicons name="musical-notes" size={72} color={colors.accent} /></View>}
              <Text style={styles.title}>{localPlaylist?.name ?? remoteTitle}</Text>
              {localPlaylist?.description ? <Text style={styles.description}>{localPlaylist.description}</Text> : null}
              <Text style={styles.copy}>
                {loading ? "Loading tracks…"
                  : failed ? "Couldn't load this playlist right now."
                  : tracks.length + (tracks.length === 1 ? " song" : " songs") + (durationLabel ? " · " + durationLabel : "")}
              </Text>
              <View style={styles.heroActions}>
                <Pressable onPress={playAll} disabled={tracks.length === 0} style={[styles.playButton, tracks.length === 0 && styles.disabled]} accessibilityRole="button" accessibilityLabel="Play playlist">
                  <Ionicons name="play" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Play</Text>
                </Pressable>
                <Pressable onPress={shufflePlay} disabled={tracks.length === 0} style={[styles.playButton, tracks.length === 0 && styles.disabled]} accessibilityRole="button" accessibilityLabel="Shuffle playlist">
                  <Ionicons name="shuffle" size={20} color={colors.accent} /><Text style={styles.playButtonText}>Shuffle</Text>
                </Pressable>
              </View>
              {!localPlaylist && tracks.length > 0 ? (
                <Pressable onPress={saveToLibrary} disabled={Boolean(savedCopy)} style={[styles.saveButton, savedCopy && styles.disabled]} accessibilityRole="button" accessibilityLabel={savedCopy ? "Already in your library" : "Save playlist to library"} accessibilityState={{ disabled: Boolean(savedCopy), selected: Boolean(savedCopy) }}>
                  <Ionicons name={savedCopy ? "checkmark" : "add"} size={18} color={colors.accent} /><Text style={styles.saveText}>{savedCopy ? "In Library" : "Add to Library"}</Text>
                </Pressable>
              ) : null}
              {tracks.length > 8 ? (
                <View style={styles.filterBar}>
                  <Ionicons name="search" size={17} color={colors.muted} />
                  <TextInput value={filter} onChangeText={setFilter} placeholder="Search in playlist" accessibilityLabel="Search in playlist" placeholderTextColor={colors.subtle} style={styles.filterInput} returnKeyType="search" autoCorrect={false} />
                  {filter ? <Pressable onPress={() => setFilter("")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear playlist search"><Ionicons name="close-circle" size={18} color={colors.muted} /></Pressable> : null}
                </View>
              ) : null}
            </View>
            {localPlaylist ? <PlaylistRecommendations playlist={localPlaylist} /> : null}
            {!localPlaylist && loading ? null : !localPlaylist && failed ? null : tracks.length > 0 ? (
              <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Tracks</Text><Text style={styles.count}>{filtering ? `${visibleTracks.length} of ${tracks.length}` : tracks.length}</Text></View>
            ) : null}
          </View>
        }
        ListEmptyComponent={emptyContent}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        updateCellsBatchingPeriod={50}
        windowSize={7}
        removeClippedSubviews
        showsVerticalScrollIndicator={false}
      />
      <Modal visible={renameVisible} transparent animationType="fade" onRequestClose={cancelEdit}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={cancelEdit} accessibilityRole="button" accessibilityLabel="Close edit playlist" />
          <View style={styles.modalCard} accessibilityViewIsModal accessibilityLabel="Edit playlist">
            <Text style={styles.modalTitle}>Edit playlist</Text>
            
            <Pressable onPress={() => void chooseCover()} style={styles.coverPicker} accessibilityRole="button" accessibilityLabel={draftCoverUri ? "Change playlist cover" : "Add playlist cover"}>
              {draftCoverUri ? <Artwork uri={draftCoverUri} size={58} radius={12} /> : <View style={styles.coverPlaceholder}><Ionicons name="image-outline" size={22} color={colors.accent} /></View>}
              <View style={{ flex: 1 }}><Text style={styles.coverTitle}>{draftCoverUri ? "Change playlist cover" : "Add playlist cover"}</Text><Text style={styles.coverHint}>Choose an image from your device</Text></View>
              <Ionicons name="chevron-forward" size={17} color={colors.muted} />
            </Pressable>
            {draftCoverUri ? <Pressable onPress={() => { setDraftCoverUri(""); setPendingCover(null); }} style={styles.removeCover} accessibilityRole="button" accessibilityLabel="Remove custom cover"><Ionicons name="trash-outline" size={14} color={colors.danger} /><Text style={styles.removeCoverText}>Remove custom cover</Text></Pressable> : null}
            <TextInput value={draftName} onChangeText={setDraftName} placeholder="Playlist name" accessibilityLabel="Playlist name" placeholderTextColor={colors.subtle} maxLength={50} autoFocus style={styles.modalInput} />
            <TextInput value={draftDescription} onChangeText={(value) => setDraftDescription(value.slice(0, 100))} placeholder="Add a description (100 characters max)" accessibilityLabel="Playlist description" placeholderTextColor={colors.subtle} maxLength={100} multiline style={[styles.modalInput, styles.descriptionInput]} />
            <Text style={styles.characterCount}>{draftDescription.length}/100</Text>
            <View style={styles.modalActions}>
              <Pressable onPress={cancelEdit} style={styles.modalCancel} accessibilityRole="button" accessibilityLabel="Cancel editing"><Text style={styles.modalCancelText}>Cancel</Text></Pressable>
              <Pressable disabled={!draftName.trim()} accessibilityState={{ disabled: !draftName.trim() }} onPress={() => { void saveEdit(); }} style={[styles.modalSave, !draftName.trim() && styles.disabled]} accessibilityRole="button" accessibilityLabel="Save playlist"><Text style={styles.modalSaveText}>Save</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView></PageEntrance>
  );
}

const makeStyles = (colors: ReturnType<typeof useTheme>["colors"]) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 52, paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 10 },
  backText: { color: colors.accent, fontSize: 17 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 3 },
  headerAction: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.76)", justifyContent: "center", padding: 22 },
  modalCard: { backgroundColor: colors.surfaceElevated, borderRadius: 20, borderWidth: 1, borderColor: colors.border, padding: 18 },
  modalTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  modalInput: { color: colors.text, backgroundColor: colors.surface, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 13, fontSize: 17, marginTop: 15 },
  descriptionInput: { minHeight: 76, textAlignVertical: "top" },
  characterCount: { color: colors.subtle, fontSize: 9, textAlign: "right", marginTop: 5 },
  coverPicker: { flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background },
  coverPlaceholder: { width: 58, height: 58, borderRadius: 12, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  coverTitle: { color: colors.text, fontSize: 12, fontWeight: "800" },
  coverHint: { color: colors.muted, fontSize: 10, marginTop: 4 },
  removeCover: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 9 },
  removeCoverText: { color: colors.danger, fontSize: 10, fontWeight: "700" },
  modalActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, marginTop: 15 },
  modalCancel: { paddingHorizontal: 13, paddingVertical: 10 },
  modalCancelText: { color: colors.muted, fontSize: 11, fontWeight: "700" },
  modalSave: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 11, backgroundColor: colors.accent },
  modalSaveText: { color: colors.onAccent, fontSize: 11, fontWeight: "800" },
  content: { paddingHorizontal: 20, paddingBottom: 110 },
  hero: { alignItems: "center", paddingTop: 12, marginBottom: 22 },
  heroActions: { flexDirection: "row", alignSelf: "stretch", gap: 12, marginTop: 18 },
  playButton: { flex: 1, height: 46, borderRadius: 12, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  playButtonText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
  saveButton: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 16, paddingVertical: 6 },
  saveText: { color: colors.accent, fontSize: 15, fontWeight: "500" },
  filterBar: { alignSelf: "stretch", minHeight: 44, borderRadius: 12, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8, marginTop: 16 },
  filterInput: { flex: 1, color: colors.text, fontSize: 17, paddingVertical: 10 },
  artwork: { width: 240, height: 240, borderRadius: 12, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, textAlign: "center", marginTop: 18 },
  description: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: "center", marginTop: 6, maxWidth: 320 },
  copy: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: "center", marginTop: 4 },
  primaryButton: { minHeight: 43, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: colors.accent, paddingHorizontal: 19, borderRadius: 13, marginTop: 17 },
  disabled: { opacity: 0.4 },
  primaryText: { color: colors.onAccent, fontWeight: "800", fontSize: 11 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  count: { color: colors.muted, fontSize: 15 },
  empty: { alignItems: "center", padding: 28, marginTop: 12 },
  emptyTitle: { color: colors.text, fontSize: 20, fontWeight: "600", marginTop: 14 },
  emptyCopy: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: "center", marginTop: 6 },
  secondaryButton: { paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12, backgroundColor: colors.surface, marginTop: 18 },
  secondaryText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
  remoteNote: { color: colors.subtle, fontSize: 9, lineHeight: 15, textAlign: "center", marginTop: 15 }
});