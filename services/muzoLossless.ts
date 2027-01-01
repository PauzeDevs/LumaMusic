/**
 * Muzo Data lossless resolver (https://data.kouzu.in).
 *
 * One resolver call costs 1 unit of the user's daily quota (100/day free);
 * the FLAC bytes themselves are unmetered. So: resolve once, cache the CDN
 * URL per track, never retry in a loop, and remember failures (quota until
 * the 00:00 UTC reset, not-found for an hour, bad key until it changes) so
 * playback falls back to the YouTube stream instead of burning quota.
 *
 * The API key is the user's own (BYOK). It is only ever sent in the
 * X-API-Key header to data.kouzu.in and, because some CDN nodes require it,
 * as an Authorization header on the FLAC request itself — and only when
 * that FLAC URL is on an allowlisted Muzo host (see isTrustedMuzoUrl).
 * A resolver response pointing anywhere else is rejected outright, so a
 * compromised/mocked response can never harvest the key. Never logged.
 */

import { readBoundedJson } from "./boundedResponse";
import { getDataGeneration, isCurrentDataGeneration } from "./dataGeneration";

export type MuzoErrorKind = "no-key" | "invalid-key" | "quota" | "not-found" | "network" | "bad-response";

export class MuzoError extends Error {
  readonly kind: MuzoErrorKind;
  constructor(kind: MuzoErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export type MuzoLosslessStream = {
  url: string;
  format: "flac";
  /** Remaining daily resolver units, when the API reported it. */
  remainingToday: number | null;
  /** Real measured format, only when the API reported numeric values.
      The `quality: "lossless_24bit"` tier name is NOT a measurement. */
  bitDepth?: number;
  sampleRateHz?: number;
};

const API_BASE = "https://data.kouzu.in";
// Hosts a FLAC URL may live on, and the only hosts the API key may be
// sent to. The API host and its subdomains are Muzo's own. The one
// workers.dev host is the exact CDN node observed in resolver responses
// (see tests); *.workers.dev is multi-tenant, so it is deliberately NOT
// wildcarded — anyone can register a workers.dev subdomain. If Muzo
// rotates its CDN host, lossless falls back to the standard stream
// (safe) until the new host is added here; it never leaks the key.
const TRUSTED_MUZO_HOSTS = new Set(["kouzu.in", "broken-sunset-356a.veltrix620.workers.dev"]);
const MUZO_TIMEOUT_MS = 6_000;
const MUZO_MAX_RESPONSE_BYTES = 256 * 1024;

/** True only for https URLs on an allowlisted Muzo host, no credentials. */
export function isTrustedMuzoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return TRUSTED_MUZO_HOSTS.has(host) || host.endsWith(".kouzu.in");
  } catch {
    return false;
  }
}

/**
 * Authorization header for a FLAC request, or undefined when the URL is
 * not on an allowlisted host — the key must never travel anywhere else,
 * even if a future caller hands this an unvalidated URL.
 */
export function muzoAuthorizationHeaders(
  rawUrl: string,
  apiKey: string | null | undefined
): Record<string, string> | undefined {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || !isTrustedMuzoUrl(rawUrl)) return undefined;
  return { Authorization: `Bearer ${key}` };
}
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
// Personal keys are muzo_live_<48 hex>; app-scoped tokens muzo_app_<...>.
const KEY_SHAPE = /^muzo_(live|app)_[A-Za-z0-9_-]{16,}$/;
const MAX_CACHE_ENTRIES = 64;
const NOT_FOUND_TTL_MS = 60 * 60 * 1000;
// Signed CDN URLs expire on the CDN's schedule, not ours. Caching a
// resolution for a flat 24h could hand back a dead URL for hours (recovery
// invalidates on source error, but the first play still fails). Honour an
// expiry embedded in the URL when present and cap the cache at 12h.
const MAX_STREAM_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export function muzoCacheTtlMs(url: string, nowMs: number): number {
  try {
    const params = new URL(url).searchParams;
    for (const key of ["expire", "expires", "exp", "expiry", "validuntil"]) {
      const raw = params.get(key);
      if (!raw) continue;
      const numeric = Number(raw);
      if (!Number.isFinite(numeric) || numeric <= 0) continue;
      // Seconds vs milliseconds since epoch.
      const expiryMs = numeric > 1e12 ? numeric : numeric * 1000;
      const ttl = expiryMs - nowMs - 60_000;
      if (ttl > 0) return Math.min(ttl, MAX_STREAM_CACHE_TTL_MS);
      return 0;
    }
  } catch {
    // Unparseable URL: fall through to the cap.
  }
  return MAX_STREAM_CACHE_TTL_MS;
}

export function isPlausibleMuzoKey(key: unknown): key is string {
  return typeof key === "string" && KEY_SHAPE.test(key.trim());
}

type CacheEntry =
  | { ok: true; stream: MuzoLosslessStream; expiresAt: number }
  | { ok: false; kind: MuzoErrorKind; message: string; expiresAt: number; keyFingerprint: string };

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<MuzoLosslessStream>>();

/** Non-reversible-ish tag so a changed key invalidates a cached 401. */
function keyFingerprint(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return `${key.length}:${hash}`;
}

function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

function remember(videoId: string, entry: CacheEntry) {
  cache.delete(videoId);
  cache.set(videoId, entry);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

/** Test hook / key-change hook: drop every cached resolution. */
export function clearMuzoCache() {
  cache.clear();
  inFlight.clear();
}

/**
 * Drop one track's cached resolution. Forced-refresh recovery after a
 * source error must not retry the identical (possibly dead/expired) cached
 * FLAC URL for 24h; invalidating here makes the next resolve spend one
 * fresh resolver call instead.
 */
export function invalidateMuzoCache(videoId: string) {
  cache.delete(videoId);
  inFlight.delete(videoId);
}

function pickFlacUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const nested = (record.data && typeof record.data === "object" ? record.data : {}) as Record<string, unknown>;
  const candidates: unknown[] = [
    record.url, record.losslessUrl, record.flacUrl, record.streamUrl,
    record.lossless_url, record.flac_url, record.stream_url, record.cdnUrl,
    nested.url, nested.losslessUrl, nested.flacUrl, nested.streamUrl,
    nested.lossless_url, nested.flac_url, nested.cdnUrl
  ];
  if (Array.isArray(record.cdnInstances)) {
    for (const instance of record.cdnInstances) {
      if (typeof instance === "string") candidates.push(instance);
      else if (instance && typeof instance === "object") {
        const entry = instance as Record<string, unknown>;
        candidates.push(entry.url, entry.losslessUrl, entry.baseUrl);
      }
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || candidate.length > 4096) continue;
    try {
      const parsed = new URL(candidate);
      // Only https URLs on allowlisted Muzo hosts, no embedded
      // credentials, and the path must actually be Muzo's FLAC route —
      // never hand the player (or the Authorization header) an arbitrary
      // URL a compromised/mocked response invented.
      if (!isTrustedMuzoUrl(candidate)) continue;
      const path = parsed.pathname.toLowerCase();
      const looksFlac = path.includes("/muzo/cdn/flac/") || path.includes("/flac/") || path.endsWith(".flac");
      if (!looksFlac) continue;
      return parsed.toString();
    } catch {
      continue;
    }
  }
  return null;
}

export type MuzoFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal }
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text?: () => Promise<string>;
  body?: unknown;
}>;

const defaultFetch: MuzoFetch = (url, init) =>
  fetch(url, { method: "GET", headers: init.headers, signal: init.signal });

/**
 * One Muzo call bounded by `deadline`: aborts the fetch and, for fetch
 * implementations that ignore the signal, still rejects at the deadline
 * so playback falls back instead of hanging on a stalled resolver.
 */
async function fetchBeforeDeadline(
  fetchFn: MuzoFetch,
  url: string,
  headers: Record<string, string>,
  deadline: number
): Promise<Awaited<ReturnType<MuzoFetch>>> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new MuzoError("network", "Muzo Data timed out. Playing the standard stream.");
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      fetchFn(url, { headers, signal: controller?.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller?.abort();
          reject(new MuzoError("network", "Muzo Data timed out. Playing the standard stream."));
        }, remaining);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Bounded, deadline-aware JSON read; oversized/slow bodies are rejected. */
async function readMuzoJson(
  response: Awaited<ReturnType<MuzoFetch>>,
  deadline: number
): Promise<unknown> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new MuzoError("network", "Muzo Data timed out. Playing the standard stream.");
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      // Real responses stream through the bounded reader; test doubles
      // that only implement json() still get the deadline race.
      typeof response.text === "function"
        ? readBoundedJson(response as Response, MUZO_MAX_RESPONSE_BYTES, "Muzo Data")
        : response.json(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new MuzoError("network", "Muzo Data timed out. Playing the standard stream.")),
          remaining
        );
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function counterpartVideoId(
  videoId: string,
  apiKey: string,
  fetchFn: MuzoFetch,
  deadline: number
): Promise<string | null> {
  try {
    const response = await fetchBeforeDeadline(
      fetchFn,
      `${API_BASE}/api/v1/metadata?id=${encodeURIComponent(videoId)}`,
      { Accept: "application/json", "X-API-Key": apiKey },
      deadline
    );
    if (!response.ok) return null;
    const payload = (await readMuzoJson(response, deadline)) as Record<string, unknown>;
    const nested = (payload.data && typeof payload.data === "object" ? payload.data : {}) as Record<string, unknown>;
    // Field names are unverified against the live API; check the plausible
    // spellings at both levels rather than silently never retrying.
    const fields = [
      "songId", "musicVideoId", "counterpartVideoId", "counterpartId",
      "atvId", "omvId", "audioVideoId", "videoId",
      "song_id", "music_video_id", "counterpart_video_id", "counterpart_id",
      "atv_id", "omv_id", "audio_video_id", "video_id"
    ];
    for (const source of [payload, nested]) {
      for (const field of fields) {
        const candidate = source[field];
        if (typeof candidate === "string" && VIDEO_ID.test(candidate) && candidate !== videoId) {
          return candidate;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveUncached(
  videoId: string,
  apiKey: string,
  fetchFn: MuzoFetch,
  isCounterpartRetry = false,
  // One budget for the whole chain (resolve + metadata + counterpart
  // retry), so the 404 path cannot stack three unbounded waits ahead of
  // the already-ready standard-stream fallback.
  deadline: number = Date.now() + MUZO_TIMEOUT_MS
): Promise<MuzoLosslessStream> {
  let response: Awaited<ReturnType<MuzoFetch>>;
  try {
    response = await fetchBeforeDeadline(
      fetchFn,
      `${API_BASE}/api/v1/stream/lossless?id=${encodeURIComponent(videoId)}`,
      { Accept: "application/json", "X-API-Key": apiKey },
      deadline
    );
  } catch (error) {
    if (error instanceof MuzoError) throw error;
    throw new MuzoError("network", "Muzo Data could not be reached.");
  }
  const remainingHeader = Number(response.headers.get("x-ratelimit-remaining"));
  const remainingToday = Number.isFinite(remainingHeader) ? remainingHeader : null;

  if (response.status === 401 || response.status === 403) {
    throw new MuzoError("invalid-key", "Muzo rejected your API key. Check it in Modules.");
  }
  if (response.status === 429) {
    throw new MuzoError("quota", "Muzo daily limit reached (resets 00:00 UTC). Playing the standard stream.");
  }
  if (response.status === 404) {
    // Catalog is keyed by one of the ATV (audio) / OMV (music video) pair;
    // our track ID may be the other one. Ask metadata for the counterpart
    // and retry lossless once with that ID before giving up.
    const counterpart = isCounterpartRetry ? null : await counterpartVideoId(videoId, apiKey, fetchFn, deadline);
    if (counterpart && counterpart !== videoId) {
      try {
        return await resolveUncached(counterpart, apiKey, fetchFn, true, deadline);
      } catch (error) {
        if (!(error instanceof MuzoError) || error.kind !== "not-found") throw error;
      }
    }
    // Free, keyless, quota-exempt: queue both IDs so the FLAC exists next time.
    const ids = counterpart && counterpart !== videoId ? `${videoId},${counterpart}` : videoId;
    void fetchBeforeDeadline(
      fetchFn,
      `${API_BASE}/api/v1/stream/add?id=${encodeURIComponent(ids)}`,
      { Accept: "application/json" },
      Date.now() + MUZO_TIMEOUT_MS
    ).catch(() => undefined);
    throw new MuzoError("not-found", "No lossless version of this track on Muzo yet — queued for ingest. Playing the standard stream.");
  }
  if (!response.ok) {
    throw new MuzoError("network", `Muzo Data returned HTTP ${response.status}. Playing the standard stream.`);
  }
  let payload: unknown;
  try {
    payload = await readMuzoJson(response, deadline);
  } catch (error) {
    if (error instanceof MuzoError) throw error;
    throw new MuzoError("bad-response", "Muzo Data sent an unreadable response. Playing the standard stream.");
  }
  const record = (payload ?? {}) as Record<string, unknown>;
  const nested = (record.data && typeof record.data === "object" ? record.data : {}) as Record<string, unknown>;
  const bitDepthRaw = Number(record.bitDepth ?? record.bit_depth ?? nested.bitDepth ?? nested.bit_depth);
  const sampleRateRaw = Number(
    record.sampleRateHz ?? record.sampleRate ?? record.sample_rate ??
    nested.sampleRateHz ?? nested.sampleRate ?? nested.sample_rate
  );
  const url = pickFlacUrl(payload);
  if (!url) {
    throw new MuzoError("bad-response", "Muzo Data did not return a FLAC stream for this track. Playing the standard stream.");
  }
  return {
    url,
    format: "flac",
    remainingToday,
    bitDepth: [16, 20, 24, 32].includes(bitDepthRaw) ? bitDepthRaw : undefined,
    sampleRateHz: Number.isFinite(sampleRateRaw) && sampleRateRaw >= 8000 && sampleRateRaw <= 768000 ? sampleRateRaw : undefined
  };
}

/**
 * Resolve a track's FLAC stream. Throws MuzoError with a user-readable
 * message on any failure; the caller falls back to the normal stream.
 * Successful and failed resolutions are cached so quota is spent at most
 * once per track per failure window.
 */
export async function resolveMuzoLossless(
  videoId: string,
  apiKey: string | null | undefined,
  fetchFn: MuzoFetch = defaultFetch,
  now: () => number = Date.now,
  timeoutMs: number = MUZO_TIMEOUT_MS
): Promise<MuzoLosslessStream> {
  if (!VIDEO_ID.test(videoId)) {
    throw new MuzoError("not-found", "This track has no YouTube ID, so Muzo cannot look it up.");
  }
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!isPlausibleMuzoKey(key)) {
    throw new MuzoError("no-key", "Add your Muzo Data API key in Modules to play lossless.");
  }
  const cached = cache.get(videoId);
  if (cached && cached.expiresAt > now()) {
    if (cached.ok) return cached.stream;
    // A 401 is only remembered for the exact key that earned it.
    if (cached.kind !== "invalid-key" || cached.keyFingerprint === keyFingerprint(key)) {
      throw new MuzoError(cached.kind, cached.message);
    }
  }
  const pending = inFlight.get(videoId);
  if (pending) return pending;

  const generation = getDataGeneration();
  const request = resolveUncached(videoId, key, fetchFn, false, Date.now() + Math.max(1, timeoutMs))
    .then((stream) => {
      // Started before clear-local-data: do not repopulate the cache.
      if (isCurrentDataGeneration(generation)) {
        remember(videoId, { ok: true, stream, expiresAt: now() + muzoCacheTtlMs(stream.url, now()) });
      }
      return stream;
    })
    .catch((error: unknown) => {
      if (error instanceof MuzoError && isCurrentDataGeneration(generation)) {
        const expiresAt =
          error.kind === "quota" ? nextUtcMidnight(now())
          : error.kind === "not-found" ? now() + NOT_FOUND_TTL_MS
          : error.kind === "invalid-key" ? now() + 24 * 60 * 60 * 1000
          : now() + 60 * 1000; // transient: brief negative cache, no retry storm
        remember(videoId, { ok: false, kind: error.kind, message: error.message, expiresAt, keyFingerprint: keyFingerprint(key) });
      }
      throw error;
    })
    .finally(() => {
      if (inFlight.get(videoId) === request) inFlight.delete(videoId);
    });
  inFlight.set(videoId, request);
  return request;
}
