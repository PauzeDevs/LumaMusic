// Lazy require so unit tests can import the planner without React Native.
/* eslint-disable @typescript-eslint/no-require-imports */
const SecureStore = (): typeof import("expo-secure-store") => require("expo-secure-store");

/**
 * The user's own OpenRouter API key (BYOK, like the Muzo key) lives in the
 * platform keystore — never in AsyncStorage preferences, never logged,
 * never committed, never sent anywhere except OpenRouter's API.
 */
const KEY_NAME = "lumamusic-openrouter-api-key";

let cachedKey: string | null | undefined;

export function isPlausibleOpenRouterKey(key: string | null | undefined): key is string {
  return typeof key === "string" && /^sk-or-[A-Za-z0-9_-]{16,}$/.test(key.trim());
}

export async function getOpenRouterApiKey(): Promise<string | null> {
  if (cachedKey !== undefined) return cachedKey;
  try {
    const stored = await SecureStore().getItemAsync(KEY_NAME);
    cachedKey = isPlausibleOpenRouterKey(stored) ? stored.trim() : null;
  } catch {
    cachedKey = null;
  }
  return cachedKey;
}

export async function hasOpenRouterApiKey(): Promise<boolean> {
  return (await getOpenRouterApiKey()) !== null;
}

export async function setOpenRouterApiKey(key: string): Promise<boolean> {
  const trimmed = key.trim();
  if (!isPlausibleOpenRouterKey(trimmed)) return false;
  try {
    await SecureStore().setItemAsync(KEY_NAME, trimmed);
  } catch {
    return false;
  }
  cachedKey = trimmed;
  return true;
}

export async function deleteOpenRouterApiKey(): Promise<boolean> {
  cachedKey = null;
  try {
    await SecureStore().deleteItemAsync(KEY_NAME);
    return true;
  } catch {
    // Keystore unavailable: report it so clear-local-data can warn
    // instead of claiming the key is gone.
    return false;
  }
}
