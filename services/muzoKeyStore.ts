import * as SecureStore from "expo-secure-store";
import { clearMuzoCache, isPlausibleMuzoKey } from "./muzoLossless";

/**
 * The Muzo API key lives in the platform keystore (Android Keystore /
 * iOS Keychain via expo-secure-store), never in AsyncStorage preferences,
 * never logged, never committed. Only this module reads or writes it.
 */
const KEY_NAME = "lumamusic-muzo-api-key";

let cachedKey: string | null | undefined;

export async function getMuzoApiKey(): Promise<string | null> {
  if (cachedKey !== undefined) return cachedKey;
  try {
    const stored = await SecureStore.getItemAsync(KEY_NAME);
    cachedKey = isPlausibleMuzoKey(stored) ? stored.trim() : null;
  } catch {
    cachedKey = null;
  }
  return cachedKey;
}

export async function hasMuzoApiKey(): Promise<boolean> {
  return (await getMuzoApiKey()) !== null;
}

/** Returns false when the key shape is wrong or the keystore write failed. */
export async function setMuzoApiKey(key: string): Promise<boolean> {
  const trimmed = key.trim();
  if (!isPlausibleMuzoKey(trimmed)) return false;
  try {
    await SecureStore.setItemAsync(KEY_NAME, trimmed);
  } catch {
    return false;
  }
  cachedKey = trimmed;
  clearMuzoCache();
  return true;
}

export async function deleteMuzoApiKey(): Promise<boolean> {
  cachedKey = null;
  clearMuzoCache();
  try {
    await SecureStore.deleteItemAsync(KEY_NAME);
    return true;
  } catch {
    // Keystore unavailable: report it so clear-local-data can warn
    // instead of claiming the key is gone.
    return false;
  }
}
