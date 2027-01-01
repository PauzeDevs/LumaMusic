import AsyncStorage from "@react-native-async-storage/async-storage";
import { createJSONStorage, type StateStorage } from "zustand/middleware";
import { getDataGeneration, isCurrentDataGeneration } from "../services/dataGeneration";

/**
 * Shared persistence layer for every zustand store.
 *
 * Fixes applied uniformly instead of per-store:
 * - Writes are debounced/coalesced. Slider drags and the listening-stats
 *   ticker used to serialize and write the whole store to AsyncStorage on
 *   every tick; now only the latest value is written, at most once per
 *   debounce window, and writes are chained so a slow write can never be
 *   overwritten by an older one finishing later.
 * - Large payloads are sharded. Android AsyncStorage cannot read a
 *   single entry much past ~2 MB (CursorWindow), so the old 2.5 MB
 *   library cap both refused saves in-session (in-memory library then
 *   silently diverged from disk until relaunch reverted it) and could
 *   write entries too big to read back. Stores with a shard size split
 *   their payload into bounded entries behind a manifest; the manifest
 *   flips only after every shard of the new generation is written, so a
 *   crash mid-write still reads the previous complete copy.
 * - Every payload is size-capped before it reaches AsyncStorage. An
 *   oversized payload is refused and reported (getPersistErrors, shown
 *   in-app) instead of failing opaquely inside SQLite and silently
 *   losing the update; the last saved copy is kept, so a relaunch
 *   matches what the error said.
 * - Corrupt / oversized / wrong-shape payloads found on read are moved to a
 *   single `<name>.corrupt-backup` key (bounded) and the store starts from
 *   defaults, instead of zustand logging and keeping half-parsed state.
 * - Write failures are recorded and surfaced (see getPersistErrors) instead
 *   of being swallowed by zustand's fire-and-forget persistence.
 * - Writes captured before a "clear local data" generation bump are
 *   dropped at flush time, so a debounced write queued before the clear
 *   cannot resurrect cleared data afterwards.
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
  getAllKeys?: () => Promise<readonly string[]>;
  multiGet?: (keys: string[]) => Promise<readonly (readonly [string, string | null])[]>;
  multiSet?: (pairs: [string, string][]) => Promise<void>;
  multiRemove?: (keys: string[]) => Promise<void>;
};

export function utf8ByteLength(value: string): number {
  // Hermes/RN and Node both provide TextEncoder in supported versions.
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  return unescape(encodeURIComponent(value)).length;
}

const BACKUP_MAX_BYTES = 256 * 1024;
export const CORRUPT_BACKUP_SUFFIX = ".corrupt-backup";

/** Shard keys for a store key: `<key>#shard:<writeGeneration>:<index>`. */
export const SHARD_KEY_MARKER = "#shard:";

type ShardManifest = { __lumaShards: 1; writeGeneration: string; chunks: number; bytes: number };

function parseShardManifest(raw: string): ShardManifest | null {
  if (!raw.startsWith('{"__lumaShards"')) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ShardManifest>;
    if (
      parsed.__lumaShards === 1 &&
      typeof parsed.writeGeneration === "string" &&
      /^[A-Za-z0-9-]+$/.test(parsed.writeGeneration) &&
      Number.isInteger(parsed.chunks) &&
      (parsed.chunks as number) > 0 &&
      (parsed.chunks as number) <= 512 &&
      typeof parsed.bytes === "number"
    ) {
      return parsed as ShardManifest;
    }
  } catch { /* not a manifest */ }
  return null;
}

function shardKey(key: string, writeGeneration: string, index: number): string {
  return `${key}${SHARD_KEY_MARKER}${writeGeneration}:${index}`;
}

/** Split into chunks of at most `shardBytes` UTF-8 bytes, never splitting a surrogate pair. */
export function splitIntoShards(value: string, shardBytes: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < value.length) {
    // Start from a character estimate, then shrink until it fits.
    let end = Math.min(value.length, start + shardBytes);
    if (end < value.length) {
      const code = value.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    while (end > start + 1 && utf8ByteLength(value.slice(start, end)) > shardBytes) {
      end = start + Math.max(1, Math.floor((end - start) * 0.75));
      const code = value.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    chunks.push(value.slice(start, end));
    start = end;
  }
  return chunks.length ? chunks : [""];
}

export type DebouncedStorage = StateStorage & { flush: () => Promise<void> };

const flushers = new Set<() => Promise<void>>();

/** Flush every pending debounced write (call when the app backgrounds). */
export async function flushPersistedStores(): Promise<void> {
  await Promise.all([...flushers].map((flush) => flush().catch(() => undefined)));
}

let shardWriteCounter = 0;

export function createDebouncedStateStorage(options: {
  name: string;
  maxBytes: number;
  debounceMs?: number;
  backend?: StorageBackend;
  /** When set, payloads larger than this are stored as bounded shards. */
  shardBytes?: number;
}): DebouncedStorage {
  const backend = options.backend ?? (AsyncStorage as unknown as StorageBackend);
  const debounceMs = options.debounceMs ?? 400;
  let pending: { key: string; value: string; generation: number } | null = null;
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
  // Shard generation currently referenced by the manifest, for cleanup.
  let liveShardGeneration: string | null = null;

  const settleWaiters = () => {
    const current = waiters;
    waiters = [];
    current.forEach((resolve) => resolve());
  };

  const removeKeys = async (keys: string[]): Promise<void> => {
    if (!keys.length) return;
    if (backend.multiRemove) await backend.multiRemove(keys);
    else await Promise.all(keys.map((key) => backend.removeItem(key)));
  };

  /** Write one payload, sharding when it exceeds the per-entry budget. */
  const writeValue = async (key: string, value: string): Promise<void> => {
    const shardBytes = options.shardBytes;
    if (!shardBytes || utf8ByteLength(value) <= shardBytes) {
      await backend.setItem(key, value);
      // A previous sharded copy is now orphaned; sweep it.
      if (liveShardGeneration) {
        const stale = liveShardGeneration;
        liveShardGeneration = null;
        await sweepShards(key, stale).catch(() => undefined);
      }
      return;
    }
    const chunks = splitIntoShards(value, shardBytes);
    shardWriteCounter += 1;
    const writeGeneration = `${Date.now().toString(36)}-${shardWriteCounter.toString(36)}`;
    const pairs: [string, string][] = chunks.map((chunk, index) => [
      shardKey(key, writeGeneration, index),
      chunk
    ]);
    // Shards first, manifest last: readers either see the whole previous
    // copy or the whole new one, never a torn mix.
    if (backend.multiSet) await backend.multiSet(pairs);
    else await Promise.all(pairs.map(([k, v]) => backend.setItem(k, v)));
    const manifest: ShardManifest = {
      __lumaShards: 1,
      writeGeneration,
      chunks: chunks.length,
      bytes: utf8ByteLength(value)
    };
    await backend.setItem(key, JSON.stringify(manifest));
    const stale = liveShardGeneration;
    liveShardGeneration = writeGeneration;
    if (stale && stale !== writeGeneration) {
      await sweepShards(key, stale).catch(() => undefined);
    }
  };

  const sweepShards = async (key: string, writeGeneration: string): Promise<void> => {
    if (backend.getAllKeys) {
      const prefix = `${key}${SHARD_KEY_MARKER}${writeGeneration}:`;
      const keys = (await backend.getAllKeys()).filter((candidate) => candidate.startsWith(prefix));
      await removeKeys(keys);
    }
    // Without getAllKeys the orphaned shards are swept by clear-local-data
    // (which enumerates keys) and never read, since the manifest moved on.
  };

  /** Read one payload, reassembling shards. Throws on a torn/missing shard. */
  const readValue = async (key: string): Promise<string | null> => {
    const raw = await backend.getItem(key);
    if (raw === null) return null;
    const manifest = parseShardManifest(raw);
    if (!manifest) return raw;
    liveShardGeneration = manifest.writeGeneration;
    const keys = Array.from({ length: manifest.chunks }, (_unused, index) =>
      shardKey(key, manifest.writeGeneration, index)
    );
    const pairs = backend.multiGet
      ? await backend.multiGet(keys)
      : await Promise.all(keys.map(async (k) => [k, await backend.getItem(k)] as const));
    const byKey = new Map(pairs.map(([k, v]) => [k, v]));
    let assembled = "";
    for (const k of keys) {
      const chunk = byKey.get(k);
      if (typeof chunk !== "string") {
        throw new Error("Saved data was incomplete (a storage shard was missing) and was reset. Its storage index was backed up on this device.");
      }
      assembled += chunk;
    }
    if (utf8ByteLength(assembled) !== manifest.bytes) {
      throw new Error("Saved data was incomplete (a storage shard was damaged) and was reset. Its storage index was backed up on this device.");
    }
    return assembled;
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
    // Queued before a clear-local-data bump: writing it now would
    // resurrect the data the user just cleared.
    if (!isCurrentDataGeneration(job.generation)) {
      settleWaiters();
      return writeChain;
    }
    writeChain = writeChain.then(async () => {
      try {
        // Recheck at execution time: this job may have entered the
        // chain before a clear bumped the generation while an earlier
        // write was still in flight.
        if (!isCurrentDataGeneration(job.generation)) return;
        await writeValue(job.key, job.value);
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
        raw = await readValue(key);
      } catch (error) {
        recordError(options.name, error);
        hydrationReadSettled = true;
        // Torn sharded copy: back up the manifest (the shards stay put,
        // enumerable by prefix) so the reset is recoverable, matching
        // what the error message promises.
        try {
          if (!(error instanceof Error) || !error.message.includes("storage shard")) throw error;
          const manifestRaw = await backend.getItem(key);
          if (manifestRaw && parseShardManifest(manifestRaw)) {
            await backend.setItem(key + CORRUPT_BACKUP_SUFFIX, manifestRaw);
            await backend.removeItem(key);
          }
        } catch { /* backup is best-effort; the error is already recorded */ }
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
          new Error(
            `This collection is too large to save safely on this device (${Math.round(utf8ByteLength(value) / 100_000) / 10} MB of a ${Math.round(options.maxBytes / 100_000) / 10} MB budget). Remove some items; the last saved copy was kept, so a relaunch will show that copy.`
          )
        );
        return Promise.resolve();
      }
      pending = { key, value, generation: getDataGeneration() };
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
        if (backend.getAllKeys) {
          const prefix = key + SHARD_KEY_MARKER;
          const shardKeys = (await backend.getAllKeys()).filter((candidate) => candidate.startsWith(prefix));
          await removeKeys(shardKeys);
        }
        liveShardGeneration = null;
      } catch (error) {
        recordError(options.name, error);
      }
    }
  };
}

/** zustand JSON storage backed by the debounced/capped layer above. */
export function persistedJSONStorage<T = unknown>(
  name: string,
  maxBytes: number,
  debounceMs?: number,
  shardBytes?: number
) {
  return createJSONStorage<T>(() => createDebouncedStateStorage({ name, maxBytes, debounceMs, shardBytes }));
}

/**
 * Per-store budgets. The library is sharded (512 KB entries, safely
 * under Android's ~2 MB per-entry read limit) with a 12 MB total
 * budget; the Android AsyncStorage database ceiling is raised to
 * 32 MB by plugins/withAsyncStorageDbSize.js so the budgets below plus
 * the translation/import caches fit with headroom. A payload past its
 * budget is refused with a visible in-app error and the last saved
 * copy kept — never a silent in-memory/disk divergence.
 */
export const STORE_MAX_BYTES = {
  library: 12_000_000,
  listeningStats: 1_500_000,
  customization: 512_000,
  preferences: 64_000
} as const;

/** Per-entry shard size for the library store. */
export const LIBRARY_SHARD_BYTES = 512_000;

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
