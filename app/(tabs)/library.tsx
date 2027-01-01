import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { getDataGeneration, isCurrentDataGeneration } from "../../services/dataGeneration";
import { Alert, Animated, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View, RefreshControl, ScrollView } from "react-native";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { PlaylistStack } from "../../components/PlaylistStack";
import { pushOnce } from "../../components/navigation";
import { SectionHeading } from "../../components/SectionHeading";
import { ScreenHeader } from "../../components/ScreenHeader";
import { TrackRow } from "../../components/TrackRow";
import { ScrollReveal } from "../../components/ScrollReveal";
import { getFeaturedPlaylists } from "../../services/youtubeMusic";
import type { ThemePalette } from "../../theme/colors";
import { useTheme } from "../../theme/useTheme";
import { SiriRefreshOverlay, useSiriRefresh } from "../../components/SiriRefresh";
import { useLibraryStore } from "../../store/library";
import { LIMITS } from "../../store/validation";
import { safeFileExtension } from "../../services/localStorage";
import { isSurfaceVisibleTrack } from "../../services/artistBackfill";
import { isCreditableArtistName } from "../../services/artistCredits";
import { useBottomContentPadding } from "../../components/bottomChrome";

export default function LibraryScreen() {
  const { colors } = useTheme();
  const bottomPadding = useBottomContentPadding(true);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const scrollY = useRef(new Animated.Value(0)).current;
  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const localTracks = useLibraryStore((s) => s.localTracks);
  const addLocalTracks = useLibraryStore((s) => s.addLocalTracks);
  const localPlaylists = useLibraryStore((s) => s.playlists);
  const favouriteArtists = useLibraryStore((s) => s.favouriteArtists);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const [createVisible, setCreateVisible] = useState(false);
  const [playlistName, setPlaylistName] = useState("");
  const importingRef = useRef(false);
  const importLocalAudio = async () => {
    // Double-tap guard: two concurrent imports raced the duplicate check
    // and copied the same files twice.
    if (importingRef.current) return;
    importingRef.current = true;
    const generation = getDataGeneration();
    const copiedDestinations: string[] = [];
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "audio/*",
        multiple: true,
        copyToCacheDirectory: true
      });
      if (result.canceled) return;
      if (result.assets.length > 50) throw new Error("Import at most 50 files at a time.");
      const documentDirectory = FileSystem.documentDirectory;
      if (!documentDirectory) throw new Error("LumaMusic could not access its permanent storage directory.");
      const musicDirectory = documentDirectory + "music/";
      await FileSystem.makeDirectoryAsync(musicDirectory, { intermediates: true });
      const existingLocal = useLibraryStore.getState().localTracks;
      const knownIds = new Set(existingLocal.map((track) => track.id));
      // Never copy files the library has no room for: copied-but-unlisted
      // audio would sit orphaned in managed storage.
      const room = Math.max(0, LIMITS.localTracks - existingLocal.length);
      const tracks = [];
      const copiedByTrackId = new Map<string, string>();
      let duplicates = 0;
      let skippedFull = 0;
      for (const asset of result.assets) {
        if (typeof asset.size === "number" && asset.size > 1024 * 1024 * 1024) {
          throw new Error(`"${asset.name}" is larger than 1 GB and was not imported.`);
        }
        // Extension comes from a picker-supplied filename: allow-list only,
        // so a name like "x./../../evil" can never traverse out of music/.
        const extension = safeFileExtension(asset.name, "audio");
        if (!extension) throw new Error(`"${asset.name}" is not a supported audio file type.`);
        const baseName = asset.name.replace(/\.[^.]+$/, "").slice(0, 300) || "Imported audio";
        // Use content identity, not filename metadata, to avoid overwriting
        // different audio files that happen to share a name, size and date.
        const sourceInfo = await FileSystem.getInfoAsync(asset.uri, { md5: true });
        if (!sourceInfo.exists || !("md5" in sourceInfo) || !sourceInfo.md5 || !/^[a-f0-9]{32}$/i.test(sourceInfo.md5)) {
          throw new Error("LumaMusic could not verify this audio file before importing it.");
        }
        const stableName = sourceInfo.md5.toLowerCase() + extension;
        const id = "local:" + stableName;
        if (knownIds.has(id)) { duplicates += 1; continue; }
        if (tracks.length >= room) { skippedFull += 1; continue; }
        knownIds.add(id);
        const destinationUri = musicDirectory + stableName;
        const existing = await FileSystem.getInfoAsync(destinationUri);
        if (!existing.exists) {
          await FileSystem.copyAsync({ from: asset.uri, to: destinationUri });
          copiedDestinations.push(destinationUri);
          copiedByTrackId.set(id, destinationUri);
        }
        tracks.push({
          id,
          title: baseName,
          artist: "On this device",
          artwork: "",
          durationMs: 0,
          source: "local" as const,
          // Relative managed path: absolute container URIs break when the
          // app container path changes (reinstall/restore).
          localUri: "music/" + stableName,
          isStreamable: true
        });
      }
      // Cleared while files were copying: do not resurrect the import
      // (or its copies) into the just-cleared library.
      if (!isCurrentDataGeneration(generation)) {
        await Promise.all(copiedDestinations.map((uri) =>
          FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined)
        ));
        return;
      }
      const inserted = addLocalTracks(tracks);
      if (inserted < tracks.length) {
        // The library filled up between picking and inserting: remove the
        // copies made for tracks that did not land instead of orphaning them.
        const orphaned = tracks.slice(inserted)
          .map((track) => copiedByTrackId.get(track.id))
          .filter((uri): uri is string => Boolean(uri));
        await Promise.all(orphaned.map((uri) =>
          FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined)
        ));
        skippedFull += tracks.length - inserted;
      }
      const skippedNote =
        (duplicates ? ` ${duplicates} duplicate${duplicates === 1 ? " was" : "s were"} skipped.` : "") +
        (skippedFull ? ` ${skippedFull} file${skippedFull === 1 ? " was" : "s were"} not imported because your local library is full (${LIMITS.localTracks.toLocaleString()} tracks).` : "");
      if (inserted === 0 && skippedFull > 0) {
        Alert.alert("Local library is full", `Your local library already holds ${LIMITS.localTracks.toLocaleString()} tracks, the most LumaMusic stores. Nothing was imported.` + (duplicates ? ` ${duplicates} duplicate${duplicates === 1 ? " was" : "s were"} skipped.` : ""));
      } else {
        Alert.alert(
          "Audio imported",
          inserted + (inserted === 1 ? " file is" : " files are") + " ready in your local library." + skippedNote
        );
      }
    } catch (error) {
      // Roll back files copied for a batch that ultimately failed, so a
      // failed import never leaves orphaned audio eating storage.
      await Promise.all(copiedDestinations.map((uri) =>
        FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined)
      ));
      Alert.alert("Import failed", error instanceof Error ? error.message : "Could not import those audio files.");
    } finally {
      importingRef.current = false;
    }
  };
  const { data: playlists = [], isLoading: playlistsLoading, error: playlistsError, refetch: refetchPlaylists } = useQuery({
    queryKey: ["youtubeMusic", "library-discovery-playlists", 6],
    queryFn: () => getFeaturedPlaylists(6)
  });
  const refreshLibrary = useCallback(async () => { await refetchPlaylists(); }, [refetchPlaylists]);
  const { refreshing, onRefresh, assistantVisible } = useSiriRefresh(refreshLibrary);
  type LibraryItem = { kind: "content"; id: string; content: ReactNode } | { kind: "track"; id: string; track: (typeof likedTracks)[number]; index: number; queue: typeof likedTracks };
  const listItems = useMemo<LibraryItem[]>(() => {
    // Quarantined placeholder-credit rows stay stored, hidden here.
    const visibleLiked = likedTracks.filter(isSurfaceVisibleTrack);
    const visibleRecent = recentTracks.filter(isSurfaceVisibleTrack);
    const visibleFavourites = favouriteArtists.filter((artist) => !artist.name || isCreditableArtistName(artist.name));
    const items: LibraryItem[] = [];
    const categories = [
      { icon: "add-circle-outline", label: "New Playlist", count: localPlaylists.length, onPress: () => setCreateVisible(true) },
      { icon: "heart", label: "Liked Songs", count: visibleLiked.length, onPress: () => router.navigate("/liked") },
      { icon: "download-outline", label: "Import Local Music", count: localTracks.length, onPress: () => void importLocalAudio() },
      { icon: "swap-horizontal", label: "Import Playlist", count: undefined, onPress: () => router.navigate("/import-playlist") },
      { icon: "folder-outline", label: "Manage Storage", count: undefined, onPress: () => router.navigate("/storage") }
    ] as const;
    items.push({ kind: "content", id: "categories", content: <View style={styles.categories}>
      {categories.map((category, index) => (
        <Pressable key={category.label} onPress={category.onPress} style={[styles.categoryRow, index === categories.length - 1 && styles.categoryLast]} accessibilityRole="button" accessibilityLabel={category.count !== undefined ? `${category.label}, ${category.count}` : category.label}>
          <Ionicons name={category.icon as never} size={24} color={colors.accent} style={styles.categoryIcon} />
          <Text style={styles.categoryLabel}>{category.label}</Text>
          {category.count !== undefined ? <Text style={styles.categoryCount}>{category.count}</Text> : null}
          <Ionicons name="chevron-forward" size={16} color={colors.subtle} />
        </Pressable>
      ))}
    </View> });
    if (localTracks.length) {
      items.push({ kind: "content", id: "local-heading", content: <View style={styles.section}><SectionHeading title="Local audio" action="Add files" onPress={() => void importLocalAudio()} /></View> });
      localTracks.forEach((track, index) => items.push({ kind: "track", id: "local:" + track.id, track, index, queue: localTracks as typeof likedTracks }));
    }
    items.push({ kind: "content", id: "playlists", content: <View style={styles.section}><SectionHeading title="Your playlists" action="Create" onPress={() => setCreateVisible(true)} /><PlaylistStack items={localPlaylists.map((playlist) => ({ id: playlist.id, title: playlist.name, subtitle: playlist.tracks.filter(isSurfaceVisibleTrack).length + " tracks · On this device", artwork: playlist.coverUri || playlist.tracks.find(isSurfaceVisibleTrack)?.artwork, onPress: () => pushOnce({ pathname: "/playlist/[id]", params: { id: playlist.id, title: playlist.name } }) }))} emptyText="Build your own collections. They stay on this device." /></View> });
    if (visibleFavourites.length) {
      items.push({ kind: "content", id: "favourite-artists", content: <View style={styles.section}><SectionHeading title="Favourite artists" /><PlaylistStack items={visibleFavourites.map((artist) => ({ id: artist.id, title: artist.name || "Favourite artist", subtitle: "Favourite artist", artwork: artist.artwork || undefined, onPress: () => pushOnce({ pathname: "/artist/[id]", params: { id: artist.id, name: artist.name, artwork: artist.artwork } }) }))} /></View> });
    }
    items.push({ kind: "content", id: "discovery", content: <View style={styles.section}><SectionHeading title="Discover playlists" action="Search" onPress={() => router.navigate("/(tabs)/search")} />{playlistsLoading ? <Text style={styles.note}>Finding playlists…</Text> : null}{playlistsError ? <Text style={styles.note}>Could not load playlists right now.</Text> : null}{!playlistsLoading && !playlistsError && playlists.length === 0 ? <Text style={styles.note}>No public playlists are available right now.</Text> : null}<PlaylistStack items={playlists.map((playlist) => ({ id: playlist.id, title: playlist.title, subtitle: playlist.subtitle, artwork: playlist.artwork, onPress: () => playlist.sourcePlaylistId ? pushOnce({ pathname: "/playlist/[id]", params: { id: playlist.sourcePlaylistId, title: playlist.title, artwork: playlist.artwork } }) : undefined }))} emptyText="No public playlists are available right now." /></View> });
    items.push({ kind: "content", id: "liked-heading", content: <View style={styles.section}><SectionHeading title="Liked songs" /></View> });
    visibleLiked.forEach((track, index) => items.push({ kind: "track", id: "liked:" + track.id, track, index, queue: visibleLiked }));
    items.push({ kind: "content", id: "recent-heading", content: <View style={styles.section}><SectionHeading title="Recently played" /></View> });
    visibleRecent.forEach((track, index) => items.push({ kind: "track", id: "recent:" + track.id, track, index, queue: visibleRecent as typeof likedTracks }));
    if (!visibleRecent.length) items.push({ kind: "content", id: "recent-empty", content: <Text style={styles.note}>Tracks you play will appear here.</Text> });
    return items;
  }, [localTracks, recentTracks, likedTracks, localPlaylists, favouriteArtists, playlists, playlistsLoading, playlistsError, styles]);
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <Animated.FlatList
        data={listItems}
        keyExtractor={(item) => item.id}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })}
        scrollEventThrottle={16}
        contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent, colors.mint]} progressBackgroundColor={colors.surface} />}
        initialNumToRender={8} maxToRenderPerBatch={8} updateCellsBatchingPeriod={50} windowSize={7} removeClippedSubviews
        ListHeaderComponent={<>
          <ScrollReveal scrollY={scrollY}><ScreenHeader title="Library" horizontalPadding={0} trailing={
            <View style={styles.topActions}><Pressable style={styles.importButton} onPress={() => router.navigate("/import-playlist")} accessibilityRole="button" accessibilityLabel="Import playlist"><Ionicons name="swap-horizontal" size={15} color={colors.accent} /><Text style={styles.importText}>Import</Text></Pressable><Pressable style={styles.add} onPress={() => setCreateVisible(true)} accessibilityRole="button" accessibilityLabel="New playlist"><Ionicons name="add" size={24} color={colors.accent} /></Pressable></View>
          } /></ScrollReveal>
        </>}
        renderItem={({ item }) => item.kind === "content" ? <>{item.content}</> : <TrackRow track={item.track} index={item.index} showIndex queue={item.queue} />}
        ListFooterComponent={<Text style={styles.note}>Favourites, listening history and local playlists are saved on this device. Import a playlist export to bring collections across services.</Text>}
      />
      <Modal visible={createVisible} transparent animationType="fade" onRequestClose={() => setCreateVisible(false)}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => { setCreateVisible(false); setPlaylistName(""); }} accessibilityRole="button" accessibilityLabel="Close new playlist" />
          <View style={styles.modalCard} accessibilityViewIsModal accessibilityLabel="New playlist">
            <Text style={styles.modalEyebrow}>YOUR COLLECTION</Text>
            <Text style={styles.modalTitle}>New playlist</Text>
            <TextInput value={playlistName} onChangeText={setPlaylistName} placeholder="Give it a name" placeholderTextColor={colors.subtle} style={styles.modalInput} maxLength={40} autoFocus accessibilityLabel="Playlist name" returnKeyType="done" />
            <Text style={styles.modalHint}>Your playlist is stored locally on this device.</Text>
            <View style={styles.modalActions}>
              <Pressable onPress={() => { setCreateVisible(false); setPlaylistName(""); }} style={styles.modalCancel} accessibilityRole="button" accessibilityLabel="Cancel"><Text style={styles.modalCancelText}>Cancel</Text></Pressable>
              <Pressable disabled={!playlistName.trim()} accessibilityState={{ disabled: !playlistName.trim() }} onPress={() => { const name = playlistName.trim(); if (!name) return; if (!createPlaylist(name)) { Alert.alert("Library is full", `You already have ${LIMITS.playlists} playlists, the most LumaMusic stores. Delete a playlist to create another.`); return; } setPlaylistName(""); setCreateVisible(false); }} style={[styles.modalCreate, !playlistName.trim() && { opacity: 0.45 }]} accessibilityRole="button" accessibilityLabel="Create playlist"><Text style={styles.modalCreateText}>Create playlist</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <SiriRefreshOverlay visible={assistantVisible} refreshing={refreshing} onPress={onRefresh} />
    </SafeAreaView>
  );
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: 20, paddingBottom: 120 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 12, marginBottom: 22 },
  eyebrow: { color: colors.accent, fontSize: 9, fontWeight: "800", letterSpacing: 1.8 },
  title: { color: colors.text, fontSize: 32, fontWeight: "800", letterSpacing: -1, marginTop: 6 },
  add: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  shortcuts: { gap: 10, marginBottom: 30 },
  liked: { minHeight: 76, borderRadius: 17, padding: 14, backgroundColor: "rgba(255,255,255,0.075)", flexDirection: "row", alignItems: "center", gap: 12 },
  heart: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  downloads: { minHeight: 76, borderRadius: 17, padding: 14, backgroundColor: "rgba(255,255,255,0.045)", flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderColor: colors.border },
  downloadIcon: { width: 42, height: 42, borderRadius: 13, backgroundColor: "#182D2A", alignItems: "center", justifyContent: "center" },
  shortcutTitle: { color: colors.text, fontSize: 13, fontWeight: "700" },
  shortcutSub: { color: colors.muted, fontSize: 11, marginTop: 4 },
  categories: { borderRadius: 16, backgroundColor: colors.surface, paddingHorizontal: 16, marginBottom: 30 },
  categoryRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  categoryLast: { borderBottomWidth: 0 },
  categoryIcon: { width: 28, textAlign: "center" },
  categoryLabel: { flex: 1, color: colors.text, fontSize: 17, fontWeight: "400" },
  categoryCount: { color: colors.muted, fontSize: 15 },
  topActions: { flexDirection: "row", alignItems: "center", gap: 9 },
  importButton: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, height: 38, borderRadius: 19, backgroundColor: colors.surface },
  importText: { color: colors.accent, fontSize: 15, fontWeight: "600" },
  localPlaylist: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, backgroundColor: "rgba(255,255,255,0.045)", borderRadius: 15, marginBottom: 8, borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  localPlaylistIcon: { width: 42, height: 42, borderRadius: 13, backgroundColor: "rgba(198,167,255,0.1)", alignItems: "center", justifyContent: "center" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)", justifyContent: "center", padding: 22 },
  modalCard: { backgroundColor: colors.surfaceElevated, borderRadius: 22, borderWidth: 1, borderColor: colors.border, padding: 20 },
  modalEyebrow: { color: colors.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1.5 },
  modalTitle: { color: colors.text, fontSize: 23, fontWeight: "800", marginTop: 7 },
  modalInput: { color: colors.text, backgroundColor: colors.background, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 12, marginTop: 18, borderWidth: 1, borderColor: colors.border, fontSize: 13 },
  modalHint: { color: colors.subtle, fontSize: 10, lineHeight: 16, marginTop: 10 },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 20 },
  modalCancel: { paddingHorizontal: 14, paddingVertical: 11 },
  modalCancelText: { color: colors.muted, fontSize: 11, fontWeight: "700" },
  modalCreate: { paddingHorizontal: 15, paddingVertical: 11, borderRadius: 12, backgroundColor: colors.accent },
  modalCreateText: { color: colors.onAccent, fontSize: 11, fontWeight: "800" },
  section: { marginBottom: 28 },
  note: { color: colors.muted, fontSize: 13, lineHeight: 18 }
}); }
