import { StyleSheet, Text, View } from "react-native";
import { usePlayerStore } from "../store/player";
import { useTheme } from "../theme/useTheme";
import { formatAudioQualityBadge } from "../services/audioQualityBadge";

/**
 * Audio-quality badge for whatever is actually playing: Lossless FLAC
 * only for a verified Muzo FLAC stream, otherwise the real codec
 * (AAC, Opus, MP3, Vorbis, ...) with bitrate/sample-rate only when
 * stream metadata reported them. Unknown quality shows a generic
 * "Streaming" badge — never invented numbers.
 */
export function AudioQualityBadge({ compact = false }: { compact?: boolean }) {
  const { colors } = useTheme();
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  const badge = formatAudioQualityBadge(streamQuality);
  if (!badge) return null;
  return (
    <View
      style={[styles.badge, { borderColor: colors.border, backgroundColor: colors.surfaceSoft }]}
      accessibilityLabel={badge.accessibilityLabel}
    >
      <Text style={[styles.text, compact && styles.textCompact, { color: colors.muted }]}>
        {badge.text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: "flex-start",
    marginTop: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth
  },
  text: { fontSize: 11, fontWeight: "700", letterSpacing: 0.4, textTransform: "uppercase" },
  textCompact: { fontSize: 9, marginTop: 0 }
});
