import AsyncStorage from "@react-native-async-storage/async-storage";
import { createJSONStorage, type StateStorage } from "zustand/middleware";

/**
 * Shared persistence layer for every zustand store.
 *
 * Fixes applied uniformly instead of per-store:
 * - Writes are debounced/coalesced. Slider drags and the listening-stats
 *   ticker used to serialize and write the whole store to AsyncStorage on
 *   every tick; now only the latest value is written, at most once per
 *   debounce window, and writes are chained so a slow write can never be
 *   overwritten by an older one finishing later.
 * - Every payload is size-capped before it reaches AsyncStorage (Android's
 *   default AsyncStorage database cap is ~6 MB for the whole app). An
 *   oversized payload is refused and reported instead of failing opaquely
 *   inside SQLite and silently losing the update.
 * - Corrupt / oversized / wrong-shape payloads found on read are moved to a
 *   single `<name>.corrupt-backup` key (bounded) and the store starts from
 *   defaults, instead of zustand logging and keeping half-parsed state.
 * - Write failures are recorded and surfaced (see getPersistErrors) instead
 *   of being swallowed by zustand's fire-and-forget persistence.
 */

export type PersistError = { store: string; message: string; at: number };

const persistErrors = new Map<string, PersistError>();
const errorListeners = new Set<() => void>();

function recordError(store: string, error: unknown) {
  persistErrors.set(store, {
    store,
    message: error instanceof Error ? error.message : String(error),
    at: Date.now()
  });
  errorListeners.forEach((listener) => listener());
}

function clearError(store: string) {
  if (persistErrors.delete(store)) errorListeners.forEach((listener) => listener());
}

export function getPersistErrors(): PersistError[] {
  return [...persistErrors.values()];
}

export function subscribePersistErrors(listener: () => void): () => void {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}

export type StorageBackend = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

export function utf8ByteLength(value: string): number {
  // Hermes/RN and Node both provide TextEncoder in supported versions.
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  return unescape(encodeURIComponent(value)).length;
}

const BACKUP_MAX_BYTES = 256 * 1024;
export const CORRUPT_BACKUP_SUFFIX = ".corrupt-backup";

export type DebouncedStorage = StateStorage & { flush: () => Promise<void> };

const flushers = new Set<() => Promise<void>>();

/** Flush every pending debounced write (call when the app backgrounds). */
export async function flushPersistedStores(): Promise<void> {
  await Promise.all([...flushers].map((flush) => flush().catch(() => undefined)));
}

export function createDebouncedStateStorage(options: {
  name: string;
  maxBytes: number;
  debounceMs?: number;
  backend?: StorageBackend;
}): DebouncedStorage {
  const backend = options.backend ?? AsyncStorage;
  const debounceMs = options.debounceMs ?? 400;
  let pending: { key: string; value: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Writes are held until the first hydration read settles. If storage is
  // slow (>4s gate timeout) the UI ungates with default state; persisting
  // those defaults would overwrite the user's stored library before the
  // late hydration lands. The held write coalesces with the post-hydration
  // write zustand issues after merging, so nothing real is lost.
  let hydrationReadStarted = false;
  let hydrationReadSettled = false;
  let heldWriteTimer: ReturnType<typeof setTimeout> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  let waiters: Array<() => void> = [];

  const settleWaiters = () => {
    const current = waiters;
    waiters = [];
    current.forEach((resolve) => resolve());
  };

  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (hydrationReadStarted && !hydrationReadSettled) return writeChain;
    const job = pending;
    pending = null;
    if (!job) return writeChain;
    writeChain = writeChain.then(async () => {
      try {
        await backend.setItem(job.key, job.value);
        clearError(options.name);
      } catch (error) {
        recordError(options.name, error);
      } finally {
        settleWaiters();
      }
    });
    return writeChain;
  };
  flushers.add(flush);

  return {
    flush,
    getItem: async (key) => {
      hydrationReadStarted = true;
      let raw: string | null;
      try {
        raw = await backend.getItem(key);
      } catch (error) {
        recordError(options.name, error);
        hydrationReadSettled = true;
        return null;
      } finally {
        if (!hydrationReadSettled) {
          hydrationReadSettled = true;
          // Release any held write after zustand's merge continuation has
          // had a chance to replace it with the hydrated state.
          if (pending && !timer) timer = setTimeout(() => void flush(), debounceMs);
        }
      }
      if (raw === null) return null;
      const corrupt = (reason: string) => {
        recordError(options.name, new Error(reason));
        // Keep one bounded copy for diagnosis/recovery, then start clean.
        const backup = utf8ByteLength(raw) > BACKUP_MAX_BYTES ? raw.slice(0, BACKUP_MAX_BYTES) : raw;
        void backend.setItem(key + CORRUPT_BACKUP_SUFFIX, backup).catch(() => undefined);
        void backend.removeItem(key).catch(() => undefined);
        return null;
      };
      if (utf8ByteLength(raw) > options.maxBytes) {
        return corrupt("Saved data was larger than the safe limit and was reset. A backup copy was kept on this device.");
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return corrupt("Saved data was corrupted and was reset. A backup copy was kept on this device.");
        }
        const envelope = parsed as Record<string, unknown>;
        if (!("state" in envelope) || typeof envelope.state !== "object" || envelope.state === null) {
          return corrupt("Saved data had an unexpected shape and was reset. A backup copy was kept on this device.");
        }
      } catch {
        return corrupt("Saved data was corrupted and was reset. A backup copy was kept on this device.");
      }
      return raw;
    },
    setItem: (key, value) => {
      if (utf8ByteLength(value) > options.maxBytes) {
        recordError(
          options.name,
          new Error("This collection is too large to save safely on this device. Remove some items; the last saved copy was kept.")
        );
        return Promise.resolve();
      }
      pending = { key, value };
      if (timer) clearTimeout(timer);
      const done = new Promise<void>((resolve) => waiters.push(resolve));
      if (hydrationReadStarted && !hydrationReadSettled && !heldWriteTimer) {
        heldWriteTimer = setTimeout(() => {
          if (!hydrationReadSettled) {
            recordError(options.name, new Error("Saved data is taking unusually long to load, so changes are being held instead of overwriting it."));
          }
        }, 10_000);
      }
      timer = setTimeout(() => void flush(), debounceMs);
      return done;
    },
    removeItem: async (key) => {
      if (pending?.key === key) pending = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      settleWaiters();
      await writeChain.catch(() => undefined);
      try {
        await backend.removeItem(key);
      } catch (error) {
        recordError(options.name, error);
      }
    }
  };
}

/** zustand JSON storage backed by the debounced/capped layer above. */
export function persistedJSONStorage<T = unknown>(name: string, maxBytes: number, debounceMs?: number) {
  return createJSONStorage<T>(() => createDebouncedStateStorage({ name, maxBytes, debounceMs }));
}

/** Per-store caps; the sum stays under Android AsyncStorage's ~6 MB ceiling. */
export const STORE_MAX_BYTES = {
  library: 2_500_000,
  listeningStats: 1_500_000,
  customization: 512_000,
  preferences: 64_000
} as const;

/** Favourite-artist markers (app/artist/[id].tsx); not a zustand store. */
export const FAVOURITE_ARTISTS_KEY = "luma:favouriteArtists:v1";

/** Keys that "clear local data" must remove, including corrupt backups. */
export const PERSISTED_STORE_KEYS = [
  "lumamusic-library",
  "lumamusic-preferences",
  "lumamusic-customization",
  "lumamusic-listening-stats-v1",
  // Legacy push-notification keys (feature removed): clear-data must
  // still wipe them on upgraded installs.
  "lumamusic-notification-preferences",
  "lumamusic-expo-push-token",
  "lumamusic-push-registration-status",
  // Legacy favourite-artists key (pre-library-store builds): clear-data
  // must remove it too, or favourites resurrect on the next launch.
  FAVOURITE_ARTISTS_KEY,
  // Import history + timelines (on-device only).
  "lumamusic-import-history",
  // Measured BPM/energy catalogue for Automix (on-device only).
  "lumamusic-track-audio-features-v1"
] as const;
