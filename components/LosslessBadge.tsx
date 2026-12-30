import { StyleSheet, Text, View } from "react-native";
import { usePlayerStore } from "../store/player";
import { useTheme } from "../theme/useTheme";

/**
 * Apple Music-style Lossless badge. Rendered ONLY when the resolver
 * actually returned a Muzo FLAC stream for the current track
 * (streamQuality.label === "Lossless") — never for a preference, a
 * fallback, or a local file that merely has a lossless extension.
 * Bit depth / sample rate appear only when the API reported real
 * values; Muzo's `quality: "lossless_24bit"` tier name is not a
 * measurement and is never shown as one.
 */
export function LosslessBadge({ compact = false }: { compact?: boolean }) {
  const { colors } = useTheme();
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  if (streamQuality?.label !== "Lossless") return null;
  const detail = [
    streamQuality.bitDepth ? `${streamQuality.bitDepth}-bit` : null,
    streamQuality.sampleRateHz ? `${(streamQuality.sampleRateHz / 1000).toFixed(streamQuality.sampleRateHz % 1000 === 0 ? 0 : 1)} kHz` : null
  ].filter(Boolean).join(" / ");
  return (
    <View
      style={[styles.badge, { borderColor: colors.border, backgroundColor: colors.surfaceSoft }]}
      accessibilityLabel={detail ? `Lossless audio, ${detail}` : "Lossless audio"}
    >
      <Text style={[styles.text, compact && styles.textCompact, { color: colors.muted }]}>
        Lossless{detail ? ` · ${detail}` : ""}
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
