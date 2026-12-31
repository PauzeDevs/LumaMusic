import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { useCustomizationStore } from "../store/customization";
import { useLibraryStore } from "../store/library";
import { useListeningStatsStore } from "../store/listeningStats";
import { useNotificationPreferences } from "../store/notificationPreferences";
import {
  CORRUPT_BACKUP_SUFFIX,
  flushPersistedStores,
  PERSISTED_STORE_KEYS
} from "../store/persistedStorage";
import { usePreferencesStore } from "../store/preferences";
import { unregisterPushNotifications } from "./notifications";
import { deleteMuzoApiKey } from "./muzoKeyStore";
import { clearCrashLog } from "./crashLog";
import { clearLyricsCache } from "./lyrics";
import { clearLyricsTranslationCache } from "./lyricsTranslation";
import { clearMuzoCache } from "./muzoLossless";
import { clearFailedStreamSources } from "./streamRecovery";
import { clearStreamCache } from "./youtubePlayback";
import { clearMusicVideoMatchCache } from "./youtubeMusicVideoMatch";
import {
  clearNativeAudioLibraryCatalog,
  clearNativeWebViewData
} from "../modules/luma-audio-engine/src";

export type ClearLocalDataReport = {
  /** True when the server registration was removed (or none existed). */
  serverRegistrationRemoved: boolean;
  filesDeleted: number;
  /** Human-readable leftovers the user should know about. */
  warnings: string[];
};

/**
 * "Clear local data" actually clears local data:
 * library, history, stats, preferences, customization/extensions,
 * notification preferences (turned off, never reset to opted-in), the push
 * token + its server registration, corrupt-data backups, favourite
 * artists, the crash log, the persisted Android Auto catalog, WebView
 * cookies/DOM storage, in-memory caches (signed stream URLs, lyrics,
 * translations, video matches), and every file in the managed music/ and
 * playlist-covers/ folders.
 *
 * What it cannot remove is reported, not hidden: original audio files
 * outside LumaMusic's folders, the server row if the device is offline, and
 * third-party service logs.
 */
export async function clearAllLocalData(): Promise<ClearLocalDataReport> {
  const warnings: string[] = [];

  let serverRegistrationRemoved = true;
  try {
    await unregisterPushNotifications();
  } catch {
    serverRegistrationRemoved = false;
    warnings.push(
      "Your push registration could not be removed from the notification service (you may be offline). It will expire on the server, and no new alerts can be targeted from this device once the local token is gone."
    );
  }

  // Reset in-memory stores first so nothing re-persists cleared data.
  useLibraryStore.getState().clearLibrary();
  useListeningStatsStore.getState().clearStats();
  usePreferencesStore.getState().resetPreferences();
  useCustomizationStore.getState().resetCustomization();
  useNotificationPreferences.getState().disableAll();
  await flushPersistedStores();
  // The Muzo key lives in the platform keystore, outside AsyncStorage.
  await deleteMuzoApiKey();
  // Crash log (may hold error text), persisted Android Auto catalog
  // (synchronous native clear so liked/recent cannot resurrect), and
  // music-video WebView cookies/DOM storage/cache.
  await clearCrashLog().catch(() => undefined);
  try {
    await clearNativeAudioLibraryCatalog();
  } catch {
    warnings.push("The Android Auto library copy could not be cleared.");
  }
  try {
    await clearNativeWebViewData();
  } catch {
    warnings.push("WebView cookies and site data could not be cleared.");
  }
  // In-memory caches: signed stream URLs and everything derived from the
  // library/history being cleared must not outlive it in this session.
  clearStreamCache();
  clearMuzoCache();
  clearLyricsCache();
  clearLyricsTranslationCache();
  clearMusicVideoMatchCache();
  clearFailedStreamSources();

  const keys = PERSISTED_STORE_KEYS.flatMap((key) => [key, key + CORRUPT_BACKUP_SUFFIX]);
  try {
    await AsyncStorage.multiRemove(keys);
  } catch {
    warnings.push("Some saved settings could not be removed from device storage.");
  }
  // The resets above schedule debounced writes of the now-empty/default
  // state; flush, then remove again so a relaunch starts truly clean.
  await flushPersistedStores();
  await AsyncStorage.multiRemove(keys).catch(() => undefined);
  // Notification preferences are the one deliberate exception: persist the
  // all-off state so clearing data never silently re-opts the user in on
  // the next launch (fresh-install defaults are on).
  useNotificationPreferences.getState().disableAll();
  await flushPersistedStores();

  let filesDeleted = 0;
  const documentDirectory = FileSystem.documentDirectory;
  if (documentDirectory) {
    for (const folder of ["music", "playlist-covers"]) {
      const directory = documentDirectory + folder + "/";
      try {
        const info = await FileSystem.getInfoAsync(directory);
        if (!info.exists) continue;
        const files = await FileSystem.readDirectoryAsync(directory);
        for (const filename of files) {
          // readDirectoryAsync returns bare names; refuse anything that
          // looks like a path before deleting.
          if (!filename || filename.includes("/") || filename.includes("\\") || filename === "." || filename === "..") continue;
          await FileSystem.deleteAsync(directory + filename, { idempotent: true });
          filesDeleted += 1;
        }
      } catch {
        warnings.push(`Some files in LumaMusic's ${folder} folder could not be deleted.`);
      }
    }
  }

  return { serverRegistrationRemoved, filesDeleted, warnings };
}
