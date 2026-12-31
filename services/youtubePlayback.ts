import type { MusicTrack } from "../types/music";
import { usePreferencesStore } from "../store/preferences";
import { readBoundedJson } from "./boundedResponse";
import { resolveWithNewPipe } from "./newPipeResolver";
import { racePreferredAttempts } from "./streamAttemptRace";
import { DATA_SAVER_CAP, selectBestYouTubeAudioFormat } from "./youtubeAudioFormat";
import { extractYouTubeVideoId, isValidVideoId } from "./youtubeMusicParsing";
import { boundedExpiry, safeBitrate, safeDuration, validateStreamUrl } from "./youtubeStreamValidation";
import { getMuzoApiKey } from "./muzoKeyStore";
import { searchYouTubeMusicTracks } from "./youtubeMusic";
import { friendlyStreamError } from "./streamError";
import { MuzoError, resolveMuzoLossless } from "./muzoLossless";

export { extractYouTubeVideoId };

export type ResolvedYouTubeAudio = {
  url: string;
  mimeType: string;
  durationSeconds: number;
  bitrate?: number;
  userAgent: string;
  expiresAt: number;
  /** True only when the stream really is Muzo FLAC. Never inferred. */
  isLossless?: boolean;
  /** Extra headers the player must send (Muzo CDN auth). */
  headers?: Record<string, string>;
  /** Why lossless fell back, for honest quality labelling. */
  fallbackNote?: string;
  bitDepth?: number;
  sampleRateHz?: number;
};

const PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const MAX_PLAYER_BYTES = 5 * 1024 * 1024;
// Cache resolved stream URLs in memory so replaying or seeking doesn't re-fetch before expiration
const streamCache = new Map<string, ResolvedYouTubeAudio>();
// Stream URLs are large signed strings. Keep only a short LRU window for the current listening session.
const MAX_STREAM_CACHE_ENTRIES = 24;
// Coalesce playlist prefetch and foreground playback requests for the same video.
const inFlightResolutions = new Map<string, Promise<ResolvedYouTubeAudio>>();
const resolutionVersions = new Map<string, number>();

function getCachedStream(videoId: string) {
  const cached = streamCache.get(videoId);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now() + 5 * 60 * 1000) {
    streamCache.delete(videoId);
    return null;
  }
  // Refresh insertion order so frequently replayed tracks remain in the cache.
  streamCache.delete(videoId);
  streamCache.set(videoId, cached);
  return cached;
}

function cacheStream(videoId: string, stream: ResolvedYouTubeAudio) {
  streamCache.delete(videoId);
  streamCache.set(videoId, stream);
  while (streamCache.size > MAX_STREAM_CACHE_ENTRIES) {
    const oldestKey = streamCache.keys().next().value;
    if (!oldestKey) break;
    streamCache.delete(oldestKey);
  }
}

/**
 * NewPipe resolves YouTube's signed and throttled stream URLs before returning
 * them. Prefer it on Android; the InnerTube shortcut is retained as fallback.
 */
async function resolveNewPipeStream(
  videoId: string,
  track: MusicTrack,
  signal: AbortSignal | undefined,
  quality: "standard" | "high" | "very_high",
  dataSaverEnabled: boolean
): Promise<ResolvedYouTubeAudio | null> {
  const result = await resolveWithNewPipe(videoId, signal, quality);
  if (!result?.url) return null;

  // Data Saver must cap the primary route too. The native extractor now
  // honours the cap, but an older native build could still hand back a
  // 256 kbps stream; fall through to InnerTube, which can pick <=128 kbps.
  const bitrate = safeBitrate(result.bitrate);
  if (dataSaverEnabled && bitrate !== undefined && bitrate > DATA_SAVER_CAP) {
    return null;
  }

  const validatedUrl = validateStreamUrl(result.url, "NewPipe");
  const url = new URL(validatedUrl);
  const expiry = Number(url.searchParams.get("expire") || 0) * 1000;

  return {
    url: url.toString(),
    mimeType: result.mimeType || "audio/*",
    durationSeconds: safeDuration(result.durationSeconds, safeDuration((track.durationMs || 0) / 1000)),
    bitrate,
    userAgent: typeof result.userAgent === "string" && result.userAgent.length <= 512 ? result.userAgent : "Mozilla/5.0",
    expiresAt: boundedExpiry(expiry)
  };
}

/**
 * InnerTube client profiles that return direct, unthrottled adaptive audio URLs
 * without requiring a browser JS signature decipherer or an external resolver server.
 */
const INNERTUBE_PLAYER_CLIENTS = [
  // VISIONOS currently returns direct, pre-signed media URLs without requiring
  // JavaScript signature deciphering. Keep the existing clients
  // below as fallbacks in case YouTube changes this route.
  {
    name: "VISIONOS",
    clientId: "101",
    userAgent:
      "com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; US)",
    context: {
      client: {
        clientName: "VISIONOS",
        clientVersion: "1.04",
        deviceMake: "Apple",
        deviceModel: "RealityDevice17,1",
        osName: "visionOS",
        osVersion: "26.6.0.23O770",
        hl: "en",
        gl: "US"
      }
    }
  },
  {
    name: "IOS",
    clientId: "5",
    userAgent:
      "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    context: {
      client: {
        clientName: "IOS",
        clientVersion: "21.26.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "en",
        gl: "US"
      }
    }
  },
  {
    name: "ANDROID_VR",
    clientId: "28",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    context: {
      client: {
        clientName: "ANDROID_VR",
        clientVersion: "1.65.10",
        androidSdkVersion: 32,
        osName: "Android",
        osVersion: "12L",
        deviceMake: "Oculus",
        deviceModel: "Quest 3",
        hl: "en",
        gl: "US"
      }
    }
  },
  {
    // Embedded player: no PO-token requirement (embeddable videos only),
    // which is exactly the bot-check escape hatch when VR/VisionOS get
    // "Sign in to confirm you're not a bot".
    name: "WEB_EMBEDDED",
    clientId: "56",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    context: {
      client: {
        clientName: "WEB_EMBEDDED_PLAYER",
        clientVersion: "1.20240723.01.00",
        hl: "en",
        gl: "US"
      },
      thirdParty: { embedUrl: "https://www.youtube.com/" }
    }
  },
  {
    name: "MWEB",
    clientId: "2",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
    context: {
      client: {
        clientName: "MWEB",
        clientVersion: "2.20250121.01.00",
        hl: "en",
        gl: "US"
      }
    }
  },
  {
    name: "TV_EMBEDDED",
    clientId: "85",
    userAgent:
      "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebkit/538.1 (KHTML, like Gecko) SamsungBrowser/4.0 TV Safari/538.1",
    context: {
      client: {
        clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
        clientVersion: "2.0",
        hl: "en",
        gl: "US"
      },
      thirdParty: { embedUrl: "https://www.youtube.com/" }
    }
  },
  {
    name: "ANDROID_TESTSUITE",
    clientId: "30",
    userAgent:
      "com.google.android.youtube/1.9 (Linux; U; Android 14; en_US)",
    context: {
      client: {
        clientName: "ANDROID_TESTSUITE",
        clientVersion: "1.9",
        androidSdkVersion: 34,
        osName: "Android",
        osVersion: "14",
        hl: "en",
        gl: "US"
      }
    }
  }
] as const;



export const INNERTUBE_CLIENT_NAMES = INNERTUBE_PLAYER_CLIENTS.map((client) => client.name);

async function tryAlternateVideoId(
  track: MusicTrack,
  originalVideoId: string,
  quality: "standard" | "high" | "very_high",
  dataSaverEnabled: boolean
): Promise<ResolvedYouTubeAudio | null> {
  const results = await searchYouTubeMusicTracks(`${track.title} ${track.artist}`, 10);
  const trackSeconds = (track.durationMs || 0) / 1000;
  const candidates: string[] = [];
  for (const result of results) {
    const candidateId = extractYouTubeVideoId(result);
    if (!isValidVideoId(candidateId) || candidateId === originalVideoId || candidates.includes(candidateId)) continue;
    const candidateSeconds = (result.durationMs || 0) / 1000;
    if (trackSeconds > 0 && candidateSeconds > 0 && Math.abs(candidateSeconds - trackSeconds) > 20) continue;
    candidates.push(candidateId);
    if (candidates.length >= 2) break;
  }
  for (const candidateId of candidates) {
    try {
      return await resolveYouTubeMusicAudioUncached(track, candidateId, quality, dataSaverEnabled, 1);
    } catch {
      // Try the next candidate; the caller reports the friendly error.
    }
  }
  return null;
}

/**
 * Resolves a playable YouTube audio stream. Android uses NewPipe first so signed
 * and throttled URLs are deciphered; InnerTube client profiles remain fallback.
 */
async function resolveYouTubeMusicAudioUncached(track: MusicTrack, videoId: string, quality: "standard" | "high" | "very_high", dataSaverEnabled: boolean, alternateDepth = 0): Promise<ResolvedYouTubeAudio> {
  const errors: string[] = [];
  const effectiveQuality = dataSaverEnabled ? "standard" : quality;

  // Parallel resolve: NewPipe extraction and InnerTube profiles run at the
  // same time instead of NewPipe getting a 3s sequential head start (that
  // delay was pure startup latency whenever extraction was slow). NewPipe
  // is still preferred for its signed URLs: if InnerTube lands first we
  // give NewPipe a short 800ms grace before taking the InnerTube stream.
  const newPipeAttempt = resolveNewPipeStream(videoId, track, undefined, effectiveQuality, dataSaverEnabled)
    .catch((error) => {
      errors.push(error instanceof Error ? `NewPipe: ${error.message}` : `NewPipe: ${String(error)}`);
      return null;
    });

  // InnerTube profiles are raced with a preference score: a fast
  // manifest-only result must not beat a slightly slower direct stream.
  const innerTubeAttempt = (async (): Promise<ResolvedYouTubeAudio | null> => {
  const controllers: AbortController[] = [];
  const profileAttempts = INNERTUBE_PLAYER_CLIENTS.map(async (profile) => {
    const controller = new AbortController();
    controllers.push(controller);
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(PLAYER_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": profile.userAgent,
          "X-YouTube-Client-Name": profile.clientId,
          "X-YouTube-Client-Version": profile.context.client.clientVersion,
          Origin: "https://www.youtube.com"
        },
        body: JSON.stringify({
          context: profile.context,
          videoId,
          racyCheckOk: true,
          contentCheckOk: true
        })
      });
      if (!response.ok) throw new Error(`${profile.name}: HTTP ${response.status}`);
      const payload = await readBoundedJson<Record<string, any>>(response, MAX_PLAYER_BYTES, profile.name);
      const status = payload?.playabilityStatus?.status;
      if (status !== "OK") {
        const reason = payload?.playabilityStatus?.reason || status || "Unavailable";
        throw new Error(`${profile.name}: ${String(reason)}`);
      }

      const streamingData = payload?.streamingData;
      const adaptiveFormats: Record<string, any>[] = Array.isArray(streamingData?.adaptiveFormats) ? streamingData.adaptiveFormats : [];
      const formats: Record<string, any>[] = Array.isArray(streamingData?.formats) ? streamingData.formats : [];
      const bestFormat = selectBestYouTubeAudioFormat([...adaptiveFormats, ...formats], dataSaverEnabled, effectiveQuality) as Record<string, any> | undefined;
      const hlsManifestUrl: string | undefined = typeof streamingData?.hlsManifestUrl === "string"
        ? streamingData.hlsManifestUrl
        : undefined;
      const dashManifestUrl: string | undefined = typeof streamingData?.dashManifestUrl === "string"
        ? streamingData.dashManifestUrl
        : undefined;
      const rawManifestUrl = hlsManifestUrl || dashManifestUrl;
      const manifestUrl = rawManifestUrl ? validateStreamUrl(rawManifestUrl, profile.name) : undefined;
      if (!bestFormat && !manifestUrl) throw new Error(`${profile.name}: no direct audio stream or supported manifest URL`);

      const expiresInSeconds = Number(streamingData?.expiresInSeconds || 21500);
      const durationFromPlayer = safeDuration(payload?.videoDetails?.lengthSeconds);
      const durationFromFormat = safeDuration(
        bestFormat?.approxDurationMs ? Number(bestFormat.approxDurationMs) / 1000 : 0
      );
      const fallbackDuration = safeDuration((track.durationMs || 0) / 1000);
      const stream: ResolvedYouTubeAudio = {
        url: bestFormat ? validateStreamUrl(bestFormat.url, profile.name) : manifestUrl!,
        mimeType: bestFormat ? String(bestFormat.mimeType) : hlsManifestUrl ? "application/x-mpegURL" : "application/dash+xml",
        durationSeconds: durationFromPlayer || durationFromFormat || fallbackDuration,
        bitrate: bestFormat ? safeBitrate(bestFormat.bitrate) ?? 128_000 : undefined,
        userAgent: profile.userAgent,
        expiresAt: boundedExpiry(Date.now() + (Number.isFinite(expiresInSeconds) ? expiresInSeconds : 21_500) * 1000)
      };
      return { stream, isManifest: !bestFormat };
    } finally {
      clearTimeout(timeout);
    }
  });

  let resolvedStream: ResolvedYouTubeAudio | null = null;
  try {
    const preferred = await racePreferredAttempts(
      profileAttempts,
      // Direct audio beats a manifest; among direct streams prefer the
      // bitrate closest to (not over) the quality cap via higher score
      // for higher bitrate within the selected format's own cap logic.
      ({ stream, isManifest }) => (isManifest ? 0 : 1_000_000 + (stream.bitrate ?? 0)),
      // Accept a direct stream immediately; give a manifest-only result
      // a short grace period for a direct stream to arrive.
      { graceMs: 700, acceptScore: 1_000_000 }
    );
    resolvedStream = preferred.stream;
  } catch (error) {
    const failures = error instanceof AggregateError
      ? error.errors.map((item) => item instanceof Error ? item.message : String(item))
      : [error instanceof Error ? error.message : String(error)];
    errors.push(...failures);
  } finally {
    // Always stop any profile request still in flight. This also runs when all
    // profiles fail, preventing a late response from outliving the resolver.
    controllers.forEach((controller) => {
      if (!controller.signal.aborted) controller.abort();
    });
  }
  return resolvedStream;
  })();

  const first = await Promise.race([
    newPipeAttempt.then((stream) => ({ stream, source: "newpipe" as const })),
    innerTubeAttempt.then((stream) => ({ stream, source: "innertube" as const }))
  ]);
  if (first.stream && first.source === "newpipe") return first.stream;
  if (first.stream) {
    const grace = await Promise.race([
      newPipeAttempt,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 800))
    ]);
    return grace ?? first.stream;
  }
  // First route failed: take whichever the other route produces.
  const second = first.source === "newpipe" ? await innerTubeAttempt : await Promise.race([
    newPipeAttempt,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 7000))
  ]);
  if (second) return second;

  // Last resort: the same song under a different videoId (Topic/audio
  // uploads are often embeddable and not bot-blocked when the official
  // video is). One level only, duration-matched, max two candidates.
  if (alternateDepth === 0) {
    const alternate = await tryAlternateVideoId(track, videoId, quality, dataSaverEnabled).catch(() => null);
    if (alternate) return alternate;
  }

  throw new Error(friendlyStreamError(track.title, errors));
}

/**
 * Resolve once per video when possible. A forced retry starts a fresh lookup;
 * version guards prevent an older, slower request from overwriting its cache.
 */
export async function resolveYouTubeMusicAudio(track: MusicTrack, forceRefresh = false): Promise<ResolvedYouTubeAudio> {
  const videoId = extractYouTubeVideoId(track);
  if (!isValidVideoId(videoId)) throw new Error("Invalid YouTube video ID for this track.");
  const preferences = usePreferencesStore.getState();
  const dataSaverEnabled = preferences.dataSaverEnabled;
  // Lossless is a Muzo FLAC attempt first; the YouTube route underneath is
  // always the Very High lossy stream, labelled as such on fallback.
  // Selecting Lossless quality is the opt-in; do not also require the
  // Modules toggle, or a key entered + quality set silently never tries Muzo.
  const wantsLossless = preferences.audioQuality === "lossless" && !dataSaverEnabled;
  const quality = preferences.audioQuality === "lossless" ? "very_high" : preferences.audioQuality;
  const cacheKey = `${videoId}:${dataSaverEnabled ? "data-saver" : wantsLossless ? "lossless" : quality}`;
  if (wantsLossless && !forceRefresh) {
    const cachedLossless = getCachedStream(cacheKey);
    // Only a real FLAC entry may satisfy a lossless request. A lossy
    // fallback cached under this key (older builds) must not poison it.
    if (cachedLossless?.isLossless) return cachedLossless;
    if (cachedLossless) streamCache.delete(cacheKey);
  }
  let fallbackNote: string | undefined;
  if (wantsLossless) {
    try {
      if (preferences.muzoWifiOnly) {
        const Network = await import("expo-network");
        const state = await Network.getNetworkStateAsync().catch(() => null);
        if (state && state.type !== Network.NetworkStateType.WIFI) {
          throw new MuzoError("network", "Lossless is Wi-Fi only in Modules. Playing the standard stream.");
        }
      }
      const apiKey = await getMuzoApiKey();
      const muzo = await resolveMuzoLossless(videoId, apiKey);
      const stream: ResolvedYouTubeAudio = {
        url: muzo.url,
        mimeType: "audio/flac",
        durationSeconds: safeDuration((track.durationMs || 0) / 1000),
        userAgent: "Mozilla/5.0",
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        isLossless: true,
        bitDepth: muzo.bitDepth,
        sampleRateHz: muzo.sampleRateHz,
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined
      };
      cacheStream(cacheKey, stream);
      return stream;
    } catch (error) {
      fallbackNote = error instanceof MuzoError ? error.message : "Lossless unavailable. Playing the standard stream.";
    }
  }
  if (forceRefresh) {
    streamCache.delete(cacheKey);
  } else {
    const cached = getCachedStream(cacheKey);
    if (cached && (!wantsLossless || cached.isLossless)) return cached;
    const pending = inFlightResolutions.get(cacheKey);
    if (pending) return pending;
  }

  const version = (resolutionVersions.get(cacheKey) ?? 0) + 1;
  resolutionVersions.set(cacheKey, version);
  const request = resolveYouTubeMusicAudioUncached(track, videoId, quality, dataSaverEnabled)
    .then((resolved) => {
      const stream = fallbackNote ? { ...resolved, fallbackNote } : resolved;
      if (resolutionVersions.get(cacheKey) === version) {
        // Never cache a lossy fallback under the lossless key: one Muzo
        // miss (quota/key/catalog) would block FLAC for hours even after
        // the cause is fixed. Cache it as the Very High stream it is.
        cacheStream(wantsLossless ? `${videoId}:very_high` : cacheKey, stream);
        resolutionVersions.delete(cacheKey);
      }
      return stream;
    })
    .finally(() => {
      if (inFlightResolutions.get(cacheKey) === request) inFlightResolutions.delete(cacheKey);
      if (resolutionVersions.get(cacheKey) === version) resolutionVersions.delete(cacheKey);
    });

  inFlightResolutions.set(cacheKey, request);
  return request;
}
