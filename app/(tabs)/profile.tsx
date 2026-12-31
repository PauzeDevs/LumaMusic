import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ThemePalette } from "../../theme/colors";
import { useTheme } from "../../theme/useTheme";
import { pushOnce } from "../../components/navigation";
import { GlassSurface } from "../../components/GlassSurface";
import { ScreenHeader } from "../../components/ScreenHeader";
import { GlassActionPill } from "../../components/GlassPills";
import { PlaylistStack } from "../../components/PlaylistStack";
import { usePlayerStore } from "../../store/player";
import { usePreferencesStore } from "../../store/preferences";
import { useLibraryStore } from "../../store/library";
import { router } from "expo-router";
import { useMemo, useState } from "react";

const settings = [
  { icon: "stats-chart-outline", title: "Listening Stats", subtitle: "Your Replay, listening time and top tracks", keywords: "recap replay minutes plays top songs artists" },
  { icon: "notifications-outline", title: "Notifications", subtitle: "New music and updates", keywords: "alerts push updates" },
  { icon: "extension-puzzle-outline", title: "Modules", subtitle: "Add features and build your own look", keywords: "lossless muzo flac crossfade data saver sleep timer lyrics video theme" },
  { icon: "color-palette-outline", title: "Appearance", subtitle: "Colours, motion and listening layout", keywords: "theme accent surface glass dark light motion" },
  { icon: "musical-notes-outline", title: "Playback", subtitle: "Playback, progress and sound controls", keywords: "audio lab equalizer eq bass reverb balance spatial quality bitrate crossfade data saver" },
  { icon: "heart-outline", title: "Liked Songs", subtitle: "Songs you have liked", keywords: "favourites favorites hearts" },
  { icon: "folder-outline", title: "Storage", subtitle: "Imported audio on this device", keywords: "local files downloads space delete imported" },
  { icon: "download-outline", title: "Import Playlist", subtitle: "Bring a playlist from another app", keywords: "spotify csv json m3u transfer export" },
  { icon: "shield-checkmark-outline", title: "Privacy", subtitle: "Your data and listening activity", keywords: "data delete clear account" },
  { icon: "information-circle-outline", title: "About LumaMusic", subtitle: "Version 0.1.0 · PauzeDevs", keywords: "version github" }
] as const;

export default function ProfileScreen() {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const localPlaylists = useLibraryStore((state) => state.playlists);
  const [settingsQuery, setSettingsQuery] = useState("");
  const profileName = usePreferencesStore((state) => state.profileName);
  const setProfileName = usePreferencesStore((state) => state.setProfileName);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const displayName = profileName.trim() || "Music listener";
  const filteredSettings = useMemo(() => {
    const query = settingsQuery.trim().toLocaleLowerCase();
    if (!query) return settings;
    return settings.filter((item) => `${item.title} ${item.subtitle} ${item.keywords}`.toLocaleLowerCase().includes(query));
  }, [settingsQuery]);
  const openSetting = (title: string) => {
    switch (title) {
      case "Listening Stats": router.navigate("/stats"); break;
      case "Playback": router.navigate("/audio-settings"); break;
      case "Privacy": router.navigate("/privacy"); break;
      case "Notifications": router.navigate("/notifications"); break;
      case "Modules": router.navigate("/modules"); break;
      case "Appearance": router.navigate("/appearance"); break;
      case "Liked Songs": router.navigate("/liked"); break;
      case "Storage": router.navigate("/storage"); break;
      case "Import Playlist": router.navigate("/import-playlist"); break;
      default: void Linking.openURL("https://github.com/PauzeDevs/LumaMusic").catch(() => undefined);
    }
  };
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <ScreenHeader title="Profile" horizontalPadding={0} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingBottom: 26 }}>
          <GlassActionPill icon="stats-chart-outline" label="Your stats" onPress={() => router.navigate("/stats")} active />
          <GlassActionPill icon="color-palette-outline" label="Appearance" onPress={() => router.navigate("/appearance")} />
          <GlassActionPill icon="options-outline" label="Playback" onPress={() => router.navigate("/audio-settings")} />
          <GlassActionPill icon="notifications-outline" label="Alerts" onPress={() => router.navigate("/notifications")} />
        </ScrollView>
        <GlassSurface style={styles.profileCard} contentStyle={styles.profileCardContent}>
          <View style={[styles.avatar, { backgroundColor: colors.accent }]}><Text style={[styles.avatarText, { color: colors.onAccent }]}>{displayName.charAt(0).toUpperCase()}</Text></View>
          <View style={{ flex: 1 }}>
            {editingName ? (
              <TextInput value={nameDraft} onChangeText={setNameDraft} placeholder="Your name" placeholderTextColor={colors.subtle} style={styles.nameInput} maxLength={40} autoFocus returnKeyType="done" accessibilityLabel="Profile name"
                onSubmitEditing={() => { setProfileName(nameDraft); setEditingName(false); }} onBlur={() => { setProfileName(nameDraft); setEditingName(false); }} />
            ) : <Text style={styles.name}>{displayName}</Text>}
            <Text style={styles.handle}>Your LumaMusic profile</Text>
          </View>
          <Pressable onPress={() => { setNameDraft(profileName); setEditingName(true); }} hitSlop={10} accessibilityRole="button" accessibilityLabel="Edit profile name" style={styles.profileBadge}><Ionicons name="pencil" size={14} color={colors.accent} /></Pressable>
        </GlassSurface>
        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Your listening</Text><Text style={styles.sectionMeta}>NOW</Text></View>
        <Pressable disabled={!currentTrack} onPress={() => router.navigate("/now-playing")} style={styles.nowCard} accessibilityRole="button" accessibilityLabel={currentTrack ? `Open player: ${currentTrack.title} by ${currentTrack.artist}` : "Nothing playing"} accessibilityState={{ disabled: !currentTrack }}>
          <View style={styles.nowIcon}><Ionicons name="musical-notes" size={20} color={colors.accent} /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.nowTitle}>{currentTrack ? currentTrack.title : "Nothing playing right now"}</Text>
            <Text style={styles.nowSub}>{currentTrack ? currentTrack.artist + (isPlaying ? " · Playing in LumaMusic" : " · In LumaMusic player") : "Pick a track and let the room fill up."}</Text>
          </View>
          {currentTrack ? <View style={styles.statusPill}><Text style={styles.statusText}>{isPlaying ? "PLAYING" : "PAUSED"}</Text></View> : null}
        </Pressable>
        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Your playlists</Text><Text style={styles.sectionMeta}>{localPlaylists.length} SAVED</Text></View>
        <PlaylistStack items={localPlaylists.map((playlist) => ({
          id: playlist.id,
          title: playlist.name,
          subtitle: playlist.tracks.length + (playlist.tracks.length === 1 ? " track" : " tracks") + " · On this device",
          artwork: playlist.coverUri || playlist.tracks[0]?.artwork,
          onPress: () => pushOnce({ pathname: "/playlist/[id]", params: { id: playlist.id, title: playlist.name } })
        }))} />
        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Preferences</Text><Text style={styles.sectionMeta}>PERSONALISE</Text></View>
        <View style={styles.settingsSearch}>
          <Ionicons name="search-outline" size={18} color={colors.subtle} />
          <TextInput
            value={settingsQuery}
            onChangeText={setSettingsQuery}
            placeholder="Search settings"
            placeholderTextColor={colors.subtle}
            style={styles.settingsSearchInput}
            returnKeyType="search"
            accessibilityLabel="Search settings"
            autoCapitalize="none"
            clearButtonMode="while-editing"
          />
          {settingsQuery.length > 0 ? <Pressable onPress={() => setSettingsQuery("")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear settings search"><Ionicons name="close-circle" size={17} color={colors.subtle} /></Pressable> : null}
        </View>
        <View style={styles.settings}>
          {filteredSettings.length > 0 ? filteredSettings.map((item, index) => (
            <Pressable key={item.title} onPress={() => openSetting(item.title)} style={[styles.setting, index === filteredSettings.length - 1 && styles.last]} android_ripple={{ color: "rgba(240,90,104,0.08)" }} accessibilityRole="button" accessibilityLabel={item.title === "About LumaMusic" ? "About LumaMusic, opens GitHub" : item.title} accessibilityHint={item.subtitle}>
              <View style={styles.settingIcon}><Ionicons name={item.icon} size={19} color={colors.accent} /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.settingTitle}>{item.title}</Text>
                <Text style={styles.settingSub}>{item.subtitle}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.subtle} />
            </Pressable>
          )) : <View style={styles.emptySettings}><Text style={styles.emptySettingsText}>No settings found for “{settingsQuery}”.</Text></View>}
        </View>
        <View style={styles.footerCard}>
          <Ionicons name="musical-notes" size={16} color={colors.accent} />
          <Text style={styles.footer}>Made for the love of listening.{"\n"}LumaMusic by PauzeDevs</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles(colors: ThemePalette, isDark: boolean) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: 20, paddingBottom: 120 },
  topline: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.mint },
  eyebrow: { color: colors.accent, fontSize: 9, fontWeight: "800", letterSpacing: 1.8 },
  title: { color: colors.text, fontSize: 33, fontWeight: "800", letterSpacing: -1.2, marginTop: 9 },
  intro: { color: colors.muted, fontSize: 12, marginTop: 5, marginBottom: 22 },
  profileCard: { borderRadius: 22, marginBottom: 27 },
  profileCardContent: { padding: 17, flexDirection: "row", alignItems: "center", gap: 13 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.accent, fontSize: 19, fontWeight: "800" },
  name: { color: colors.text, fontSize: 20, fontWeight: "600" },
  nameInput: { color: colors.text, fontSize: 20, fontWeight: "600", paddingVertical: 2 },
  handle: { color: colors.muted, fontSize: 15, marginTop: 1 },
  profileBadge: { width: 30, height: 30, borderRadius: 11, backgroundColor: "rgba(240,90,104,0.1)", alignItems: "center", justifyContent: "center" },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 11, marginTop: 4 },
  sectionTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  sectionMeta: { color: colors.muted, fontSize: 13, fontWeight: "400" },
  nowCard: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 18, padding: 13, flexDirection: "row", alignItems: "center", gap: 11, marginBottom: 27 },
  nowIcon: { width: 39, height: 39, borderRadius: 13, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  nowTitle: { color: colors.text, fontSize: 12, fontWeight: "700" },
  nowSub: { color: colors.muted, fontSize: 10, marginTop: 4 },
  statusPill: { borderRadius: 20, paddingHorizontal: 9, paddingVertical: 5, backgroundColor: colors.surfaceSoft },
  statusPillActive: { backgroundColor: colors.surfaceSoft },
  statusText: { color: colors.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1 },
  settingsSearch: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, marginBottom: 10, borderRadius: 12, backgroundColor: colors.surface },
  settingsSearchInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: 17, paddingVertical: 0 },
  emptySettings: { minHeight: 64, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 },
  emptySettingsText: { color: colors.muted, fontSize: 11, textAlign: "center" },
  settings: { borderRadius: 16, paddingHorizontal: 16, paddingVertical: 2, backgroundColor: colors.surface },
  setting: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  last: { borderBottomWidth: 0 },
  settingIcon: { width: 36, height: 36, borderRadius: 9, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  settingTitle: { color: colors.text, fontSize: 17, fontWeight: "400" },
  settingSub: { color: colors.muted, fontSize: 13, marginTop: 1 },
  footerCard: { marginTop: 25, alignItems: "center", gap: 9, padding: 20, borderRadius: 20, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  footer: { color: colors.subtle, fontSize: 10, textAlign: "center", lineHeight: 17 }
}); }
