import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { StyleSheet, View } from "react-native";

/**
 * Lyrics toggle glyph: a quote bubble, like Apple Music's. The old control
 * rendered the text “” which collapsed into four slashes (////) at small
 * sizes. This is a real chatbubble outline with two quote strokes drawn
 * inside it; when lyrics are open the bubble fills and the strokes flip to
 * the dark backdrop colour so the active state reads at a glance.
 */
export function LyricsQuoteIcon({ active, size = 27 }: { active: boolean; size?: number }) {
  const bubble = active ? "#FFFFFF" : "rgba(255,255,255,0.78)";
  const stroke = active ? "#1C1C1E" : "rgba(255,255,255,0.78)";
  const strokeWidth = Math.max(2.5, size * 0.11);
  const strokeHeight = size * 0.26;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.wrap, { width: size, height: size }]}
    >
      <Ionicons name={active ? "chatbubble" : "chatbubble-outline"} size={size} color={bubble} />
      <View style={[styles.quotes, { top: size * 0.24 }]}>
        <View
          style={[
            styles.quoteStroke,
            { width: strokeWidth, height: strokeHeight, borderRadius: strokeWidth / 2, backgroundColor: stroke }
          ]}
        />
        <View
          style={[
            styles.quoteStroke,
            { width: strokeWidth, height: strokeHeight, borderRadius: strokeWidth / 2, backgroundColor: stroke }
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", justifyContent: "center" },
  quotes: { position: "absolute", flexDirection: "row", gap: 3.5 },
  quoteStroke: { transform: [{ rotate: "14deg" }] }
});
