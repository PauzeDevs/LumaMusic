import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import * as Notifications from "expo-notifications";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState, type ComponentProps } from "react";
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNotificationPreferences } from "../store/notificationPreferences";
import { registerForPushNotifications, syncNotificationPreferences } from "../services/notifications";
import { useTheme } from "../theme/useTheme";

type PermissionState = "loading" | "granted" | "denied" | "undetermined";

export default function NotificationsScreen() {
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const [permission, setPermission] = useState<PermissionState>("loading");
  const [requesting, setRequesting] = useState(false);
  const artistReleases = useNotificationPreferences((state) => state.artistReleases);
  const newMusic = useNotificationPreferences((state) => state.newMusic);
  const appAnnouncements = useNotificationPreferences((state) => state.appAnnouncements);

  const updatePreference = async (key: "newMusic" | "artistReleases" | "appAnnouncements", enabled: boolean) => {
    const setters = useNotificationPreferences.getState();
    if (key === "newMusic") setters.setNewMusic(enabled);
    if (key === "artistReleases") setters.setArtistReleases(enabled);
    if (key === "appAnnouncements") setters.setAppAnnouncements(enabled);
    const state = useNotificationPreferences.getState();
    try {
      await syncNotificationPreferences({
        newMusic: state.newMusic,
        artistReleases: state.artistReleases,
        appAnnouncements: state.appAnnouncements
      });
    } catch (error) {
      Alert.alert("Preference saved on this device", error instanceof Error ? error.message : "Cloud sync failed.");
    }
  };


  const refreshPermission = useCallback(async () => {
    try {
      const current = await Notifications.getPermissionsAsync();
      setPermission(current.granted ? "granted" : current.canAskAgain ? "undetermined" : "denied");
    } catch {
      setPermission("denied");
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void refreshPermission();
  }, [refreshPermission]));

  const enableNotifications = async () => {
    if (requesting) return;
    setRequesting(true);
    try {
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("lumamusic-updates", {
          name: "LumaMusic updates",
          description: "New music, followed-artist releases and app announcements",
          importance: Notifications.AndroidImportance.DEFAULT,
          vibrationPattern: [0, 180, 100, 180],
          lightColor: colors.accent
        });
      }
      const current = await Notifications.getPermissionsAsync();
      const result = current.granted ? current : await Notifications.requestPermissionsAsync();
      setPermission(result.granted ? "granted" : result.canAskAgain ? "undetermined" : "denied");
      if (result.granted) {
        const state = useNotificationPreferences.getState();
        await registerForPushNotifications({ newMusic: state.newMusic, artistReleases: state.artistReleases, appAnnouncements: state.appAnnouncements });
      }
      if (!result.granted && !result.canAskAgain) {
        Alert.alert("Notifications are disabled", "Allow LumaMusic notifications in your device settings to receive alerts.", [
          { text: "Not now", style: "cancel" },
          { text: "Open settings", onPress: () => { void Linking.openSettings(); } }
        ]);
      }
    } catch (error) {
      Alert.alert("Couldn't enable notifications", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setRequesting(false);
    }
  };

  const statusLabel = permission === "loading" ? "Checking permission…" :
    permission === "granted" ? "Allowed on this device" :
    permission === "denied" ? "Blocked in device settings" : "Permission not requested";

  const SettingRow = ({ icon, title, description, value, onChange }: {
    icon: ComponentProps<typeof Ionicons>["name"]; title: string; description: string;
    value: boolean; onChange: (next: boolean) => void;
  }) => (
    <View style={styles.settingRow}>
      <View style={styles.settingIcon}><Ionicons name={icon} size={19} color={colors.accent} /></View>
      <View style={styles.settingCopy}>
        <Text style={styles.settingTitle}>{title}</Text>
        <Text style={styles.settingDescription}>{description}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ false: colors.surfaceSoft, true: colors.accent }} thumbColor="#FFFFFF" />
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.back} accessibilityRole="button" accessibilityLabel="Go back">
          <Ionicons name="chevron-back" size={24} color={colors.accent} />
          <Text style={styles.backText}>Profile</Text>
        </Pressable>
        <Text style={styles.title}>Notifications</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.permissionCard}>
          <View style={styles.permissionIcon}><Ionicons name="notifications-outline" size={23} color={colors.accent} /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.permissionTitle}>{permission === "granted" ? "Notifications are allowed" : "Turn on notifications"}</Text>
            <Text style={styles.permissionDescription}>{statusLabel}</Text>
          </View>
          {permission === "granted" ? <Ionicons name="checkmark-circle" size={22} color={colors.mint} /> : null}
          {permission !== "granted" ? (
            <Pressable disabled={requesting || permission === "loading"} onPress={enableNotifications} style={styles.enableButton}>
              <Text style={styles.enableText}>{requesting ? "Please wait…" : permission === "denied" ? "Settings" : "Enable"}</Text>
            </Pressable>
          ) : null}
        </View>

        <Text style={styles.sectionTitle}>Your Music</Text>
        <View style={styles.group}>
          <SettingRow icon="disc-outline" title="New music" description="Highlights and newly added music" value={newMusic} onChange={(enabled) => { void updatePreference("newMusic", enabled); }} />
          <View style={styles.separator} />
          <SettingRow icon="person-outline" title="Followed artists" description="New releases from artists you follow" value={artistReleases} onChange={(enabled) => { void updatePreference("artistReleases", enabled); }} />
        </View>

        <Text style={styles.sectionTitle}>From LumaMusic</Text>
        <View style={styles.group}>
          <SettingRow icon="megaphone-outline" title="App announcements" description="Important news, features and app updates" value={appAnnouncements} onChange={(enabled) => { void updatePreference("appAnnouncements", enabled); }} />
        </View>

        <View style={styles.infoCard}>
          <Ionicons name="information-circle-outline" size={19} color={colors.muted} />
          <Text style={styles.infoText}>Your preferences sync to LumaMusic's notification service. Remote alerts are sent when new music or app announcements are published.</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function makeStyles(c: ReturnType<typeof useTheme>["colors"]) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.background },
    header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
    back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingBottom: 6 },
    backText: { color: c.accent, fontSize: 17 },
    title: { color: c.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
    content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 40 },
    permissionCard: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, borderRadius: 16, backgroundColor: c.surface, marginBottom: 24 },
    permissionIcon: { width: 36, alignItems: "center", justifyContent: "center" },
    permissionTitle: { color: c.text, fontSize: 17 },
    permissionDescription: { color: c.muted, fontSize: 15, marginTop: 2 },
    enableButton: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, backgroundColor: c.surfaceSoft },
    enableText: { color: c.accent, fontSize: 17, fontWeight: "600" },
    sectionTitle: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginTop: 20, marginBottom: 10 },
    group: { borderRadius: 16, backgroundColor: c.surface, paddingHorizontal: 16 },
    settingRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
    settingIcon: { width: 30, alignItems: "center", justifyContent: "center" },
    settingCopy: { flex: 1 },
    settingTitle: { color: c.text, fontSize: 17 },
    settingDescription: { color: c.muted, fontSize: 15, lineHeight: 20, marginTop: 2 },
    separator: { height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginLeft: 42 },
    infoCard: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 20 },
    infoText: { color: c.muted, flex: 1, fontSize: 13, lineHeight: 18 }
  });
}
