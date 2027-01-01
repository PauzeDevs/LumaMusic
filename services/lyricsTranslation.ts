import { readBoundedJson, utf8ByteLength } from "./boundedResponse";
import { getDataGeneration, isCurrentDataGeneration } from "./dataGeneration";
import type { LyricLine } from "./lyrics";

const CACHE_LIMIT = 80;
const cache = new Map<string, string>();

export const TRANSLATION_CACHE_PREFIX = "lumamusic.lyricsTranslation.v1:";
const TRANSLATION_CACHE_INDEX_KEY = TRANSLATION_CACHE_PREFIX + "__index";
const PERSISTENT_CACHE_LIMIT = 500;

export type TranslationCacheStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem?: (key: string) => Promise<void>;
  getAllKeys?: () => Promise<readonly string[]>;
  multiGet?: (keys: string[]) => Promise<readonly (readonly [string, string | null])[]>;
  multiSet?: (pairs: [string, string][]) => Promise<void>;
  multiRemove?: (keys: string[]) => Promise<void>;
};

let storageOverride: TranslationCacheStorage | null | undefined;

/** Test seam; pass null to disable persistence. */
export function setLyricsTranslationStorage(storage: TranslationCacheStorage | null | undefined): void {
  storageOverride = storage;
}

function persistentStorage(): TranslationCacheStorage | null {
  if (storageOverride !== undefined) return storageOverride;
  try {
    // Lazy require so Node tests importing this module never load the
    // React Native AsyncStorage native bridge.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@react-native-async-storage/async-storage");
    return (mod?.default ?? mod) as TranslationCacheStorage;
  } catch {
    return null;
  }
}

function hashLine(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Persistent cache key: per song, per language, per line. */
export function translationCacheKey(songKey: string, language: string, line: string): string {
  return `${TRANSLATION_CACHE_PREFIX}${encodeURIComponent(songKey || "shared")}:${language}:${hashLine(line)}`;
}

async function readPersistent(
  storage: TranslationCacheStorage,
  keys: string[]
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  try {
    const pairs = storage.multiGet
      ? await storage.multiGet(keys)
      : await Promise.all(keys.map(async (key) => [key, await storage.getItem(key)] as const));
    for (const [key, raw] of pairs) {
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { source?: unknown; translated?: unknown };
        if (typeof parsed.source === "string" && typeof parsed.translated === "string" && parsed.translated.trim()) {
          found.set(key, JSON.stringify(parsed));
        }
      } catch { /* corrupt entry: ignore, will be overwritten */ }
    }
  } catch { /* storage unavailable: translation still works uncached */ }
  return found;
}

const pendingPersistentWrites = new Set<Promise<void>>();

async function writePersistentTracked(
  storage: TranslationCacheStorage,
  entries: Array<{ key: string; source: string; translated: string }>,
  generation: number
): Promise<void> {
  // A translation that finished after clear-local-data must not write
  // its lines back into the cache the clear just emptied.
  if (!isCurrentDataGeneration(generation)) return;
  const write = writePersistent(storage, entries);
  pendingPersistentWrites.add(write);
  try {
    await write;
  } finally {
    pendingPersistentWrites.delete(write);
  }
}

async function writePersistent(
  storage: TranslationCacheStorage,
  entries: Array<{ key: string; source: string; translated: string }>
): Promise<void> {
  if (!entries.length) return;
  try {
    const now = Date.now();
    const pairs: [string, string][] = entries.map((entry) => [
      entry.key,
      JSON.stringify({ source: entry.source, translated: entry.translated, savedAt: now })
    ]);
    if (storage.multiSet) await storage.multiSet(pairs);
    else await Promise.all(pairs.map(([key, value]) => storage.setItem(key, value)));
    // Bounded index for eviction + clear-local-data.
    let index: string[] = [];
    try {
      const raw = await storage.getItem(TRANSLATION_CACHE_INDEX_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) index = parsed.filter((k): k is string => typeof k === "string");
    } catch { index = []; }
    for (const [key] of pairs) {
      index = index.filter((k) => k !== key);
      index.push(key);
    }
    const evicted = index.splice(0, Math.max(0, index.length - PERSISTENT_CACHE_LIMIT));
    if (evicted.length) {
      if (storage.multiRemove) await storage.multiRemove(evicted).catch(() => undefined);
      else if (storage.removeItem) await Promise.all(evicted.map((k) => storage.removeItem!(k).catch(() => undefined)));
    }
    await storage.setItem(TRANSLATION_CACHE_INDEX_KEY, JSON.stringify(index));
  } catch { /* persistence is best-effort */ }
}

/**
 * Drop cached lyric translations, memory + persistent (clear-local-data).
 * Awaits in-flight persistent writes first (deleting first would let a
 * late write resurrect its lines), and throws on failure so the caller
 * can tell the user instead of reporting a clean clear.
 */
export async function clearLyricsTranslationCache(): Promise<void> {
  cache.clear();
  await Promise.allSettled([...pendingPersistentWrites]);
  cache.clear();
  const storage = persistentStorage();
  if (!storage) return;
  let keys: string[] = [];
  if (storage.getAllKeys) {
    keys = (await storage.getAllKeys()).filter((k) => k.startsWith(TRANSLATION_CACHE_PREFIX));
  } else {
    const raw = await storage.getItem(TRANSLATION_CACHE_INDEX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) keys = parsed.filter((k): k is string => typeof k === "string");
    keys.push(TRANSLATION_CACHE_INDEX_KEY);
  }
  if (storage.multiRemove) await storage.multiRemove(keys);
  else if (storage.removeItem) await Promise.all(keys.map((k) => storage.removeItem!(k)));
  else throw new Error("Translation cache storage cannot delete entries.");
}
// MyMemory's query limit is in bytes. Counting characters undercounted
// Punjabi/Hindi lines (3 bytes per character in UTF-8) by ~3x.
const MAX_BATCH_BYTES = 400;
const MAX_BATCH_LINES = 8;
const MAX_RESPONSE_BYTES = 512 * 1024;
const BATCH_TIMEOUT_MS = 10_000;
// Record-separator line between lyric lines. Joining with plain newlines
// misaligned every line after one whose translation contained (or lost)
// a newline; a delimiter token keeps lines aligned, with newline-split
// as fallback when a provider mangles the token.
const LINE_DELIMITER = "\u241e";

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_, decimal) => {
      const code = Number(decimal);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Split a single over-long line into byte-bounded chunks on word boundaries. */
export function splitLineByBytes(line: string, maxBytes = MAX_BATCH_BYTES): string[] {
  if (utf8ByteLength(line) <= maxBytes) return [line];
  const chunks: string[] = [];
  let current = "";
  const hardSplit = (word: string): string => {
    // A single word longer than the budget: hard-split by code point,
    // returning the final partial piece as the new current chunk.
    let rest = word;
    while (utf8ByteLength(rest) > maxBytes) {
      let piece = "";
      for (const char of rest) {
        if (utf8ByteLength(piece + char) > maxBytes) break;
        piece += char;
      }
      if (!piece) break;
      chunks.push(piece);
      rest = rest.slice(piece.length);
    }
    return rest;
  };
  for (const word of line.split(/(\s+)/)) {
    if (!word) continue;
    if (current && utf8ByteLength(current + word) > maxBytes) {
      chunks.push(current.trim());
      current = hardSplit(word.trimStart());
    } else if (!current.trim() && utf8ByteLength(word) > maxBytes) {
      // First word alone exceeds the budget (the old code appended it whole
      // and sent a >400-byte query the service rejects).
      current = hardSplit(word.trimStart());
    } else {
      current += word;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.length ? chunks : [line];
}

/** Split a provider response back into per-line results. */
export function splitTranslatedBatch(decoded: string, lineCount: number): Array<string | null> {
  let result = decoded.split(new RegExp(`\s*${LINE_DELIMITER}\s*`));
  if (result.length !== lineCount) {
    const byNewline = decoded.split(/\r?\n/).filter((part) => part.trim() !== LINE_DELIMITER);
    if (byNewline.length >= result.length) result = byNewline;
  }
  return Array.from({ length: lineCount }, (_unused, index) => result[index]?.trim() || null);
}

/** Parse the segment array returned by the GTX translate endpoint. */
export function parseGtxTranslation(payload: unknown): string | null {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) return null;
  const parts = payload[0]
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""))
    .join("");
  return parts.trim() ? parts : null;
}

async function fetchWithTimeout(url: string, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BATCH_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onCallerAbort, { once: true });
  try {
    return await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) {
      throw new Error("Translation service timed out.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function translateBatchMyMemory(lines: string[], language: string, signal?: AbortSignal): Promise<Array<string | null>> {
  const source = lines.join(`\n${LINE_DELIMITER}\n`);
  const params = new URLSearchParams({ q: source, langpair: `auto|${language}` });
  const response = await fetchWithTimeout(`https://api.mymemory.translated.net/get?${params.toString()}`, signal);
  if (!response.ok) throw new Error(response.status === 429 ? "Translation quota reached (429)." : `Translation service returned ${response.status}.`);
  const payload = await readBoundedJson<{
    responseStatus?: number | string;
    responseData?: { translatedText?: unknown };
  }>(response, MAX_RESPONSE_BYTES, "Translation service");
  const translated = payload?.responseData?.translatedText;
  if (Number(payload?.responseStatus) !== 200 || typeof translated !== "string") {
    throw new Error("Translation service could not translate this section.");
  }
  return splitTranslatedBatch(decodeEntities(translated), lines.length);
}

async function translateBatchGtx(lines: string[], language: string, signal?: AbortSignal): Promise<Array<string | null>> {
  const source = lines.join(`\n${LINE_DELIMITER}\n`);
  const params = new URLSearchParams({ client: "gtx", sl: "auto", tl: language, dt: "t", q: source });
  const response = await fetchWithTimeout(`https://translate.googleapis.com/translate_a/single?${params.toString()}`, signal);
  if (!response.ok) throw new Error(response.status === 429 ? "Translation quota reached (429)." : `Translation fallback returned ${response.status}.`);
  const payload = await readBoundedJson<unknown>(response, MAX_RESPONSE_BYTES, "Translation fallback");
  const translated = parseGtxTranslation(payload);
  if (!translated) throw new Error("Translation fallback could not translate this section.");
  return splitTranslatedBatch(translated, lines.length);
}

async function translateBatch(lines: string[], language: string, signal?: AbortSignal): Promise<Array<string | null>> {
  // MyMemory's anonymous quota is small and shared per IP, so it regularly
  // answers 429 on mobile networks and translation silently never applied.
  // Fall back to the GTX endpoint before giving up on the batch.
  try {
    return await translateBatchMyMemory(lines, language, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return translateBatchGtx(lines, language, signal);
  }
}

/** Translates lyric lines in small batches; original timestamps and word timing remain untouched. */
export async function translateLyricLines(
  lines: LyricLine[],
  language: string,
  signal?: AbortSignal,
  options?: { songKey?: string; storage?: TranslationCacheStorage | null }
): Promise<string[]> {
  if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(language ?? "")) {
    throw new Error("Unsupported translation language.");
  }
  const generation = getDataGeneration();
  const safeLines = Array.isArray(lines) ? lines : [];
  const output = new Array<string>(safeLines.length);
  // Dedupe repeated lines (choruses) so each unique line is sent once.
  const pendingByText = new Map<string, number[]>();
  safeLines.forEach((line, index) => {
    const text = typeof line?.text === "string" ? line.text : "";
    if (!text.trim()) {
      output[index] = "";
      return;
    }
    const cached = cache.get(`${language}::${text}`);
    if (cached !== undefined) {
      output[index] = cached;
      return;
    }
    const indexes = pendingByText.get(text);
    if (indexes) indexes.push(index);
    else pendingByText.set(text, [index]);
  });

  let pending = [...pendingByText.entries()].map(([text, indexes]) => ({ text, indexes }));
  // Persistent per-song/language/line cache, checked before any network
  // call so a previously translated song works fully offline.
  const songKey = options?.songKey ?? "shared";
  const storage = options?.storage !== undefined ? options.storage : persistentStorage();
  if (storage && pending.length) {
    const keys = pending.map((item) => translationCacheKey(songKey, language, item.text));
    const stored = await readPersistent(storage, keys);
    if (stored.size) {
      const remaining: typeof pending = [];
      pending.forEach((item, i) => {
        const raw = stored.get(keys[i]);
        let hit: string | null = null;
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { source?: unknown; translated?: unknown };
            if (parsed.source === item.text && typeof parsed.translated === "string") hit = parsed.translated;
          } catch { hit = null; }
        }
        if (hit) {
          for (const index of item.indexes) output[index] = hit;
          if (isCurrentDataGeneration(generation)) cache.set(`${language}::${item.text}`, hit);
        } else remaining.push(item);
      });
      pending = remaining;
    }
  }
  let anyBatchSucceeded = false;
  let quotaFailed = false;
  let anyBatchFailed = false;

  for (let start = 0; start < pending.length;) {
    if (signal?.aborted) throw new Error("Translation cancelled.");
    const batch: Array<{ text: string; indexes: number[]; chunks: string[] }> = [];
    let batchBytes = 0;
    let batchLines = 0;
    while (start < pending.length && batchLines < MAX_BATCH_LINES) {
      const next = pending[start];
      const chunks = splitLineByBytes(next.text);
      const nextBytes = chunks.reduce((sum, chunk) => sum + utf8ByteLength(chunk) + 1, 0);
      if (batch.length && batchBytes + nextBytes > MAX_BATCH_BYTES) break;
      if (batchLines + chunks.length > MAX_BATCH_LINES && batch.length) break;
      batch.push({ ...next, chunks });
      batchBytes += nextBytes;
      batchLines += chunks.length;
      start += 1;
      if (batchBytes >= MAX_BATCH_BYTES) break;
    }
    if (batch.length === 0) break;

    const flatChunks = batch.flatMap((item) => item.chunks);
    // A single line split into chunks may itself exceed the byte budget
    // across chunks; translate chunk groups within budget.
    const translatedChunks: Array<string | null> = [];
    const chunkSucceeded: boolean[] = [];
    for (let chunkStart = 0; chunkStart < flatChunks.length;) {
      const group: string[] = [];
      let groupBytes = 0;
      while (chunkStart < flatChunks.length && group.length < MAX_BATCH_LINES) {
        const chunk = flatChunks[chunkStart];
        const chunkBytes = utf8ByteLength(chunk) + 1;
        if (group.length && groupBytes + chunkBytes > MAX_BATCH_BYTES) break;
        group.push(chunk);
        groupBytes += chunkBytes;
        chunkStart += 1;
      }
      try {
        const translated = await translateBatch(group, language, signal);
        translatedChunks.push(...translated);
        for (let i = 0; i < group.length; i++) chunkSucceeded.push(true);
        anyBatchSucceeded = true;
      } catch (error) {
        if (signal?.aborted) throw error;
        // Partial failure: keep the lines that did translate; this group
        // falls back to the original text instead of discarding everything.
        anyBatchFailed = true;
        if (error instanceof Error && /quota|429/i.test(error.message)) quotaFailed = true;
        translatedChunks.push(...group);
        for (let i = 0; i < group.length; i++) chunkSucceeded.push(false);
      }
    }

    let cursor = 0;
    for (const item of batch) {
      const parts = translatedChunks.slice(cursor, cursor + item.chunks.length);
      const succeeded = chunkSucceeded.slice(cursor, cursor + item.chunks.length).every(Boolean);
      cursor += item.chunks.length;
      const complete = succeeded && parts.every((part) => part !== null);
      const value = complete ? parts.join(" ").trim() || item.text : item.text;
      for (const index of item.indexes) output[index] = value;
      // Only a complete translation is cached; a fallback original would
      // otherwise masquerade as the translation all session.
      if (!complete) continue;
      if (!isCurrentDataGeneration(generation)) continue;
      cache.set(`${language}::${item.text}`, value);
      if (storage) {
        void writePersistentTracked(storage, [{
          key: translationCacheKey(songKey, language, item.text),
          source: item.text,
          translated: value
        }], generation);
      }
      while (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
  }
  // Everything failed: surface the error so the UI can say so, instead of
  // silently presenting the original as a "translation".
  if (anyBatchFailed && !anyBatchSucceeded && pending.length > 0) {
    throw new Error(quotaFailed
      ? "Translation quota reached for now. Cached translations still work offline — try again later."
      : "Translation service could not translate these lyrics.");
  }
  return output;
}
