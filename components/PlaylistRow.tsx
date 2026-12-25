import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import type { MusicPlaylist } from "../types/music";
import { Artwork } from "./Artwork";

export function PlaylistRow({ playlist }: { playlist: MusicPlaylist }) {
  const { colors } = useTheme();
  const styles = StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    copy: { flex: 1, gap: 1 },
    name: { color: colors.text, fontSize: 16, fontWeight: "400" },
    subtitle: { color: colors.muted, fontSize: 13 }
  });
  return <Pressable style={styles.row}
    onPress={() => playlist.sourcePlaylistId ? router.push({ pathname: "/playlist/[id]", params: { id: playlist.sourcePlaylistId, title: playlist.title, artwork: playlist.artwork } }) : undefined}>
    <Artwork uri={playlist.artwork} size={48} radius={6} />
    <View style={styles.copy}>
      <Text numberOfLines={1} style={styles.name}>{playlist.title}</Text>
      <Text numberOfLines={1} style={styles.subtitle}>{playlist.subtitle}{playlist.trackCount && playlist.trackCount > 0 ? " · " + playlist.trackCount + " tracks" : ""}</Text>
    </View>
    <Ionicons name="chevron-forward" size={17} color={colors.subtle} />
  </Pressable>;
}
