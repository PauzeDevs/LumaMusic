import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import type { MusicPlaylist } from "../types/music";
import { Artwork } from "./Artwork";
import { pushOnce } from "./navigation";

export const PlaylistRow = memo(function PlaylistRow({ playlist }: { playlist: MusicPlaylist }) {
  const { colors } = useTheme();
  const openable = Boolean(playlist.sourcePlaylistId);
  return (
    <Pressable
      style={[styles.row, { borderBottomColor: colors.border }, !openable && styles.disabled]}
      disabled={!openable}
      onPress={() => { if (playlist.sourcePlaylistId) pushOnce({ pathname: "/playlist/[id]", params: { id: playlist.sourcePlaylistId, title: playlist.title, artwork: playlist.artwork } }); }}
      accessibilityRole="button"
      accessibilityLabel={openable ? `Open playlist ${playlist.title}` : `${playlist.title}, unavailable`}
      accessibilityState={{ disabled: !openable }}
    >
      <Artwork uri={playlist.artwork} size={48} radius={6} />
      <View style={styles.copy}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{playlist.title}</Text>
        <Text numberOfLines={1} style={[styles.subtitle, { color: colors.muted }]}>{playlist.subtitle}{playlist.trackCount && playlist.trackCount > 0 ? " · " + playlist.trackCount + " tracks" : ""}</Text>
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
  subtitle: { fontSize: 13 }
});
