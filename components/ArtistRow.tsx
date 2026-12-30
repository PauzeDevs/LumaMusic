import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import type { MusicArtist } from "../types/music";
import { Artwork } from "./Artwork";
import { pushOnce } from "./navigation";

export const ArtistRow = memo(function ArtistRow({ artist }: { artist: MusicArtist }) {
  const { colors } = useTheme();
  const openable = Boolean(artist.sourceArtistId);
  return (
    <Pressable
      style={[styles.row, { borderBottomColor: colors.border }, !openable && styles.disabled]}
      disabled={!openable}
      onPress={() => pushOnce({ pathname: "/artist/[id]", params: { id: artist.sourceArtistId, name: artist.name, artwork: artist.artwork } })}
      accessibilityRole="button"
      accessibilityLabel={`Open artist ${artist.name}`}
      accessibilityState={{ disabled: !openable }}
    >
      <Artwork uri={artist.artwork} size={48} radius={24} />
      <View style={styles.copy}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{artist.name}</Text>
        <Text numberOfLines={1} style={[styles.handle, { color: colors.muted }]}>{artist.handle ? (artist.handle.startsWith("@") ? artist.handle : "@" + artist.handle) : "YouTube Music artist"}{artist.trackCount > 0 ? " · " + artist.trackCount + " tracks" : ""}</Text>
      </View>
      {openable ? <Ionicons name="chevron-forward" size={17} color={colors.subtle} /> : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  disabled: { opacity: 0.55 },
  copy: { flex: 1, gap: 1 },
  name: { fontSize: 16, fontWeight: "400" },
  handle: { fontSize: 13 }
});
