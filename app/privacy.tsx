import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import { router } from "expo-router";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useEffect, useState } from "react";
import { useLibraryStore } from "../store/library";
import { useListeningStatsStore } from "../store/listeningStats";
import { useCustomizationStore } from "../store/customization";
import { getPersistErrors, subscribePersistErrors } from "../store/persistedStorage";
import { clearAllLocalData } from "../services/clearLocalData";
import { useTheme } from "../theme/useTheme";
import { useMemo } from "react";
import { useBottomContentPadding } from "../components/bottomChrome";

export default function PrivacyScreen() {
  const { colors } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const likedCount = useLibraryStore((state) => state.likedTracks.length);
  const historyCount = useLibraryStore((state) => state.recentTracks.length);
  const localCount = useLibraryStore((state) => state.localTracks.length);
  const playlistCount = useLibraryStore((state) => state.playlists.length);
  const statsDays = useListeningStatsStore((state) => Object.keys(state.days).length);
  const extensionCount = useCustomizationStore((state) => state.extensions.length + state.userModules.length + state.customLooks.length);
  const [clearing, setClearing] = useState(false);
  const [persistErrors, setPersistErrors] = useState(getPersistErrors());
  useEffect(() => subscribePersistErrors(() => setPersistErrors(getPersistErrors())), []);

  const confirmClearLibrary = () => Alert.alert(
    "Clear all local data?",
    "This stops playback and permanently removes from this device:\n\n• Liked tracks, playlists and playlist covers\n• Recent listening history, listening statistics and the current queue\n• Imported audio copies inside LumaMusic and import history\n• Appearance and audio preferences\n• Installed modules, extensions and custom looks\n• Cached lyrics/translations, search results and your Muzo/OpenRouter keys\n\nIt does not delete your original audio files outside LumaMusic, and it cannot erase logs held by music/lyrics providers you streamed from. This action cannot be undone.",
    [
      { text: "Keep my data", style: "cancel" },
      { text: "Clear everything", style: "destructive", onPress: () => { void runClear(); } }
    ]
  );

  const runClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const report = await clearAllLocalData();
      Alert.alert(
        report.warnings.length ? "Local data mostly cleared" : "Local data cleared",
        `Removed your library, history, statistics, preferences and ${report.filesDeleted} managed file${report.filesDeleted === 1 ? "" : "s"}.` +
          (report.warnings.length ? "\n\n" + report.warnings.join("\n\n") : "")
      );
    } catch {
      Alert.alert("Couldn't clear everything", "Some local data could not be removed. Please try again.");
    } finally {
      setClearing(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <BackButton label="Back" fallback="/(tabs)/profile" />
        <Text style={styles.title}>Privacy</Text>
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]} showsVerticalScrollIndicator={false}>
        <View style={styles.heroIcon}><Ionicons name="shield-checkmark-outline" size={30} color={colors.accent} /></View>
        <Text style={styles.heroTitle}>What LumaMusic keeps, and where.</Text>
        <Text style={styles.copy}>Your library, history and statistics are stored on this device. Streaming, search, lyrics, translation and playlist import contact third-party providers. LumaMusic has no account, no analytics and no push notifications.</Text>

        <Text style={styles.sectionTitle}>On This Device</Text>
        <View style={styles.panel}>
          <DataRow icon="heart-outline" title="Liked tracks" count={likedCount} colors={colors} />
          <DataRow icon="time-outline" title="Listening history" count={historyCount} colors={colors} />
          <DataRow icon="folder-outline" title="Imported track entries" count={localCount} colors={colors} />
          <DataRow icon="musical-notes-outline" title="Playlists" count={playlistCount} colors={colors} />
          <DataRow icon="stats-chart-outline" title="Days of listening statistics" count={statsDays} colors={colors} />
          <DataRow icon="extension-puzzle-outline" title="Modules, extensions & looks" count={extensionCount} colors={colors} last />
        </View>
        <View style={styles.note}>
          <Ionicons name="information-circle-outline" size={17} color={colors.accent} />
          <Text style={styles.noteText}>Imported audio is copied into LumaMusic's own folder; clearing local data deletes those copies but never your original files. Search and streaming go to YouTube Music, lyrics to LRCLIB/lyrics.ovh, lyric translation to MyMemory (Google Translate fallback), and playlist import fetches the public link from the provider you chose — each with your IP address and the details needed to answer. Optional Muzo lossless sends the track ID and your own key to Muzo; optional OpenRouter Automix sends only BPM/key/energy and your own key. The full policy is on the LumaMusic website.</Text>
        </View>

        <Text style={styles.sectionTitle}>Data Management</Text>
        {persistErrors.length > 0 ? <View style={styles.note}>
          <Ionicons name="warning-outline" size={17} color={colors.danger} />
          <Text style={styles.noteText}>{persistErrors.map((error) => error.message).join(" ")}</Text>
        </View> : null}
        <Pressable onPress={confirmClearLibrary} disabled={clearing} style={[styles.dangerRow, clearing && { opacity: 0.55 }]} accessibilityRole="button" accessibilityLabel="Clear local data">
          <View style={styles.dangerIcon}><Ionicons name="trash-outline" size={19} color={colors.danger ?? "#E05A67"} /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.dangerTitle}>{clearing ? "Clearing…" : "Clear local data"}</Text>
            <Text style={styles.actionSub}>Stop playback and remove library, history, statistics, preferences, caches, keys and imported copies</Text>
          </View>
          <Ionicons name="chevron-forward" size={17} color={colors.subtle} />
        </Pressable>
        <Text style={styles.footer}>Opening Privacy never changes or deletes your data. Destructive actions always require confirmation.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function DataRow({ icon, title, count, colors, last = false }: { icon: string; title: string; count: number; colors: ReturnType<typeof useTheme>["colors"]; last?: boolean }) {
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={[styles.dataRow, last && styles.last]}>
      <Ionicons name={icon as never} size={18} color={colors.muted} />
      <Text style={styles.dataTitle}>{title}</Text>
      <Text style={styles.count}>{count}</Text>
    </View>
  );
}

function makeStyles(c: ReturnType<typeof useTheme>["colors"]) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.background },
    header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
    back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingBottom: 6 },
    backText: { color: c.accent, fontSize: 17 },
    title: { color: c.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
    content: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 110 },
    heroIcon: { alignItems: "flex-start", justifyContent: "center", marginBottom: 14 },
    heroTitle: { color: c.text, fontSize: 22, lineHeight: 28, fontWeight: "700", letterSpacing: -0.3 },
    copy: { color: c.muted, fontSize: 15, lineHeight: 20, marginTop: 6, marginBottom: 24 },
    sectionTitle: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginBottom: 10, marginTop: 20 },
    panel: { borderRadius: 16, backgroundColor: c.surface, paddingHorizontal: 16 },
    dataRow: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: 1, borderBottomColor: c.border },
    last: { borderBottomWidth: 0 },
    dataTitle: { flex: 1, color: c.text, fontSize: 17 },
    count: { color: c.muted, fontSize: 17, fontVariant: ["tabular-nums"] },
    note: { flexDirection: "row", alignItems: "flex-start", gap: 9, marginTop: 14, marginBottom: 8 },
    noteText: { flex: 1, color: c.muted, fontSize: 13, lineHeight: 18 },
    actionRow: { minHeight: 76, paddingHorizontal: 13, borderRadius: 17, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 22 },
    actionIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: c.surfaceSoft, alignItems: "center", justifyContent: "center" },
    actionTitle: { color: c.text, fontSize: 12, fontWeight: "700" },
    actionSub: { color: c.muted, fontSize: 15, lineHeight: 20, marginTop: 2 },
    dangerRow: { minHeight: 72, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 16, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", gap: 12 },
    dangerIcon: { width: 30, alignItems: "center", justifyContent: "center" },
    dangerTitle: { color: c.danger, fontSize: 17 },
    footer: { color: c.muted, fontSize: 13, lineHeight: 18, textAlign: "center", marginTop: 20, paddingHorizontal: 10 }
  });
}
