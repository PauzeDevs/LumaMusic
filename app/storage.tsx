import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import * as FileSystem from "expo-file-system/legacy";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Artwork } from "../components/Artwork";
import { useLibraryStore } from "../store/library";
import { useTheme } from "../theme/useTheme";
import type { ThemePalette } from "../theme/colors";
import { formatBytes, isManagedLocalAudioUri, totalLocalAudioBytes } from "../services/localStorage";
import type { MusicTrack } from "../types/music";

type StorageRow = { track: MusicTrack; sizeBytes: number | null; exists: boolean };

export default function StorageScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const tracks = useLibraryStore((state) => state.localTracks);
  const removeLocalTrack = useLibraryStore((state) => state.removeLocalTrack);
  const [rows, setRows] = useState<StorageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const next = await Promise.all(tracks.map(async (track) => {
        if (!track.localUri || !isManagedLocalAudioUri(track.localUri, FileSystem.documentDirectory)) return { track, sizeBytes: null, exists: false };
        try {
          const info = await FileSystem.getInfoAsync(track.localUri);
          return { track, sizeBytes: info.exists && "size" in info && typeof info.size === "number" ? info.size : null, exists: info.exists };
        } catch { return { track, sizeBytes: null, exists: false }; }
      }));
      setRows(next);
    } finally { setLoading(false); setRefreshing(false); }
  }, [tracks]);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  const totalBytes = totalLocalAudioBytes(rows.filter((row) => row.exists && row.sizeBytes !== null).map((row) => ({ uri: row.track.localUri ?? "", sizeBytes: row.sizeBytes })));
  const unavailableCount = rows.filter((row) => !row.exists).length;

  const removeTrack = (row: StorageRow) => Alert.alert("Remove local audio?", `“${row.track.title}” will be removed from this device's local library and saved playlists.`, [
    { text: "Cancel", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: () => { void (async () => {
      const uri = row.track.localUri;
      const shared = tracks.some((track) => track.id !== row.track.id && track.localUri === uri);
      if (uri && !shared && isManagedLocalAudioUri(uri, FileSystem.documentDirectory)) {
        try { await FileSystem.deleteAsync(uri, { idempotent: true }); }
        catch { Alert.alert("Couldn't remove file", "The audio file could not be deleted. Your library entry was kept."); return; }
      }
      removeLocalTrack(row.track.id);
      await refresh();
    })(); } }
  ]);

  return <SafeAreaView style={styles.safe} edges={["top"]}>
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.accent} />}>
      <View style={styles.top}>
        <Pressable onPress={() => router.back()} style={styles.back}><Ionicons name="chevron-back" size={17} color={colors.muted} /><Text style={styles.eyebrow}>ON THIS DEVICE</Text></Pressable>
        <Text style={styles.title}>Storage.</Text><Text style={styles.subtitle}>Your offline collection, accounted for.</Text>
      </View>
      <View style={styles.summary}>
        <View style={styles.summaryTop}><View><Text style={styles.summaryLabel}>LOCAL AUDIO</Text><Text style={styles.summaryValue}>{formatBytes(totalBytes)}</Text></View><View style={styles.summaryIcon}><Ionicons name="disc-outline" size={23} color={colors.accent} /></View></View>
        <View style={styles.meter}><View style={[styles.meterFill, { width: rows.length ? `${Math.max(2, Math.min(100, (rows.filter((row) => row.exists).length / rows.length) * 100))}%` : "0%" }]} /></View>
        <View style={styles.summaryFoot}><Text style={styles.summaryMeta}>{tracks.length} {tracks.length === 1 ? "track" : "tracks"}</Text><Text style={styles.summaryMeta}>{unavailableCount} unavailable</Text></View>
      </View>
      <View style={styles.sectionHead}><Text style={styles.sectionTitle}>Imported audio</Text><Text style={styles.sectionMeta}>LOCAL FILES</Text></View>
      {loading ? <View style={styles.empty}><ActivityIndicator color={colors.accent} /><Text style={styles.emptyText}>Measuring your collection…</Text></View> : tracks.length === 0 ? <View style={styles.empty}><Ionicons name="folder-open-outline" size={27} color={colors.subtle} /><Text style={styles.emptyTitle}>Nothing stored yet</Text><Text style={styles.emptyText}>Import audio from your device to keep it available offline.</Text></View> : rows.map((row) => <View key={row.track.id} style={styles.trackRow}>
        <Artwork uri={row.track.artwork} size={48} radius={11} />
        <View style={styles.trackCopy}><Text numberOfLines={1} style={styles.trackTitle}>{row.track.title}</Text><Text numberOfLines={1} style={styles.trackArtist}>{row.track.artist}</Text><Text style={[styles.fileMeta, !row.exists && styles.missing]}>{row.exists ? (row.sizeBytes === null ? "Size unavailable" : formatBytes(row.sizeBytes)) : "File unavailable"}</Text></View>
        <Pressable onPress={() => removeTrack(row)} style={styles.removeButton} accessibilityRole="button" accessibilityLabel={`Remove ${row.track.title} from local storage`}><Ionicons name="trash-outline" size={18} color={colors.danger} /></Pressable>
      </View>)}
      <Text style={styles.footnote}>Only audio imported into LumaMusic's managed music folder is counted. Streaming cache and other app data are not included. Removing a track also removes its saved local-library references.</Text>
    </ScrollView>
  </SafeAreaView>;
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, content: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 40 },
  top: { marginBottom: 23 }, back: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" },
  eyebrow: { color: colors.accent, fontSize: 9, fontWeight: "800", letterSpacing: 1.8 },
  title: { color: colors.text, fontSize: 34, fontWeight: "800", letterSpacing: -1.3, marginTop: 9 },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 5 },
  summary: { padding: 18, borderRadius: 22, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, marginBottom: 29 },
  summaryTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  summaryLabel: { color: colors.subtle, fontSize: 8, fontWeight: "800", letterSpacing: 1.7 },
  summaryValue: { color: colors.text, fontSize: 30, fontWeight: "800", letterSpacing: -1, marginTop: 6 },
  summaryIcon: { width: 44, height: 44, borderRadius: 15, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  meter: { height: 5, borderRadius: 3, overflow: "hidden", backgroundColor: colors.surfaceSoft, marginTop: 17 },
  meterFill: { height: 5, borderRadius: 3, backgroundColor: colors.accent },
  summaryFoot: { flexDirection: "row", justifyContent: "space-between", marginTop: 9 }, summaryMeta: { color: colors.muted, fontSize: 10 },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: "800" }, sectionMeta: { color: colors.subtle, fontSize: 8, fontWeight: "800", letterSpacing: 1.5 },
  empty: { minHeight: 170, alignItems: "center", justifyContent: "center", gap: 9, padding: 20, backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border },
  emptyTitle: { color: colors.text, fontSize: 14, fontWeight: "800" }, emptyText: { color: colors.muted, fontSize: 11, textAlign: "center", lineHeight: 17 },
  trackRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.border },
  trackCopy: { flex: 1, minWidth: 0 }, trackTitle: { color: colors.text, fontSize: 12, fontWeight: "700" },
  trackArtist: { color: colors.muted, fontSize: 10, marginTop: 3 }, fileMeta: { color: colors.subtle, fontSize: 9, marginTop: 4 },
  missing: { color: colors.danger }, removeButton: { width: 38, height: 38, borderRadius: 13, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  footnote: { color: colors.subtle, fontSize: 9, lineHeight: 15, marginTop: 22 }
}); }
