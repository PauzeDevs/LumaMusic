import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMemo } from "react";
import { Artwork } from "./Artwork";
import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";

export type PlaylistStackItem = {
  id: string;
  title: string;
  subtitle?: string;
  artwork?: string;
  onPress?: () => void;
};

type Props = { items: PlaylistStackItem[]; emptyText?: string };

/**
 * Apple Music-style playlist shelf: a horizontal rail of square artwork
 * cards with the title and subtitle underneath, bleeding to the screen edge.
 */
export function PlaylistStack({ items, emptyText = "Your playlists will appear here." }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  if (!items.length) return <Text style={styles.empty}>{emptyText}</Text>;

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.rail}
      contentContainerStyle={styles.railContent}
    >
      {items.map((item) => (
        <Pressable
          key={item.id}
          style={({ pressed }) => [styles.card, { opacity: !item.onPress ? 0.55 : pressed ? 0.82 : 1 }]}
          onPress={item.onPress}
          disabled={!item.onPress}
          accessibilityRole="button"
          accessibilityLabel={item.onPress ? item.title : `${item.title}, unavailable`}
          accessibilityState={{ disabled: !item.onPress }}
        >
          {item.artwork
            ? <Artwork uri={item.artwork} size={150} radius={12} />
            : <View style={styles.fallback}><Ionicons name="musical-notes" size={36} color={colors.accent} /></View>}
          <Text numberOfLines={1} style={styles.title}>{item.title}</Text>
          <Text numberOfLines={1} style={styles.subtitle}>{item.subtitle ?? "Playlist"}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  rail: { marginHorizontal: -20 },
  railContent: { paddingHorizontal: 20, gap: 14 },
  card: { width: 150 },
  artwork: { width: 150, height: 150, borderRadius: 12, backgroundColor: colors.surface },
  fallback: { width: 150, height: 150, borderRadius: 12, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  title: { color: colors.text, fontSize: 15, fontWeight: "400", marginTop: 8 },
  subtitle: { color: colors.muted, fontSize: 13, marginTop: 1 },
  empty: { color: colors.muted, fontSize: 15, lineHeight: 20, paddingVertical: 12 }
}); }
