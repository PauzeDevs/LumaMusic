import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { readBoundedText } from "./boundedResponse";
import {
  createSerialQueue,
  isExpoPushToken,
  sanitizeNotificationPreferences,
  type NotificationPreferences
} from "./notificationHelpers";

const TOKEN_STORAGE_KEY = "lumamusic-expo-push-token";
const RPC_TIMEOUT_MS = 10_000;

export type { NotificationPreferences };

function getSupabaseConfig() {
  const extra = Constants.expoConfig?.extra;
  const rawUrl = typeof extra?.supabaseUrl === "string" ? extra.supabaseUrl.trim() : "";
  const key = typeof extra?.supabasePublishableKey === "string" ? extra.supabasePublishableKey : "";
  let url = "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") url = parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    url = "";
  }
  if (!url || !key) throw new Error("Supabase notification configuration is missing.");
  return { url, key };
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false
  })
});

async function callRegistrationRpc(
  token: string,
  preferences: NotificationPreferences
): Promise<void> {
  if (!isExpoPushToken(token)) throw new Error("Invalid Expo push token.");
  const { url, key } = getSupabaseConfig();
  const safe = sanitizeNotificationPreferences(preferences);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/rest/v1/rpc/register_device_push_token`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        p_expo_push_token: token.trim(),
        p_platform: Platform.OS,
        p_new_music: safe.newMusic,
        p_artist_releases: safe.artistReleases,
        p_app_announcements: safe.appAnnouncements
      })
    });
    if (!response.ok) {
      // Bounded, truncated detail only; never echo an unbounded body.
      let detail = "";
      try {
        detail = (await readBoundedText(response, 4096, "Notification registration")).slice(0, 200);
      } catch {
        detail = "";
      }
      throw new Error(
        `Notification registration failed (${response.status})${detail ? `: ${detail}` : ""}`
      );
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Notification registration timed out. Check your connection and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function getProjectId(): string | null {
  const projectId = Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.eas?.projectId;
  return typeof projectId === "string" && projectId ? projectId : null;
}

async function fetchFreshToken(): Promise<string> {
  const projectId = getProjectId();
  if (!projectId) throw new Error("Expo project ID is missing from the app configuration.");
  try {
    const tokenResponse = await Notifications.getExpoPushTokenAsync({ projectId });
    const token = tokenResponse?.data;
    if (!isExpoPushToken(token)) throw new Error("Expo returned an invalid push token.");
    return token.trim();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const firebaseNotConfigured =
      /FirebaseApp.*not initialized|Unable to get Firebase Messaging instance|googleServicesFile|Firebase Messaging/i.test(detail);
    if (Platform.OS === "android" && firebaseNotConfigured) {
      throw new Error(
        "Android push notifications are not configured in this build. The app needs its Firebase Android google-services.json for package dev.pauze.lumamusic, added as android.googleServicesFile in app.json, then rebuilt. Device notification permission is already separate and does not enable remote push by itself."
      );
    }
    throw error;
  }
}

async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("lumamusic-updates", {
    name: "LumaMusic updates",
    description: "New music, followed-artist releases and app announcements",
    importance: Notifications.AndroidImportance.DEFAULT,
    vibrationPattern: [0, 180, 100, 180],
    lightColor: "#F04455"
  });
}

async function registerImpl(
  preferences: NotificationPreferences
): Promise<string | null> {
  const current = await Notifications.getPermissionsAsync();
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
  if (!permission.granted) {
    await AsyncStorage.removeItem(TOKEN_STORAGE_KEY).catch(() => undefined);
    return null;
  }
  await ensureAndroidChannel();
  const token = await fetchFreshToken();
  // Store before the RPC so a failed registration can be retried by the
  // next preference sync with the current (not a stale) token.
  await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token);
  await callRegistrationRpc(token, preferences);
  return token;
}

async function syncImpl(preferences: NotificationPreferences): Promise<void> {
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) {
    // Permission was revoked: the stored token is stale, drop it instead
    // of syncing preferences for a device that cannot receive pushes.
    await AsyncStorage.removeItem(TOKEN_STORAGE_KEY).catch(() => undefined);
    return;
  }
  await ensureAndroidChannel();
  let token: string | null = null;
  try {
    // Always prefer the current token; Expo tokens can rotate, and the
    // previously stored one may no longer reach this device.
    token = await fetchFreshToken();
    await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    const stored = await AsyncStorage.getItem(TOKEN_STORAGE_KEY);
    token = isExpoPushToken(stored) ? stored.trim() : null;
    if (!token) {
      await AsyncStorage.removeItem(TOKEN_STORAGE_KEY).catch(() => undefined);
      return;
    }
  }
  await callRegistrationRpc(token, preferences);
}

// Serialise every register/sync so concurrent calls cannot race: a slow
// earlier sync must never overwrite newer preferences on the server.
const enqueue = createSerialQueue();

export function registerForPushNotifications(
  preferences: NotificationPreferences
): Promise<string | null> {
  const safe = sanitizeNotificationPreferences(preferences);
  return enqueue(() => registerImpl(safe));
}

export function syncNotificationPreferences(
  preferences: NotificationPreferences
): Promise<void> {
  const safe = sanitizeNotificationPreferences(preferences);
  return enqueue(() => syncImpl(safe));
}

export function registerIfAlreadyAllowed(
  preferences: NotificationPreferences
): Promise<void> {
  const safe = sanitizeNotificationPreferences(preferences);
  return enqueue(async () => {
    const permission = await Notifications.getPermissionsAsync();
    if (permission.granted) await registerImpl(safe);
  });
}
