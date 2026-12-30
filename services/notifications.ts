import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

const TOKEN_STORAGE_KEY = "lumamusic-expo-push-token";
const STATUS_STORAGE_KEY = "lumamusic-push-registration-status";
const REQUEST_TIMEOUT_MS = 15_000;

export type NotificationPreferences = {
  newMusic: boolean;
  artistReleases: boolean;
  appAnnouncements: boolean;
};

export const anyCategoryEnabled = (preferences: NotificationPreferences) =>
  preferences.newMusic || preferences.artistReleases || preferences.appAnnouncements;

/**
 * Honest push state. Device permission alone does NOT mean remote push
 * works: on Android it also needs Firebase (google-services.json) in the
 * build, an Expo push token, and a successful server registration. The UI
 * must never show "Allowed" as if alerts will arrive when any step failed.
 */
export type PushRegistrationStatus =
  | { state: "registered"; at: number }
  | { state: "unavailable"; at: number; reason: "firebase_not_configured" | "missing_config" | "token_failed" | "server_failed"; message: string }
  | { state: "permission_denied"; at: number }
  | { state: "opted_out"; at: number }
  | { state: "unknown"; at: number };

export class PushUnavailableError extends Error {
  readonly reason: Extract<PushRegistrationStatus, { state: "unavailable" }>["reason"];
  constructor(reason: PushUnavailableError["reason"], message: string) {
    super(message);
    this.name = "PushUnavailableError";
    this.reason = reason;
  }
}

async function saveStatus(status: PushRegistrationStatus): Promise<void> {
  try {
    await AsyncStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify(status));
  } catch {
    // Status is advisory UI state; failing to persist it must not fail registration.
  }
}

export async function getPushRegistrationStatus(): Promise<PushRegistrationStatus> {
  try {
    const [raw, token] = await Promise.all([
      AsyncStorage.getItem(STATUS_STORAGE_KEY),
      AsyncStorage.getItem(TOKEN_STORAGE_KEY)
    ]);
    if (raw) {
      const parsed = JSON.parse(raw) as PushRegistrationStatus;
      if (parsed && typeof parsed.state === "string" && typeof parsed.at === "number") {
        // A stored token is the ground truth for "registered".
        if (parsed.state === "registered" && !token) return { state: "unknown", at: parsed.at };
        return parsed;
      }
    }
    if (token) return { state: "registered", at: 0 };
  } catch {
    // fall through
  }
  return { state: "unknown", at: 0 };
}

function getSupabaseConfig() {
  const extra = Constants.expoConfig?.extra;
  const url = extra?.supabaseUrl as string | undefined;
  const key = extra?.supabasePublishableKey as string | undefined;
  if (!url || !key || !/^https:\/\//.test(url)) {
    throw new PushUnavailableError("missing_config", "Push notifications are not configured in this build (missing notification service configuration).");
  }
  return { url: url.replace(/\/$/, ""), key };
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false
  })
});

async function callRpc(name: string, body: Record<string, unknown>): Promise<void> {
  const { url, key } = getSupabaseConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      // Do not echo the server body into UI/logs; it can contain internals.
      throw new PushUnavailableError("server_failed", `Notification service request failed (${response.status}). Please retry.`);
    }
  } catch (error) {
    if (error instanceof PushUnavailableError) throw error;
    throw new PushUnavailableError("server_failed", "Could not reach the notification service. Check your connection and retry.");
  } finally {
    clearTimeout(timer);
  }
}

const callRegistrationRpc = (token: string, preferences: NotificationPreferences) =>
  callRpc("register_device_push_token", {
    p_expo_push_token: token,
    p_platform: Platform.OS,
    p_new_music: preferences.newMusic,
    p_artist_releases: preferences.artistReleases,
    p_app_announcements: preferences.appAnnouncements
  });

/** Remove this device's registration server-side and forget the local token. */
export async function unregisterPushNotifications(): Promise<void> {
  const token = await AsyncStorage.getItem(TOKEN_STORAGE_KEY).catch(() => null);
  if (token) {
    await callRpc("unregister_device_push_token", { p_expo_push_token: token });
  }
  await AsyncStorage.multiRemove([TOKEN_STORAGE_KEY]).catch(() => undefined);
  await saveStatus({ state: "opted_out", at: Date.now() });
}

export async function registerForPushNotifications(
  preferences: NotificationPreferences
): Promise<string | null> {
  // All categories off means opted out: deregister instead of registering a
  // device that would still be targeted by mistake.
  if (!anyCategoryEnabled(preferences)) {
    await unregisterPushNotifications().catch(() => undefined);
    return null;
  }
  try {
    const current = await Notifications.getPermissionsAsync();
    const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
    if (!permission.granted) {
      await saveStatus({ state: "permission_denied", at: Date.now() });
      return null;
    }

    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("lumamusic-updates", {
        name: "LumaMusic updates",
        description: "New music and app announcements",
        importance: Notifications.AndroidImportance.DEFAULT,
        vibrationPattern: [0, 180, 100, 180],
        lightColor: "#F04455"
      });
    }

    const projectId = Constants.easConfig?.projectId ??
      Constants.expoConfig?.extra?.eas?.projectId;
    if (!projectId) {
      throw new PushUnavailableError("missing_config", "Push notifications are not configured in this build (missing Expo project ID).");
    }

    let token: string;
    try {
      const tokenResponse = await Notifications.getExpoPushTokenAsync({ projectId });
      token = tokenResponse.data;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const firebaseNotConfigured =
        /FirebaseApp.*not initialized|Unable to get Firebase Messaging instance|googleServicesFile|Firebase Messaging|Default FirebaseApp/i.test(detail);
      if (Platform.OS === "android" && firebaseNotConfigured) {
        // No fake config is shipped: this needs the owner's real Firebase
        // file. See supabase/NOTIFICATION_SETUP.md ("Android / Firebase").
        throw new PushUnavailableError(
          "firebase_not_configured",
          "Remote push isn't available in this Android build yet: it was built without Firebase configuration (google-services.json). Device permission alone can't enable remote alerts. This needs a new build from the app owner — retrying won't fix it until then."
        );
      }
      throw new PushUnavailableError("token_failed", "Couldn't get a push token for this device. Please retry.");
    }
    if (!/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/.test(token)) {
      throw new PushUnavailableError("token_failed", "Couldn't get a valid push token for this device. Please retry.");
    }
    await callRegistrationRpc(token, preferences);
    await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token);
    await saveStatus({ state: "registered", at: Date.now() });
    return token;
  } catch (error) {
    if (error instanceof PushUnavailableError) {
      await saveStatus({ state: "unavailable", at: Date.now(), reason: error.reason, message: error.message });
    }
    throw error;
  }
}

export async function syncNotificationPreferences(
  preferences: NotificationPreferences
): Promise<void> {
  if (!anyCategoryEnabled(preferences)) {
    await unregisterPushNotifications();
    return;
  }
  const token = await AsyncStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    // Never registered (e.g. Firebase missing): syncing would pretend the
    // preference reached the server. Surface the honest state instead.
    const status = await getPushRegistrationStatus();
    if (status.state === "unavailable") throw new PushUnavailableError(status.reason, status.message);
    return;
  }
  await callRegistrationRpc(token, preferences);
  await saveStatus({ state: "registered", at: Date.now() });
}

export async function registerIfAlreadyAllowed(
  preferences: NotificationPreferences
): Promise<void> {
  if (!anyCategoryEnabled(preferences)) {
    // Respect a full opt-out across launches: make sure no stale server
    // registration survives, and never re-register with defaults.
    await unregisterPushNotifications().catch(() => undefined);
    return;
  }
  const permission = await Notifications.getPermissionsAsync();
  if (permission.granted) await registerForPushNotifications(preferences);
}
