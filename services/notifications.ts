import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import {
  createSerialQueue,
  isExpoPushToken,
  removeServerRegistrationBeforeForgettingToken,
  sanitizeNotificationPreferences,
  type NotificationPreferences
} from "./notificationHelpers";

const TOKEN_STORAGE_KEY = "lumamusic-expo-push-token";
const STATUS_STORAGE_KEY = "lumamusic-push-registration-status";
const RPC_TIMEOUT_MS = 10_000;

export type { NotificationPreferences };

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

async function saveUnavailable(error: PushUnavailableError): Promise<void> {
  await saveStatus({ state: "unavailable", at: Date.now(), reason: error.reason, message: error.message });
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
  const rawUrl = typeof extra?.supabaseUrl === "string" ? extra.supabaseUrl.trim() : "";
  const key = typeof extra?.supabasePublishableKey === "string" ? extra.supabasePublishableKey : "";
  let url = "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") url = parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    url = "";
  }
  if (!url || !key) {
    throw new PushUnavailableError("missing_config", "Push notifications are not configured in this build (missing notification service configuration).");
  }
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

async function callRpc(name: string, body: Record<string, unknown>): Promise<void> {
  const { url, key } = getSupabaseConfig();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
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
    if (controller.signal.aborted) {
      throw new PushUnavailableError("server_failed", "Notification service request timed out. Check your connection and retry.");
    }
    throw new PushUnavailableError("server_failed", "Could not reach the notification service. Check your connection and retry.");
  } finally {
    clearTimeout(timeout);
  }
}

function callRegistrationRpc(token: string, preferences: NotificationPreferences): Promise<void> {
  if (!isExpoPushToken(token)) {
    return Promise.reject(new PushUnavailableError("token_failed", "Couldn't get a valid push token for this device. Please retry."));
  }
  const safe = sanitizeNotificationPreferences(preferences);
  return callRpc("register_device_push_token", {
    p_expo_push_token: token,
    p_platform: Platform.OS,
    p_new_music: safe.newMusic,
    p_artist_releases: safe.artistReleases,
    p_app_announcements: safe.appAnnouncements
  });
}

async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("lumamusic-updates", {
    name: "LumaMusic updates",
    description: "New music and app announcements",
    importance: Notifications.AndroidImportance.DEFAULT,
    vibrationPattern: [0, 180, 100, 180],
    lightColor: "#F04455"
  });
}

async function fetchFreshToken(): Promise<string> {
  const projectId = Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.eas?.projectId;
  if (typeof projectId !== "string" || !projectId) {
    throw new PushUnavailableError("missing_config", "Push notifications are not configured in this build (missing Expo project ID).");
  }
  let token: unknown;
  try {
    const tokenResponse = await Notifications.getExpoPushTokenAsync({ projectId });
    token = tokenResponse?.data;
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
  if (!isExpoPushToken(token)) {
    throw new PushUnavailableError("token_failed", "Couldn't get a valid push token for this device. Please retry.");
  }
  return token.trim();
}

/**
 * Remove this device's registration server-side, then forget the local
 * token. Throws (keeping the token) when the server removal fails, so the
 * unregister can be retried instead of orphaning the server row.
 */
async function unregisterImpl(): Promise<void> {
  const token = await AsyncStorage.getItem(TOKEN_STORAGE_KEY).catch(() => null);
  const removed = await removeServerRegistrationBeforeForgettingToken(
    token,
    (value) => callRpc("unregister_device_push_token", { p_expo_push_token: value }),
    () => AsyncStorage.multiRemove([TOKEN_STORAGE_KEY]).then(() => undefined).catch(() => undefined)
  );
  if (!removed) {
    throw new PushUnavailableError(
      "server_failed",
      "Could not remove this device's push registration from the notification service. It will be retried."
    );
  }
  await saveStatus({ state: "opted_out", at: Date.now() });
}

/**
 * Permission is gone (revoked in system settings, or denied at the prompt):
 * unregister server-side BEFORE forgetting the token. Deleting the token
 * first orphaned the server registration — targeted until the server
 * prune, with no way for the user to unregister it. If the server removal
 * fails the token is kept so the next launch/sync retries it.
 */
async function handlePermissionDenied(): Promise<boolean> {
  let removed = true;
  try {
    await unregisterImpl();
  } catch {
    removed = false;
  }
  await saveStatus({ state: "permission_denied", at: Date.now() });
  return removed;
}

async function registerImpl(
  preferences: NotificationPreferences
): Promise<string | null> {
  // All categories off means opted out: deregister instead of registering a
  // device that would still be targeted by mistake.
  if (!anyCategoryEnabled(preferences)) {
    await unregisterImpl().catch(() => undefined);
    return null;
  }
  try {
    const current = await Notifications.getPermissionsAsync();
    const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
    if (!permission.granted) {
      await handlePermissionDenied();
      return null;
    }
    await ensureAndroidChannel();
    const token = await fetchFreshToken();
    // Store before the RPC so a failed registration can be retried by the
    // next preference sync with the current (not a stale) token. The saved
    // status below still records the failure honestly.
    await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token);
    await callRegistrationRpc(token, preferences);
    await saveStatus({ state: "registered", at: Date.now() });
    return token;
  } catch (error) {
    if (error instanceof PushUnavailableError) await saveUnavailable(error);
    throw error;
  }
}

async function syncImpl(preferences: NotificationPreferences): Promise<void> {
  if (!anyCategoryEnabled(preferences)) {
    await unregisterImpl();
    return;
  }
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) {
    // Permission was revoked: unregister server-side first (keeping the
    // token for a retry if that fails) instead of just dropping it and
    // orphaning the server registration.
    const removed = await handlePermissionDenied();
    if (!removed) {
      throw new PushUnavailableError(
        "server_failed",
        "Notifications are off, but this device's push registration could not be removed from the notification service yet. It will be retried."
      );
    }
    return;
  }
  await ensureAndroidChannel();
  let token: string | null = null;
  try {
    // Always prefer the current token; Expo tokens can rotate, and the
    // previously stored one may no longer reach this device.
    token = await fetchFreshToken();
    await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch (error) {
    const stored = await AsyncStorage.getItem(TOKEN_STORAGE_KEY).catch(() => null);
    token = isExpoPushToken(stored) ? stored.trim() : null;
    if (!token) {
      await AsyncStorage.removeItem(TOKEN_STORAGE_KEY).catch(() => undefined);
      // Never registered (e.g. Firebase missing): syncing would pretend the
      // preference reached the server. Surface the honest state instead.
      if (error instanceof PushUnavailableError) {
        await saveUnavailable(error);
        throw error;
      }
      const status = await getPushRegistrationStatus();
      if (status.state === "unavailable") throw new PushUnavailableError(status.reason, status.message);
      return;
    }
  }
  try {
    await callRegistrationRpc(token, preferences);
  } catch (error) {
    if (error instanceof PushUnavailableError) await saveUnavailable(error);
    throw error;
  }
  await saveStatus({ state: "registered", at: Date.now() });
}

// Serialise every register/sync/unregister so concurrent calls cannot race:
// a slow earlier sync must never overwrite newer preferences on the server,
// and an unregister cannot interleave with a re-register.
const enqueue = createSerialQueue();

export function unregisterPushNotifications(): Promise<void> {
  return enqueue(unregisterImpl);
}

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
    if (!anyCategoryEnabled(safe)) {
      // Respect a full opt-out across launches: make sure no stale server
      // registration survives, and never re-register with defaults.
      await unregisterImpl().catch(() => undefined);
      return;
    }
    const permission = await Notifications.getPermissionsAsync();
    if (permission.granted) {
      await registerImpl(safe);
    } else {
      // Permission was revoked while the app was closed: remove the server
      // registration now (token kept for retry on failure) instead of
      // leaving the device targeted with no way to unregister.
      await handlePermissionDenied();
    }
  });
}
