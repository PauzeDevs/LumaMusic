import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import * as FileSystem from "expo-file-system/legacy";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Artwork } from "../components/Artwork";
import { useLibraryStore } from "../store/library";
import { usePlayerStore } from "../store/player";
import { useTheme } from "../theme/useTheme";
import type { ThemePalette } from "../theme/colors";
import { findOrphanedManagedFiles, formatBytes, isManagedLocalAudioUri, resolveManagedUri, totalLocalAudioBytes } from "../services/localStorage";
import type { MusicTrack } from "../types/music";
import { useBottomContentPadding } from "../components/bottomChrome";

type StorageRow = { track: MusicTrack; sizeBytes: number | null; exists: boolean };

export default function StorageScreen() {
  const { colors } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const tracks = useLibraryStore((state) => state.localTracks);
  const removeLocalTrack = useLibraryStore((state) => state.removeLocalTrack);
  const [rows, setRows] = useState<StorageRow[]>([]);
  const [orphans, setOrphans] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const refreshSequence = useRef(0);
  const removingRef = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    // Overlapping refreshes (focus + pull + post-delete) must not let an
    // older, slower scan overwrite newer rows.
    const sequence = ++refreshSequence.current;
    setRefreshing(true);
    try {
      const next = await Promise.all(tracks.map(async (track) => {
        const resolved = track.localUri ? resolveManagedUri(track.localUri, FileSystem.documentDirectory) : null;
        if (!resolved || !isManagedLocalAudioUri(track.localUri ?? "", FileSystem.documentDirectory)) return { track, sizeBytes: null, exists: false };
        try {
          const info = await FileSystem.getInfoAsync(resolved);
          return { track, sizeBytes: info.exists && "size" in info && typeof info.size === "number" ? info.size : null, exists: info.exists };
        } catch { return { track, sizeBytes: null, exists: false }; }
      }));
      if (sequence !== refreshSequence.current) return;
      setRows(next);
      // Files in managed folders that no library entry references (failed
      // imports, removed playlists, older builds) are orphans: surface them
      // instead of letting them silently consume storage forever.
      try {
        const library = useLibraryStore.getState();
        const referenced = [
          ...library.localTracks.map((track) => track.localUri ?? ""),
          ...library.playlists.map((playlist) => playlist.coverUri ?? "")
        ];
        const found: string[] = [];
        for (const folder of ["music", "playlist-covers"] as const) {
          const directory = FileSystem.documentDirectory ? FileSystem.documentDirectory + folder + "/" : null;
          if (!directory) continue;
          const info = await FileSystem.getInfoAsync(directory);
          if (!info.exists) continue;
          const files = await FileSystem.readDirectoryAsync(directory);
          found.push(...findOrphanedManagedFiles(files, referenced, folder).map((name) => folder + "/" + name));
        }
        if (sequence === refreshSequence.current) setOrphans(found);
      } catch { if (sequence === refreshSequence.current) setOrphans([]); }
    } finally {
      if (sequence === refreshSequence.current) { setLoading(false); setRefreshing(false); }
    }
  }, [tracks]);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  const totalBytes = totalLocalAudioBytes(rows.filter((row) => row.exists && row.sizeBytes !== null).map((row) => ({ uri: row.track.localUri ?? "", sizeBytes: row.sizeBytes })));
  const unavailableCount = rows.filter((row) => !row.exists).length;

  const removeTrack = (row: StorageRow) => {
    const current = usePlayerStore.getState().currentTrack;
    if (current && (current.id === row.track.id || (row.track.localUri && current.localUri === row.track.localUri))) {
      Alert.alert("Track is playing", "Stop or change the track before removing its file.");
      return;
    }
    if (removingRef.current.has(row.track.id)) return;
    Alert.alert("Remove local audio?", `“${row.track.title}” will be removed from this device's local library and saved playlists.`, [
    { text: "Cancel", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: () => { void (async () => {
      removingRef.current.add(row.track.id);
      try {
      const uri = row.track.localUri;
      const shared = tracks.some((track) => track.id !== row.track.id && track.localUri === uri);
      const resolved = uri ? resolveManagedUri(uri, FileSystem.documentDirectory) : null;
      if (resolved && !shared && isManagedLocalAudioUri(uri ?? "", FileSystem.documentDirectory)) {
        try { await FileSystem.deleteAsync(resolved, { idempotent: true }); }
        catch { Alert.alert("Couldn't remove file", "The audio file could not be deleted. Your library entry was kept."); return; }
      }
      removeLocalTrack(row.track.id);
      setRows((current) => current.filter((item) => item.track.id !== row.track.id));
      } finally { removingRef.current.delete(row.track.id); }
    })(); } }
  ]);
  };

  return <SafeAreaView style={styles.safe} edges={["top"]}>
    <FlatList
      data={loading ? [] : rows}
      keyExtractor={(row) => row.track.id}
      contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={7}
      removeClippedSubviews
      ListHeaderComponent={<>
        <View style={styles.top}>
          <BackButton label="Back" fallback="/(tabs)/library" />
          <Text style={styles.title}>Storage</Text><Text style={styles.subtitle}>Audio stored on this device.</Text>
        </View>
        <View style={styles.summary}>
          <View style={styles.summaryTop}><View><Text style={styles.summaryLabel}>Local audio</Text><Text style={styles.summaryValue}>{formatBytes(totalBytes)}</Text></View><View style={styles.summaryIcon}><Ionicons name="disc-outline" size={23} color={colors.accent} /></View></View>
          <View style={styles.summaryFoot}><Text style={styles.summaryMeta}>{tracks.length} {tracks.length === 1 ? "track" : "tracks"}</Text><Text style={styles.summaryMeta}>{unavailableCount} unavailable</Text></View>
        </View>
        <View style={styles.sectionHead}><Text style={styles.sectionTitle}>Imported Audio</Text></View>
      </>}
      ListEmptyComponent={loading
        ? <View style={styles.empty}><ActivityIndicator color={colors.accent} /><Text style={styles.emptyText}>Measuring your collection…</Text></View>
        : <View style={styles.empty}><Ionicons name="folder-open-outline" size={27} color={colors.subtle} /><Text style={styles.emptyTitle}>Nothing stored yet</Text><Text style={styles.emptyText}>Import audio from your device to keep it available offline.</Text></View>}
      renderItem={({ item: row }) => <View style={styles.trackRow}>
        <Artwork uri={row.track.artwork} size={48} radius={6} />
        <View style={styles.trackCopy}><Text numberOfLines={1} style={styles.trackTitle}>{row.track.title}</Text><Text numberOfLines={1} style={styles.trackArtist}>{row.track.artist}</Text><Text style={[styles.fileMeta, !row.exists && styles.missing]}>{row.exists ? (row.sizeBytes === null ? "Size unavailable" : formatBytes(row.sizeBytes)) : "File unavailable"}</Text></View>
        <Pressable onPress={() => removeTrack(row)} style={styles.removeButton} accessibilityRole="button" accessibilityLabel={`Remove ${row.track.title} from local storage`}><Ionicons name="trash-outline" size={18} color={colors.danger} /></Pressable>
      </View>}
      ListFooterComponent={<>
      {orphans.length > 0 ? <View style={styles.orphanCard}>
        <Text style={styles.orphanTitle}>{orphans.length} unreferenced file{orphans.length === 1 ? "" : "s"}</Text>
        <Text style={styles.orphanText}>These files are in LumaMusic's managed folders but no library entry uses them (for example from a failed import). Deleting them does not affect your library.</Text>
        <Pressable style={styles.orphanButton} accessibilityRole="button" onPress={() => Alert.alert("Delete unreferenced files?", `${orphans.length} file${orphans.length === 1 ? "" : "s"} will be permanently deleted from LumaMusic's managed folders.`, [
          { text: "Cancel", style: "cancel" },
          { text: "Delete", style: "destructive", onPress: () => { void (async () => {
            await Promise.all(orphans.map(async (relative) => {
              const resolved = resolveManagedUri(relative, FileSystem.documentDirectory);
              if (resolved) await FileSystem.deleteAsync(resolved, { idempotent: true }).catch(() => undefined);
            }));
            setOrphans([]);
            void refresh();
          })(); } }
        ])}><Text style={styles.orphanButtonText}>Delete unreferenced files</Text></Pressable>
      </View> : null}
      <Text style={styles.footnote}>Only audio imported into LumaMusic's managed music folder is counted. Streaming cache and other app data are not included. Removing a track also removes its saved local-library references.</Text>
      </>}
    />
  </SafeAreaView>;
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, content: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 110 },
  top: { marginBottom: 20 }, back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingBottom: 6 },
  backText: { color: colors.accent, fontSize: 17 },
  title: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: colors.muted, fontSize: 15, marginTop: 2 },
  summary: { padding: 18, borderRadius: 16, backgroundColor: colors.surface, marginBottom: 28 },
  summaryTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  summaryLabel: { color: colors.muted, fontSize: 15 },
  summaryValue: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5, marginTop: 4 },
  summaryIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  summaryFoot: { flexDirection: "row", justifyContent: "space-between", marginTop: 9 }, summaryMeta: { color: colors.muted, fontSize: 15 },
  sectionHead: { marginBottom: 8 },
  sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  empty: { minHeight: 170, alignItems: "center", justifyContent: "center", gap: 8, padding: 20 },
  emptyTitle: { color: colors.text, fontSize: 20, fontWeight: "600" }, emptyText: { color: colors.muted, fontSize: 15, textAlign: "center", lineHeight: 20 },
  trackRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.border },
  trackCopy: { flex: 1, minWidth: 0 }, trackTitle: { color: colors.text, fontSize: 16 },
  trackArtist: { color: colors.muted, fontSize: 13, marginTop: 2 }, fileMeta: { color: colors.subtle, fontSize: 13, marginTop: 2 },
  missing: { color: colors.danger }, removeButton: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  footnote: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 22 },
  orphanCard: { padding: 16, borderRadius: 16, backgroundColor: colors.surface, marginTop: 22 },
  orphanTitle: { color: colors.text, fontSize: 17, fontWeight: "600" },
  orphanText: { color: colors.muted, fontSize: 14, lineHeight: 19, marginTop: 4 },
  orphanButton: { alignSelf: "flex-start", marginTop: 12, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, backgroundColor: colors.surfaceSoft },
  orphanButtonText: { color: colors.danger, fontSize: 15, fontWeight: "600" }
}); }
