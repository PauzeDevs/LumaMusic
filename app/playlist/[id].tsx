import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { PageEntrance } from "../../components/PageEntrance";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useQuery } from "@tanstack/react-query";
import { Alert, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { TrackRow } from "../../components/TrackRow";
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

  const saveToLibrary = () => {
    if (localPlaylist || remoteTracks.length === 0) return;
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
        router.back();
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

  const emptyContent = localPlaylist ? (
    <View style={makeStyles(colors).empty}>
      <Ionicons name="add-circle-outline" size={30} color={colors.subtle} />
      <Text style={makeStyles(colors).emptyTitle}>Your playlist is empty</Text>
      <Text style={makeStyles(colors).emptyCopy}>Search for tracks, then tap the add icon beside a song to save it here.</Text>
      <Pressable style={makeStyles(colors).secondaryButton} onPress={() => router.push("/(tabs)/search")}><Text style={makeStyles(colors).secondaryText}>Find tracks</Text></Pressable>
    </View>
  ) : loading ? (
    <Text style={makeStyles(colors).emptyCopy}>Fetching playlist tracks…</Text>
  ) : failed ? (
    <View style={makeStyles(colors).empty}>
      <Ionicons name="cloud-offline-outline" size={30} color={colors.subtle} />
      <Text style={makeStyles(colors).emptyTitle}>Playlist unavailable</Text>
      <Text style={makeStyles(colors).emptyCopy}>The catalogue didn't return this playlist. Check your connection and try opening it again later.</Text>
    </View>
  ) : (
    <View style={makeStyles(colors).empty}>
      <Ionicons name="musical-notes-outline" size={30} color={colors.subtle} />
      <Text style={makeStyles(colors).emptyTitle}>No tracks found</Text>
      <Text style={makeStyles(colors).emptyCopy}>This playlist may be private, unavailable, or unsupported by the catalogue.</Text>
    </View>
  );

  return (
    <PageEntrance><SafeAreaView style={makeStyles(colors).safe} edges={["top", "bottom"]}>
      <View style={makeStyles(colors).header}>
        <Pressable onPress={() => router.back()} style={makeStyles(colors).back}><Ionicons name="chevron-back" size={24} color={colors.accent} /><Text style={makeStyles(colors).backText}>Library</Text></Pressable>
        {localPlaylist ? <View style={makeStyles(colors).headerActions}>
          <Pressable onPress={openEdit} style={makeStyles(colors).headerAction}><Ionicons name="pencil-outline" size={18} color={colors.muted} /></Pressable>
          <Pressable onPress={confirmDelete} style={makeStyles(colors).headerAction}><Ionicons name="trash-outline" size={18} color={colors.muted} /></Pressable>
        </View> : null}
      </View>
      <FlatList<MusicTrack>
        data={visibleTracks}
        keyExtractor={(track) => track.id}
        renderItem={({ item, index }) => <TrackRow track={item} index={index} showIndex queue={visibleTracks} playlistId={localPlaylist?.id} />}
        contentContainerStyle={makeStyles(colors).content}
        ListHeaderComponent={
          <View>
            <View style={makeStyles(colors).hero}>
              {localPlaylist ? (localPlaylist.coverUri || localPlaylist.tracks[0]?.artwork ? <Artwork uri={localPlaylist.coverUri || localPlaylist.tracks[0]?.artwork} size={240} radius={12} /> : <View style={makeStyles(colors).artwork}><Ionicons name="musical-notes" size={72} color={colors.accent} /></View>)
                : remoteArtwork ? <Artwork uri={remoteArtwork} size={240} radius={12} />
                : <View style={makeStyles(colors).artwork}><Ionicons name="musical-notes" size={72} color={colors.accent} /></View>}
              <Text style={makeStyles(colors).title}>{localPlaylist?.name ?? remoteTitle}</Text>
              {localPlaylist?.description ? <Text style={makeStyles(colors).description}>{localPlaylist.description}</Text> : null}
              <Text style={makeStyles(colors).copy}>
                {loading ? "Loading tracks…"
                  : failed ? "Couldn't load this playlist right now."
                  : tracks.length + (tracks.length === 1 ? " song" : " songs") + (durationLabel ? " · " + durationLabel : "")}
              </Text>
              <View style={makeStyles(colors).heroActions}>
                <Pressable onPress={playAll} disabled={tracks.length === 0} style={[makeStyles(colors).playButton, tracks.length === 0 && makeStyles(colors).disabled]} accessibilityRole="button" accessibilityLabel="Play playlist">
                  <Ionicons name="play" size={20} color={colors.accent} /><Text style={makeStyles(colors).playButtonText}>Play</Text>
                </Pressable>
                <Pressable onPress={shufflePlay} disabled={tracks.length === 0} style={[makeStyles(colors).playButton, tracks.length === 0 && makeStyles(colors).disabled]} accessibilityRole="button" accessibilityLabel="Shuffle playlist">
                  <Ionicons name="shuffle" size={20} color={colors.accent} /><Text style={makeStyles(colors).playButtonText}>Shuffle</Text>
                </Pressable>
              </View>
              {!localPlaylist && tracks.length > 0 ? (
                <Pressable onPress={saveToLibrary} style={makeStyles(colors).saveButton} accessibilityRole="button" accessibilityLabel="Save playlist to library">
                  <Ionicons name="add" size={18} color={colors.accent} /><Text style={makeStyles(colors).saveText}>Add to Library</Text>
                </Pressable>
              ) : null}
              {tracks.length > 8 ? (
                <View style={makeStyles(colors).filterBar}>
                  <Ionicons name="search" size={17} color={colors.muted} />
                  <TextInput value={filter} onChangeText={setFilter} placeholder="Search in playlist" placeholderTextColor={colors.subtle} style={makeStyles(colors).filterInput} returnKeyType="search" autoCorrect={false} />
                  {filter ? <Pressable onPress={() => setFilter("")} hitSlop={10}><Ionicons name="close-circle" size={18} color={colors.muted} /></Pressable> : null}
                </View>
              ) : null}
            </View>
            {localPlaylist ? <PlaylistRecommendations playlist={localPlaylist} /> : null}
            {!localPlaylist && loading ? null : !localPlaylist && failed ? null : tracks.length > 0 ? (
              <View style={makeStyles(colors).sectionHeader}><Text style={makeStyles(colors).sectionTitle}>Tracks</Text><Text style={makeStyles(colors).count}>{tracks.length}</Text></View>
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
      <Modal visible={renameVisible} transparent animationType="fade" onRequestClose={() => setRenameVisible(false)}>
        <View style={makeStyles(colors).modalBackdrop}>
          <View style={makeStyles(colors).modalCard}>
            <Text style={makeStyles(colors).modalTitle}>Edit playlist</Text>
            
            <Pressable onPress={() => void chooseCover()} style={makeStyles(colors).coverPicker}>
              {draftCoverUri ? <Artwork uri={draftCoverUri} size={58} radius={12} /> : <View style={makeStyles(colors).coverPlaceholder}><Ionicons name="image-outline" size={22} color={colors.accent} /></View>}
              <View style={{ flex: 1 }}><Text style={makeStyles(colors).coverTitle}>{draftCoverUri ? "Change playlist cover" : "Add playlist cover"}</Text><Text style={makeStyles(colors).coverHint}>Choose an image from your device</Text></View>
              <Ionicons name="chevron-forward" size={17} color={colors.muted} />
            </Pressable>
            {draftCoverUri ? <Pressable onPress={() => { setDraftCoverUri(""); setPendingCover(null); }} style={makeStyles(colors).removeCover}><Ionicons name="trash-outline" size={14} color={colors.danger} /><Text style={makeStyles(colors).removeCoverText}>Remove custom cover</Text></Pressable> : null}
            <TextInput value={draftName} onChangeText={setDraftName} placeholder="Playlist name" placeholderTextColor={colors.subtle} maxLength={50} autoFocus style={makeStyles(colors).modalInput} />
            <TextInput value={draftDescription} onChangeText={(value) => setDraftDescription(value.slice(0, 100))} placeholder="Add a description (100 characters max)" placeholderTextColor={colors.subtle} maxLength={100} multiline style={[makeStyles(colors).modalInput, makeStyles(colors).descriptionInput]} />
            <Text style={makeStyles(colors).characterCount}>{draftDescription.length}/100</Text>
            <View style={makeStyles(colors).modalActions}>
              <Pressable onPress={() => setRenameVisible(false)} style={makeStyles(colors).modalCancel}><Text style={makeStyles(colors).modalCancelText}>Cancel</Text></Pressable>
              <Pressable onPress={() => { void saveEdit(); }} style={makeStyles(colors).modalSave}><Text style={makeStyles(colors).modalSaveText}>Save</Text></Pressable>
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
  modalSaveText: { color: "#17111F", fontSize: 11, fontWeight: "800" },
  content: { paddingHorizontal: 20, paddingBottom: 35 },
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
  primaryText: { color: "#17111F", fontWeight: "800", fontSize: 11 },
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