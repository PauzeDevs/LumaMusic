import type { MusicTrack } from "../types/music";
import { readBoundedJson } from "./boundedResponse";
import { getDataGeneration, isCurrentDataGeneration } from "./dataGeneration";
import { listLyricsProviders, registerBuiltInLyricsProvider } from "./extensions/registry";
import { LUMA_EXTENSION_API_VERSION, type LumaExtensionManifest } from "./extensions/types";

export type LyricWord = { time: number; text: string };
export type LyricLine = { time: number | null; text: string; words?: LyricWord[] };

/** Converts a displayed lyric timestamp into the actual playback position. */
export function getLyricSeekPosition(lineTime: number | null, syncOffsetMs: number): number | null {
  if (lineTime === null || !Number.isFinite(lineTime)) return null;
  const offsetSeconds = Number.isFinite(syncOffsetMs) ? syncOffsetMs / 1000 : 0;
  return Math.max(0, lineTime + offsetSeconds);
}
export function isSyncedLyrics(state: LyricsState): boolean {
  return state.status === "available" && state.lines.some((line) => line.time !== null);
}

/** Never downgrade synced lyrics to plain for the same song on a refetch
 * (duration/metadata healing changes the cache key and a later lookup can
 * return a plain record — the plain/synced flip at song end). */
export function preferSyncedLyrics(previous: LyricsState, next: LyricsState): LyricsState {
  if (isSyncedLyrics(previous) && !isSyncedLyrics(next)) return previous;
  return next;
}

/** Active line with hysteresis: native position jitter around a line
 * boundary must not flicker between two lines (Heaven/Chaa). Going
 * backwards requires a real seek (>0.4s before the line start). */
export function stableActiveLyricIndex(
  lines: readonly LyricLine[], position: number, previousIndex: number
): number {
  let raw = -1;
  lines.forEach((line, index) => { if (line.time !== null && line.time <= position) raw = index; });
  if (raw < previousIndex && previousIndex >= 0) {
    const prevTime = lines[previousIndex]?.time;
    if (prevTime !== null && prevTime !== undefined && position >= prevTime - 0.4) return previousIndex;
  }
  return raw;
}

export type LyricsState =
  | { status: "unconfigured" | "loading" | "not_found" | "restricted" | "error" }
  | { status: "available"; lines: LyricLine[]; provider: string; copyright?: string; attribution?: { text: string; url?: string } };

export type LrclibRecord = {
  id?: number | null;
  trackName?: string | null;
  artistName?: string | null;
  albumName?: string | null;
  duration?: number | null;
  instrumental?: boolean | null;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
};

const API = "https://lrclib.net/api";
const CLIENT_HEADER = "LumaMusic/0.1.0 (https://github.com/PauzeDevs/LumaMusic)";
const CACHE_TTL = 6 * 60 * 60 * 1000;
const MISS_TTL = 10 * 60 * 1000;
const LYRICS_REQUEST_TIMEOUT_MS = 18_000;
const MAX_LYRICS_BYTES = 2 * 1024 * 1024;
const cache = new Map<string, { expiresAt: number; value: LyricsState }>();
const MAX_LYRICS_CACHE_ENTRIES = 32;
const inFlight = new Map<string, Promise<LyricsState>>();

/** Drop cached lyrics (clear-local-data). */
export function clearLyricsCache(): void {
  cache.clear();
  inFlight.clear();
}
const timestampPattern = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
const wordTimestampPattern = /<(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?>/g;
const metadataPattern = /^\[(?:ar|ti|al|by|re|ve|length|kana|la|au|tool):[^\]]*\]$/i;

function timestampSeconds(minutes: string, seconds: string, fraction?: string): number | null {
  const secs = Number(seconds);
  if (!Number.isFinite(secs) || secs > 59) return null;
  return Number(minutes) * 60 + secs + (fraction ? Number("0." + fraction) : 0);
}

/** Parses standard LRC, multi-timestamp LRC and enhanced LRC word timestamps. */
export function parseLrc(value: string): LyricLine[] {
  if (typeof value !== "string") return [];
  const rows = value.split(/\r?\n/);

  // First pass: the [offset:] tag applies to the whole file wherever it
  // appears. Previously lines before the tag were parsed without it.
  let offsetSeconds = 0;
  for (const row of rows) {
    const offsetMatch = row.trim().match(/^\[offset:\s*([+-]?\d+(?:\.\d+)?)\s*\]$/i);
    if (offsetMatch) {
      const offsetMs = Number(offsetMatch[1]);
      if (Number.isFinite(offsetMs)) offsetSeconds = offsetMs / 1000;
      break;
    }
  }

  type Decorated = { line: LyricLine; sortKey: number; index: number };
  const decorated: Decorated[] = [];
  let lastTimedKey = -1;
  let index = 0;

  for (const row of rows) {
    const trimmed = row.trim();
    if (!trimmed || metadataPattern.test(trimmed) || /^\[offset:[^\]]*\]$/i.test(trimmed)) continue;

    const rawTimestamps = [...row.matchAll(timestampPattern)];
    const timestamps = rawTimestamps
      .map((match) => timestampSeconds(match[1], match[2], match[3]))
      .filter((time): time is number => time !== null);
    const content = row.replace(timestampPattern, "");
    const wordMatches = [...content.matchAll(wordTimestampPattern)];
    const text = content.replace(wordTimestampPattern, "").trim();
    if (!text || /^\[[a-z]+:[^\]]*\]$/i.test(text)) continue;

    const words: LyricWord[] = [];
    if (wordMatches.length > 0) {
      const firstIndex = wordMatches[0].index ?? 0;
      const prefix = content.slice(0, firstIndex);
      if (prefix.trim()) {
        words.push({
          time: Math.max(0, (timestamps[0] ?? 0) + offsetSeconds),
          text: prefix
        });
      }
      wordMatches.forEach((match, wordIndex) => {
        const wordTime = timestampSeconds(match[1], match[2], match[3]);
        if (wordTime === null) return;
        const segmentStart = (match.index ?? 0) + match[0].length;
        const segmentEnd = wordIndex + 1 < wordMatches.length
          ? (wordMatches[wordIndex + 1].index ?? content.length)
          : content.length;
        const wordText = content.slice(segmentStart, segmentEnd);
        if (!wordText.trim()) return;
        words.push({ time: Math.max(0, wordTime + offsetSeconds), text: wordText });
      });
    }

    if (timestamps.length === 0) {
      if (words.length > 0) {
        lastTimedKey = words[0].time;
        decorated.push({ line: { time: words[0].time, text, words }, sortKey: words[0].time, index: index++ });
      } else {
        // Untimed lines keep their position relative to the timed lines
        // around them instead of all sorting to the front at time 0.
        decorated.push({ line: { time: null, text }, sortKey: lastTimedKey, index: index++ });
      }
      continue;
    }

    const baseLineTime = Math.max(0, timestamps[0] + offsetSeconds);
    for (const stamp of timestamps) {
      const lineTime = Math.max(0, stamp + offsetSeconds);
      const wordShift = lineTime - baseLineTime;
      const shiftedWords = words.map((word) => ({ ...word, time: Math.max(0, word.time + wordShift) }));
      lastTimedKey = lineTime;
      decorated.push({
        line: { time: lineTime, text, ...(shiftedWords.length > 0 ? { words: shiftedWords } : {}) },
        sortKey: lineTime,
        index: index++
      });
    }
  }

  const sorted = decorated
    .sort((a, b) => a.sortKey - b.sortKey || a.index - b.index)
    .map(({ line }) => line);
  // Drop adjacent exact duplicates (same timestamp + text) that some
  // records repeat — they render as overlapping/flickering lines.
  return sorted.filter((line, i) => {
    const prev = sorted[i - 1];
    return !(prev && prev.time === line.time && prev.text === line.text);
  });
}

function normalize(value: unknown): string {
  if (typeof value !== "string") return "";
  // Keep Unicode letters, numbers and combining marks so Punjabi, Hindi
  // and other non-Latin metadata can be matched instead of collapsing.
  return value.toLocaleLowerCase().normalize("NFKC")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Token-sequence containment, not substring: "Love" must not match
 * "Lovely", but may match "Love Story". Returns 2 for exact, 1 for
 * containment, 0 for no match.
 */
function tokenMatchScore(wanted: string, actual: string): number {
  if (!wanted || !actual) return 0;
  if (wanted === actual) return 2;
  const paddedWanted = ` ${wanted} `;
  const paddedActual = ` ${actual} `;
  return paddedActual.includes(paddedWanted) || paddedWanted.includes(paddedActual) ? 1 : 0;
}

/**
 * Score a candidate record for a track, or -1 when it cannot be this
 * track. Duration is part of the identity: when the track duration is
 * known, a record with unknown or far-off duration is not accepted
 * (previously the check was skipped whenever either side was unknown,
 * returning lyrics for a different version). When the track duration is
 * unknown, only exact title+artist matches are accepted.
 */
export function scoreLrclibRecord(
  record: LrclibRecord | null | undefined,
  track: Pick<MusicTrack, "title" | "artist" | "durationMs">
): number {
  if (!record || typeof record !== "object") return -1;
  const titleScore = tokenMatchScore(normalize(track?.title), normalize(record.trackName));
  const artistScore = tokenMatchScore(normalize(track?.artist), normalize(record.artistName));
  if (titleScore === 0 || artistScore === 0) return -1;

  const trackDuration = Number(track?.durationMs) > 0 ? Number(track.durationMs) / 1000 : 0;
  const recordDuration = typeof record.duration === "number" && Number.isFinite(record.duration) && record.duration > 0
    ? record.duration
    : 0;

  let durationScore: number;
  if (trackDuration > 0) {
    if (recordDuration === 0) return -1;
    const difference = Math.abs(recordDuration - trackDuration);
    if (difference > 8) {
      // Exact title+artist with synced lyrics can legitimately differ by
      // more than 8s (video intro/outro vs audio release). Accept it with a
      // near-zero duration score so any closer record still wins; anything
      // less than an exact match keeps the strict 8s identity gate.
      const hasSyncedLyrics = typeof record.syncedLyrics === "string" && record.syncedLyrics.trim().length > 0;
      const tolerance = Math.max(15, trackDuration * 0.05);
      if (!(titleScore === 2 && artistScore === 2 && hasSyncedLyrics && difference <= tolerance)) return -1;
      durationScore = 0;
    } else {
      durationScore = 1 - difference / 8;
    }
  } else {
    if (titleScore < 2 || artistScore < 2) return -1;
    durationScore = 0.5;
  }

  const hasSynced = typeof record.syncedLyrics === "string" && record.syncedLyrics.trim().length > 0;
  const hasPlain = typeof record.plainLyrics === "string" && record.plainLyrics.trim().length > 0;
  if (record.instrumental || (!hasSynced && !hasPlain)) return -1;

  return titleScore * 10 + artistScore * 6 + durationScore * 4 + (hasSynced ? 3 : 0);
}

/**
 * Best usable record for a track. Instrumental/empty records are skipped
 * rather than ending the search (the old first-match returned
 * not_found even when a later record had synced lyrics), and synced
 * lyrics outrank plain ones.
 */
export function selectLrclibRecord(
  records: readonly (LrclibRecord | null | undefined)[] | null | undefined,
  track: Pick<MusicTrack, "title" | "artist" | "durationMs">
): LrclibRecord | null {
  if (!Array.isArray(records)) return null;
  let best: { record: LrclibRecord; score: number } | null = null;
  for (const record of records) {
    const score = scoreLrclibRecord(record, track);
    if (score >= 0 && record && (!best || score > best.score)) best = { record, score };
  }
  return best?.record ?? null;
}

function toLyricsState(record: LrclibRecord): LyricsState {
  if (!record || record.instrumental) return { status: "not_found" };
  const synced = typeof record.syncedLyrics === "string" ? record.syncedLyrics.trim() : "";
  const plain = typeof record.plainLyrics === "string" ? record.plainLyrics.trim() : "";
  const lines = synced ? parseLrc(synced) : plain
    ? plain.split(/\r?\n/).map((text) => ({ time: null, text: text.trim() })).filter((line) => line.text)
    : [];
  if (!lines.length) return { status: "not_found" };
  const id = typeof record.id === "number" && Number.isFinite(record.id) ? record.id : null;
  return {
    status: "available",
    lines,
    provider: "LRCLIB",
    copyright: "Lyrics sourced from the LRCLIB community database",
    ...(id !== null
      ? { attribution: { text: "View source on LRCLIB", url: `https://lrclib.net/api/get/${id}` } }
      : {})
  };
}

async function requestJson<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(url, {
      headers: { "Lrclib-Client": CLIENT_HEADER, Accept: "application/json" },
      signal: controller.signal
    });
    if (response.status === 404) return null;
    if (response.status === 429) throw new Error("LRCLIB rate limit reached. Please try again shortly.");
    if (!response.ok) throw new Error(`LRCLIB request failed (${response.status}).`);
    return await readBoundedJson<T>(response, MAX_LYRICS_BYTES, "LRCLIB");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}

const lyricsOvHManifest: LumaExtensionManifest = {
  id: "dev.pauze.lumamusic.lyrics-ovh",
  name: "Lyrics.ovh",
  version: "1.0.0",
  apiVersion: LUMA_EXTENSION_API_VERSION,
  description: "Plain-text lyrics fallback provider.",
  author: "PauzeDevs",
  kind: "lyrics-provider" as const,
  permissions: ["lyrics:read-track-metadata", "lyrics:provide"],
  entrypoint: "built-in:lyrics.ovh"
};

registerBuiltInLyricsProvider({
  manifest: lyricsOvHManifest,
  async searchLyrics(track, signal) {
    const artist = encodeURIComponent(String(track.artist ?? "").trim().slice(0, 200));
    const title = encodeURIComponent(String(track.title ?? "").trim().slice(0, 200));
    const response = await fetch(`https://api.lyrics.ovh/v1/${artist}/${title}`, {
      headers: { Accept: "application/json" }, signal
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Lyrics.ovh request failed (${response.status}).`);
    const payload = await readBoundedJson<{ lyrics?: unknown }>(response, MAX_LYRICS_BYTES, "Lyrics.ovh");
    const raw = payload && typeof payload.lyrics === "string" ? payload.lyrics.trim() : "";
    const lines = raw.split(/\r?\n/).map((text) => ({ time: null, text: text.trim() })).filter((line) => line.text);
    return lines.length ? {
      lines, synced: false,
      attribution: { text: "Lyrics source: Lyrics.ovh", url: "https://lyrics.ovh" }
    } : null;
  }
});

async function fetchLrclibLyrics(track: MusicTrack, signal?: AbortSignal): Promise<LyricsState> {
  const duration = Math.round((Number(track.durationMs) || 0) / 1000);
  const exactParams = new URLSearchParams({
    track_name: String(track.title ?? "").slice(0, 200),
    artist_name: String(track.artist ?? "").slice(0, 200)
  });
  if (duration >= 1 && duration <= 3600) exactParams.set("duration", String(duration));
  const exact = await requestJson<LrclibRecord>(`${API}/get?${exactParams.toString()}`, signal);
  if (exact && scoreLrclibRecord(exact, track) >= 0) {
    const result = toLyricsState(exact);
    if (result.status === "available") return result;
  }
  if (signal?.aborted) throw new Error("Lyrics request cancelled.");
  const searchParams = new URLSearchParams({
    q: `${String(track.title ?? "")} ${String(track.artist ?? "")}`.trim().slice(0, 300)
  });
  const results = await requestJson<LrclibRecord[]>(`${API}/search?${searchParams.toString()}`, signal);
  const match = selectLrclibRecord(Array.isArray(results) ? results : [], track);
  return match ? toLyricsState(match) : { status: "not_found" };
}

async function fetchExtensionLyrics(
  track: MusicTrack,
  providerId: string,
  signal?: AbortSignal
): Promise<LyricsState> {
  const provider = listLyricsProviders().find((item) => item.manifest.id === providerId);
  if (!provider) return { status: "not_found" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9_000);
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await provider.searchLyrics({
      id: track.id, title: track.title, artist: track.artist, durationMs: track.durationMs
    }, controller.signal);
    if (!result?.lines?.length) return { status: "not_found" };
    const lines = result.lines
      .filter((line) => line && typeof line.text === "string" && line.text.trim())
      .slice(0, 2000)
      .map((line) => ({
        time: typeof line.time === "number" && Number.isFinite(line.time) ? line.time : null,
        text: line.text
      }));
    if (!lines.length) return { status: "not_found" };
    return {
      status: "available",
      lines,
      provider: provider.manifest.name,
      copyright: `Lyrics provided by ${provider.manifest.name}`,
      attribution: result.attribution
    };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Providers are tried in preference order, one at a time. Racing them
 * with Promise.any meant the fastest plain-text result beat the
 * preferred synced provider, sent track metadata to both services even
 * when the first would have succeeded, and left the loser running.
 */
export async function fetchLyrics(
  track: MusicTrack,
  preferredProvider: "auto" | "lrclib" | "lyrics-ovh",
  signal?: AbortSignal
): Promise<LyricsState> {
  const attempts: Array<{ name: string; run: () => Promise<LyricsState> }> = [
    { name: "LRCLIB", run: () => fetchLrclibLyrics(track, signal) },
    { name: "Lyrics.ovh", run: () => fetchExtensionLyrics(track, "dev.pauze.lumamusic.lyrics-ovh", signal) }
  ];
  const ordered = preferredProvider === "lyrics-ovh" ? [...attempts].reverse() : attempts;

  let sawError = false;
  for (const attempt of ordered) {
    if (signal?.aborted) return { status: "error" };
    try {
      const result = await attempt.run();
      if (result.status === "available") return result;
    } catch {
      if (signal?.aborted) return { status: "error" };
      sawError = true;
    }
  }
  return sawError ? { status: "error" } : { status: "not_found" };
}

export function getLyrics(
  track: MusicTrack,
  preferredProvider: "auto" | "lrclib" | "lyrics-ovh" = "auto",
  options: { timeoutMs?: number } = {}
): Promise<LyricsState> {
  const title = typeof track?.title === "string" ? track.title : "";
  const artist = typeof track?.artist === "string" ? track.artist : "";
  if (!title.trim() || !artist.trim()) return Promise.resolve({ status: "not_found" });
  const key = `${normalize(title)}::${normalize(artist)}::${Math.round((Number(track.durationMs) || 0) / 1000)}::${preferredProvider}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    cache.delete(key);
    cache.set(key, cached);
    return Promise.resolve(cached.value);
  }
  if (cached) cache.delete(key);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(100, Math.min(60_000, options.timeoutMs as number))
    : LYRICS_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<LyricsState>((resolve) => {
    timer = setTimeout(() => {
      // Abort the underlying provider requests, not just the wait.
      controller.abort();
      resolve({ status: "error" });
    }, timeoutMs);
  });

  const generation = getDataGeneration();
  const request = Promise.race([
    fetchLyrics(track, preferredProvider, controller.signal),
    timeout
  ])
    .catch((): LyricsState => ({ status: "error" }))
    .then((value) => {
      // Never cache errors (including timeouts): the next attempt must be
      // free to succeed instead of replaying a cached failure.
      // A fetch that started before clear-local-data must not repopulate
      // the cache the clear just emptied.
      if (isCurrentDataGeneration(generation) && (value.status === "available" || value.status === "not_found")) {
        cache.set(key, {
          value,
          expiresAt: Date.now() + (value.status === "not_found" ? MISS_TTL : CACHE_TTL)
        });
        while (cache.size > MAX_LYRICS_CACHE_ENTRIES) {
          const oldestKey = cache.keys().next().value;
          if (!oldestKey) break;
          cache.delete(oldestKey);
        }
      }
      return value;
    })
    .finally(() => {
      if (timer) clearTimeout(timer);
      if (inFlight.get(key) === request) inFlight.delete(key);
    });
  inFlight.set(key, request);
  return request;
}
