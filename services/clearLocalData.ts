import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { useCustomizationStore } from "../store/customization";
import { useLibraryStore } from "../store/library";
import { useListeningStatsStore } from "../store/listeningStats";
import {
  CORRUPT_BACKUP_SUFFIX,
  flushPersistedStores,
  PERSISTED_STORE_KEYS,
  SHARD_KEY_MARKER
} from "../store/persistedStorage";
import { usePlayerStore } from "../store/player";
import { usePreferencesStore } from "../store/preferences";
import { bumpDataGeneration } from "./dataGeneration";
import { deleteMuzoApiKey } from "./muzoKeyStore";
import { deleteOpenRouterApiKey } from "./openRouterKeyStore";
import { clearCrashLog } from "./crashLog";
import { clearLyricsCache } from "./lyrics";
import { clearLyricsTranslationCache } from "./lyricsTranslation";
import { clearMuzoCache } from "./muzoLossless";
import { queryClient } from "./queryClient";
import { clearArtistImageResolvers } from "./recapArtistImage";
import { clearPrefetchQueue } from "./streamPrefetch";
import { clearFailedStreamSources } from "./streamRecovery";
import { clearYouTubeMusicCaches } from "./youtubeMusic";
import { clearTrackAudioFeatures } from "./trackAudioFeatures";
import { clearStreamCache } from "./youtubePlayback";
import { clearMusicVideoMatchCache } from "./youtubeMusicVideoMatch";
import {
  clearNativeAudioLibraryCatalog,
  clearNativeWebViewData,
  pauseNativeAudio
} from "../modules/luma-audio-engine/src";

export type ClearLocalDataReport = {
  filesDeleted: number;
  /** Human-readable leftovers the user should know about. */
  warnings: string[];
};

/**
 * "Clear local data" actually clears local data, completely and without
 * races:
 *
 * 1. The data generation is bumped first. Every async writer that
 *    started before the clear (translation cache writes, import
 *    history, in-flight search/lyrics/stream/video-match fetches,
 *    debounced store persistence, the legacy favourites merge) checks
 *    its captured generation before writing, so nothing resurrects
 *    cleared data when it finishes late.
 * 2. Playback stops and the queue/current track are dropped, so the
 *    stats ticker and recent-history writer cannot re-record the
 *    playing track into the just-cleared stores.
 * 3. Every store is reset, every cache is emptied (queue, search,
 *    artist, browse, Re'cap artist photos, TanStack Query, lyrics,
 *    translations, signed stream URLs, video matches), and every
 *    removal is awaited — including the persistent translation cache,
 *    whose deletion used to be fire-and-forget.
 * 4. Persisted keys, library shards, corrupt backups, legacy
 *    push-notification keys, both BYOK API keys, legacy Spotify
 *    tokens, the crash log, the Android Auto catalog, WebView
 *    cookies/DOM storage, and every file in the managed music/ and
 *    playlist-covers/ folders are removed.
 *
 * Anything that cannot be removed is reported in `warnings`, never
 * hidden: original audio files outside LumaMusic's folders and
 * third-party service logs cannot be erased from here either.
 */
export async function clearAllLocalData(): Promise<ClearLocalDataReport> {
  const warnings: string[] = [];

  // 1. Invalidate every in-flight async writer before touching state.
  bumpDataGeneration();

  // 2. Stop playback and drop the queue/current track first, so no
  //    status tick records progress/history into cleared stores.
  const hadTrack = usePlayerStore.getState().currentTrack !== null;
  usePlayerStore.getState().resetPlayer();
  try {
    await pauseNativeAudio();
  } catch {
    // No native engine in this build (or nothing loaded): only warn
    // when a track was actually loaded and might keep playing.
    if (hadTrack) {
      warnings.push("Playback could not be stopped automatically; pause it manually if it is still playing.");
    }
  }

  // 3. Reset in-memory stores so nothing re-persists cleared data, then
  //    flush: writes queued before the bump are dropped by generation,
  //    in-flight writes land and are removed below.
  useLibraryStore.getState().clearLibrary();
  useListeningStatsStore.getState().clearStats();
  usePreferencesStore.getState().resetPreferences();
  useCustomizationStore.getState().resetCustomization();
  await flushPersistedStores();

  // Cancel in-flight queries and empty the query cache; search/artist/
  // chart results must not outlive the clear in this session.
  try {
    await queryClient.cancelQueries();
    queryClient.clear();
  } catch {
    warnings.push("Some in-memory search results could not be cleared; restart the app to drop them.");
  }

  // In-memory caches: signed stream URLs and everything derived from the
  // library/history being cleared must not outlive it in this session.
  clearStreamCache();
  clearMuzoCache();
  clearLyricsCache();
  clearMusicVideoMatchCache();
  clearFailedStreamSources();
  clearPrefetchQueue();
  clearYouTubeMusicCaches();
  clearArtistImageResolvers();

  // Persistent translation cache: awaited, failures surfaced. (This used
  // to be called without await, so the clear could report success while
  // translated lines were still on disk — or a late write restored them.)
  try {
    await clearLyricsTranslationCache();
  } catch {
    warnings.push("Cached lyric translations could not be removed from device storage.");
  }

  // The BYOK keys live in the platform keystore, outside AsyncStorage.
  if (!(await deleteMuzoApiKey())) {
    warnings.push("Your Muzo API key could not be removed from secure storage.");
  }
  if (!(await deleteOpenRouterApiKey())) {
    warnings.push("Your OpenRouter API key could not be removed from secure storage.");
  }
  // Legacy Spotify OAuth tokens from older builds (account import was
  // removed; public-link import needs no login).
  for (const key of ["lumamusic-spotify-tokens", "lumamusic-spotify-pending-auth"]) {
    try {
      await SecureStore.deleteItemAsync(key);
    } catch {
      warnings.push("A legacy sign-in token could not be removed from secure storage.");
      break;
    }
  }
  // Crash log (may hold error text), persisted Android Auto catalog
  // (synchronous native clear so liked/recent cannot resurrect), and
  // music-video WebView cookies/DOM storage/cache.
  if (!(await clearCrashLog())) {
    warnings.push("The crash log could not be deleted.");
  }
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
  await clearTrackAudioFeatures();

  // Persisted store keys, corrupt backups, and library shards. Shard
  // keys are enumerated so orphaned generations go too.
  const baseKeys = PERSISTED_STORE_KEYS.flatMap((key) => [key, key + CORRUPT_BACKUP_SUFFIX]);
  const removePersistedKeys = async (): Promise<void> => {
    let shardKeys: string[] = [];
    try {
      const allKeys = await AsyncStorage.getAllKeys();
      shardKeys = allKeys.filter((key) =>
        PERSISTED_STORE_KEYS.some((base) => key.startsWith(base + SHARD_KEY_MARKER))
      );
    } catch {
      // Enumeration failed: base keys are still removed below; any
      // orphaned shards are unreadable without their manifest.
    }
    await AsyncStorage.multiRemove([...baseKeys, ...shardKeys]);
  };
  try {
    await removePersistedKeys();
  } catch {
    warnings.push("Some saved settings could not be removed from device storage.");
  }
  // The resets above schedule debounced writes of the now-empty/default
  // state; flush, then remove again so a relaunch starts truly clean.
  await flushPersistedStores();
  try {
    await removePersistedKeys();
  } catch {
    if (!warnings.some((warning) => warning.includes("saved settings"))) {
      warnings.push("Some saved settings could not be removed from device storage.");
    }
  }
  // The catalog sync reacts to the library reset on a debounce; clear
  // the native catalog once more after the flush so an empty-but-present
  // catalog cannot be rewritten from pre-clear state.
  try {
    await clearNativeAudioLibraryCatalog();
  } catch {
    if (!warnings.some((warning) => warning.includes("Android Auto"))) {
      warnings.push("The Android Auto library copy could not be cleared.");
    }
  }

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
  } else {
    warnings.push("Imported files could not be checked for deletion on this device.");
  }

  return { filesDeleted, warnings };
}
