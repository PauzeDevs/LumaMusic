import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import { goBackOr } from "../components/navigation";
import { router } from "expo-router";
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Artwork } from "../components/Artwork";
import { PageEntrance } from "../components/PageEntrance";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePlayerStore } from "../store/player";
import { useTheme } from "../theme/useTheme";

export default function QueueScreen() {
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const queue = usePlayerStore((s) => s.queue);
  const removeQueueItemAt = usePlayerStore((s) => s.removeQueueItemAt);
  const moveQueueTrack = usePlayerStore((s) => s.moveQueueTrack);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const { playTrack } = useAudioEngine();
  const currentIndex = usePlayerStore((s) => s.currentQueueIndex);
  const visibleQueue = queue.slice(Math.max(0, currentIndex)).map((track, offset) => ({ track, queueIndex: Math.max(0, currentIndex) + offset }));
  const remainingCount = visibleQueue.length;

  return (
    <PageEntrance>
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <BackButton label="Back" fallback="/now-playing" />
        <View style={{ flex: 1 }}><Text style={styles.eyebrow}>YOUR SESSION</Text><Text style={styles.title}>Up next</Text></View>
        <Pressable disabled={remainingCount <= 1} accessibilityState={{ disabled: remainingCount <= 1 }} accessibilityRole="button" accessibilityLabel="Clear queue" onPress={() => Alert.alert("Clear queue?", "This keeps the current track and removes everything after it.", [{ text: "Cancel", style: "cancel" }, { text: "Clear", style: "destructive", onPress: clearQueue }])} style={styles.clear}><Text style={styles.clearText}>Clear</Text></Pressable>
      </View>
      <Text style={styles.caption}>{remainingCount} {remainingCount === 1 ? "track" : "tracks"} remaining</Text>
      <FlatList data={visibleQueue} keyExtractor={({ track, queueIndex }) => `${track.id}-${queueIndex}`} contentContainerStyle={styles.list} initialNumToRender={10} maxToRenderPerBatch={10} windowSize={7} removeClippedSubviews renderItem={({ item }) => { const { track, queueIndex } = item; const isCurrent = queueIndex === currentIndex; return (
        
            <View style={[styles.row, isCurrent && styles.current]}>
              <Artwork uri={track.artwork} size={48} radius={11} />
              <Pressable style={{ flex: 1, minHeight: 48, justifyContent: "center" }} accessibilityRole="button" accessibilityLabel={`Play ${track.title} by ${track.artist}`} onPress={() => { void playTrack(track, queue, queueIndex).then(() => goBackOr("/now-playing")).catch((error: unknown) => Alert.alert("Playback failed", error instanceof Error ? error.message : "Try again.")); }}>
                <Text numberOfLines={1} style={styles.trackTitle}>{track.title}</Text>
                <Text numberOfLines={1} style={styles.artist}>{isCurrent ? "CURRENT TRACK · " : ""}{track.artist}</Text>
              </Pressable>
              <View style={styles.actions}>
                <Pressable disabled={isCurrent || queueIndex <= currentIndex + 1} accessibilityRole="button" accessibilityLabel={`Move ${track.title} up`} accessibilityState={{ disabled: isCurrent || queueIndex <= currentIndex + 1 }} onPress={() => moveQueueTrack(queueIndex, queueIndex - 1)} style={styles.action}><Ionicons name="chevron-up" size={17} color={isCurrent || queueIndex <= currentIndex + 1 ? colors.subtle : colors.muted} /></Pressable>
                <Pressable disabled={isCurrent || queueIndex === queue.length - 1} accessibilityRole="button" accessibilityLabel={`Move ${track.title} down`} accessibilityState={{ disabled: isCurrent || queueIndex === queue.length - 1 }} onPress={() => moveQueueTrack(queueIndex, queueIndex + 1)} style={styles.action}><Ionicons name="chevron-down" size={17} color={isCurrent || queueIndex === queue.length - 1 ? colors.subtle : colors.muted} /></Pressable>
                {!isCurrent ? <Pressable onPress={() => removeQueueItemAt(queueIndex)} style={styles.action} accessibilityRole="button" accessibilityLabel={`Remove ${track.title} from queue`}><Ionicons name="close" size={18} color={colors.muted} /></Pressable> : null}
              </View>
            </View>
          ); }} ListEmptyComponent={<Text style={styles.empty}>Your queue is empty. Find a track and start a new session.</Text>} />
    </SafeAreaView>
    </PageEntrance>
  );
}

function makeStyles(c: ReturnType<typeof useTheme>["colors"]) {
return StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.background, paddingHorizontal: 20 },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 10, paddingBottom: 12 },
  back: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  eyebrow: { color: c.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1.7 },
  title: { color: c.text, fontSize: 27, fontWeight: "800", marginTop: 3 },
  clear: { paddingHorizontal: 13, paddingVertical: 9, borderRadius: 12, backgroundColor: c.surface },
  clearText: { color: c.muted, fontSize: 11, fontWeight: "700" },
  caption: { color: c.subtle, fontSize: 11, marginBottom: 14 },
  list: { paddingBottom: 110 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderRadius: 15, marginBottom: 7, backgroundColor: c.surface },
  current: { borderWidth: 1, borderColor: c.border, backgroundColor: c.surfaceElevated },
  trackTitle: { color: c.text, fontSize: 12, fontWeight: "700" },
  artist: { color: c.muted, fontSize: 10, marginTop: 4 },
  actions: { flexDirection: "row", alignItems: "center", gap: 1 },
  action: { width: 36, height: 44, alignItems: "center", justifyContent: "center" },
  empty: { color: c.muted, textAlign: "center", marginTop: 50, fontSize: 12 }
});
}