import { Linking } from "react-native";
import type { MusicArtist, MusicPlaylist, MusicTrack } from "../types/music";
import { readBoundedText } from "./boundedResponse";
import { getDataGeneration, isCurrentDataGeneration } from "./dataGeneration";
import { bestArtworkUrl, isAllowedArtworkUrl } from "./artworkUrl";
import { rankTracksForQuery } from "./searchRanking";
import { dropPlaceholderArtistTracks, isPlaceholderArtistName } from "./artistBackfill";
import { SEARCH_PROFILES, TtlCache, extractVisitorData, shouldRetryInnerTube, type InnerTubeProfile } from "./searchFallback";
import { appendPageWithBoundaryDedupe, collectSearchPages } from "./searchPagination";
import {
  artistHandle,
  browseHeaderGenre,
  browseHeaderTitle,
  findBrowseHeader,
  parseTrackByline,
  continuationTokens,
  dedupeSameSongs,
  isNonSongRow,
  linkedArtistNames,
  mergeArtistCredits,
  releaseHeaderArtists,
  isValidVideoId,
  readText,
  safeLimit,
  selectTracklistSection,
  shelfRows,
  youtubeMusicWatchUrl,
  type Obj
} from "./youtubeMusicParsing";

const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search?prettyPrint=false";
const BROWSE_URL = "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false";
const NEXT_URL = "https://music.youtube.com/youtubei/v1/next?prettyPrint=false";
const MAX_INNERTUBE_BYTES = 5 * 1024 * 1024;

const CONTEXT = { client: { ...SEARCH_PROFILES[0] } };
// Search must feel instant: 6s cap per attempt (was 15s, so four parallel
// categories could each hang 15s+ and the screen sat on "Searching
// everything"). Browse/next keep a longer budget for big tracklists.
const SEARCH_TIMEOUT_MS = 6_000;
const searchCache = new TtlCache<unknown>(15 * 60_000, 200);
const searchInFlight = new Map<string, Promise<unknown>>();
const artistResultCache = new TtlCache<unknown>(10 * 60_000, 100);
const artistInFlight = new Map<string, Promise<unknown>>();
async function coalesce<T>(map: Map<string, Promise<unknown>>, key: string, load: () => Promise<T>): Promise<T> {
  const pending = map.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const request = load();
  map.set(key, request as Promise<unknown>);
  try { return await request; } finally { map.delete(key); }
}
// Artist page fires tracks + discography queries that both browse the same
// UC page; coalesce in-flight requests and cache the payload briefly so
// discography streams in from one fetch instead of two sequential ones.
const browseCache = new TtlCache<Obj>(5 * 60_000);
let visitorDataCache: { value: string; at: number } | null = null;
const browseInFlight = new Map<string, Promise<Obj>>();

/**
 * Drop every search/artist/browse cache (clear-local-data). In-flight
 * requests that started before the clear are generation-gated at their
 * cache-write sites, so they cannot repopulate what was just cleared.
 */
export function clearYouTubeMusicCaches(): void {
  searchCache.clear();
  searchInFlight.clear();
  artistResultCache.clear();
  artistInFlight.clear();
  browseCache.clear();
  browseInFlight.clear();
  visitorDataCache = null;
}
async function browsePayload(browseId: string): Promise<Obj> {
  const cached = browseCache.get(browseId);
  if (cached) return cached;
  const pending = browseInFlight.get(browseId);
  if (pending) return pending;
  const request = (async () => {
    try {
      return await innerTubePost(BROWSE_URL, { browseId }, { timeoutMs: 8_000 });
    } catch (error) {
      // One fallback-profile retry on transient/identity failures, same
      // policy as search, instead of hanging to the long default timeout.
      const status = error instanceof InnerTubeError ? error.status : undefined;
      if (!shouldRetryInnerTube(status, error instanceof Error ? error.message : "")) throw error;
      return innerTubePost(BROWSE_URL, { browseId }, { timeoutMs: 8_000, profile: SEARCH_PROFILES[1] });
    }
  })();
  browseInFlight.set(browseId, request);
  const generation = getDataGeneration();
  try {
    const payload = await request;
    if (isCurrentDataGeneration(generation)) browseCache.set(browseId, payload);
    return payload;
  } finally {
    browseInFlight.delete(browseId);
  }
}
async function freshVisitorData(): Promise<string | undefined> {
  if (visitorDataCache && Date.now() - visitorDataCache.at < 30 * 60_000) return visitorDataCache.value;
  const generation = getDataGeneration();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3_000);
  try {
    const response = await fetch("https://music.youtube.com/", {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" }
    });
    if (!response.ok) return undefined;
    const html = await readBoundedText(response, 2 * 1024 * 1024, "YouTube Music").catch(() => "");
    const value = extractVisitorData(html);
    if (value && isCurrentDataGeneration(generation)) visitorDataCache = { value, at: Date.now() };
    return value;
  } catch { return undefined; } finally { clearTimeout(timeout); }
}

// InnerTube search filter params
const FILTER_SONGS = "EgWKAQIIAWoKEAkQBRAKEAMQBA==";
const FILTER_PLAYLISTS = "EgWKAQIoAWoKEAkQBRAKEAMQBA==";
const FILTER_ARTISTS = "EgWKAQIgAWoKEAkQBRAKEAMQBA==";
const FILTER_ALBUMS = "EgWKAQIYAWoKEAkQBRAKEAMQBA==";

export class InnerTubeError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "InnerTubeError";
    this.status = status;
  }
}

function titleFor(item: Obj): string {
  const column = item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
  return readText(item.title ?? column);
}

function browseIdFor(item: Obj): string {
  const endpoints = [
    item.navigationEndpoint?.browseEndpoint,
    item.title?.runs?.find((run: Obj) => run.navigationEndpoint?.browseEndpoint)?.navigationEndpoint?.browseEndpoint,
    item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.find((run: Obj) => run.navigationEndpoint?.browseEndpoint)?.navigationEndpoint?.browseEndpoint
  ];
  const browseId = endpoints.find((endpoint) => typeof endpoint?.browseId === "string")?.browseId ?? "";
  return /^[A-Za-z0-9_-]+$/.test(browseId) ? browseId : "";
}

function upgradeThumbnail(rawUrl: string, videoId?: string): string {
  if (!rawUrl) {
    return videoId && isValidVideoId(videoId)
      ? `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`
      : "";
  }
  // Only Google image CDN URLs pass. An arbitrary thumbnail host from an
  // untrusted payload would be fetched on render (tracking/SSRF-ish ping);
  // fall back to the video's own ytimg thumbnail instead.
  if (!isAllowedArtworkUrl(rawUrl)) {
    return videoId && isValidVideoId(videoId)
      ? `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`
      : "";
  }
  return bestArtworkUrl(rawUrl);
}

function thumbnailUrl(value: any): string {
  const candidates = [
    value?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    value?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    value?.thumbnail?.thumbnails,
    value?.thumbnails
  ];
  const thumbnails = candidates.find((items) => Array.isArray(items) && items.length > 0) ?? [];
  const largest = thumbnails.reduce((best: Obj | null, current: Obj) => {
    if (!current?.url || typeof current.url !== "string" || !current.url.startsWith("https://")) return best;
    const score = (Number(current.width) || 0) * (Number(current.height) || 0);
    const bestScore = best ? (Number(best.width) || 0) * (Number(best.height) || 0) : -1;
    return score >= bestScore ? current : best;
  }, null);
  return largest?.url ?? "";
}

function imageFor(item: Obj, videoId?: string): string {
  const raw = thumbnailUrl(item.thumbnailRenderer ?? item.thumbnail ?? item);
  return upgradeThumbnail(raw, videoId);
}

function collectRenderers(root: any, rendererName: string, output: Obj[] = []): Obj[] {
  // Use an explicit stack instead of recursive descent: provider payloads are
  // untrusted and unexpectedly deep objects must not overflow the JS stack.
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 50_000 && output.length < 2_000) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    visited += 1;
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const record = current as Obj;
    if (record[rendererName] && typeof record[rendererName] === "object") output.push(record[rendererName]);
    const values = Object.values(record);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] && typeof values[index] === "object") stack.push(values[index]);
    }
  }
  return output;
}

type BrowseTrackMetadata = {
  artist?: string;
  artists?: string[];
  artwork?: string;
  album?: string;
  genre?: string;
  /** Artist page: header name/artists backfill byline-less rows. */
  headerArtistFallback?: boolean;
  /** Counts surviving tracks (post dedupe/drop) toward the limit. */
  countCollected?: (tracks: MusicTrack[]) => number;
};

async function browseTracksWithContinuation(
  initialPayload: Obj,
  limit: number,
  releaseMetadata?: BrowseTrackMetadata
): Promise<MusicTrack[]> {
  // Header backfill: album/playlist/artist pages carry the credit,
  // cover and album name in the browse header while track rows often
  // have blank bylines. Dropping those rows as "Unknown Artist" (or
  // showing them uncredited) broke albums/playlists whose rows rely
  // on the header.
  const header = findBrowseHeader(initialPayload);
  const headerArtwork = header
    ? upgradeThumbnail(thumbnailUrl(header.thumbnail ?? header.foregroundThumbnail ?? header))
    : "";
  const headerArtists = releaseHeaderArtists(initialPayload);
  const headerTitle = browseHeaderTitle(initialPayload);
  const fallbackArtists = releaseMetadata?.artists ??
    (releaseMetadata?.artist ? [releaseMetadata.artist] :
      releaseMetadata?.headerArtistFallback
        ? (headerArtists.length > 0 ? headerArtists : headerTitle ? [headerTitle] : [])
        : []);
  const album = releaseMetadata?.album ?? "";
  const genre = releaseMetadata?.genre ?? browseHeaderGenre(initialPayload);
  const artwork = releaseMetadata?.artwork || headerArtwork;
  const countCollected = releaseMetadata?.countCollected ??
    ((tracks: MusicTrack[]) => dropPlaceholderArtistTracks(tracks).length);

  let collected: MusicTrack[] = [];
  const seenTokens = new Set<string>();
  let payload = initialPayload;
  for (let page = 0; page < 12; page += 1) {
    // Select the tracklist shelf by title/type. Picking the largest shelf
    // relabelled recommendation shelves as the album/playlist tracklist.
    const section = selectTracklistSection(payload);
    if (!section) break;
    const pageTracks = shelfRows(section)
      .map(mapTrack)
      .filter((item): item is MusicTrack => Boolean(item))
      .map((track) => ({
        ...track,
        // Keep ALL credited artists: album rows often have a blank byline
        // and navigation metadata names only the entry-point artist, so
        // union the track credit with the full album credit.
        artist: mergeArtistCredits(track.artist, fallbackArtists) || track.artist,
        artwork: artwork || track.artwork,
        album: track.album || album || undefined,
        genre: track.genre || genre || undefined
      }));
    // Only page-boundary overlap is deduped: a playlist that intentionally
    // lists a song twice keeps both copies (global uniqueById dropped
    // them, and could also stop pagination early by undercounting).
    collected = appendPageWithBoundaryDedupe(collected, pageTracks);
    // Paginate post-filter: rows that will be dropped (placeholder
    // artist, duplicates) do not count toward the limit, so later
    // pages replace them instead of the album/playlist coming up short.
    if (countCollected(collected) >= limit) break;
    const token = continuationTokens(section).find((candidate) => !seenTokens.has(candidate));
    if (!token) break;
    seenTokens.add(token);
    try {
      payload = await innerTubePost(BROWSE_URL, { continuation: token }, { timeoutMs: 8_000 });
    } catch {
      // A later page failing (e.g. 429) must not discard the tracks
      // already gathered; return the partial tracklist.
      break;
    }
  }
  return dropPlaceholderArtistTracks(collected).slice(0, limit);
}

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

async function innerTubePost(url: string, body: Obj, options: { timeoutMs?: number; profile?: InnerTubeProfile; signal?: AbortSignal } = {}): Promise<Obj> {
  const profile = options.profile ?? SEARCH_PROFILES[0];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 12_000);
  // Caller cancellation (stale search / mood art when typing starts) must
  // actually stop the request instead of competing with the real search.
  const onCallerAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: "https://music.youtube.com",
        Referer: "https://music.youtube.com/",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "X-YouTube-Client-Name": "67",
        "X-YouTube-Client-Version": profile.clientVersion,
        ...(profile.visitorData ? { "X-Goog-Visitor-Id": profile.visitorData } : {})
      },
      body: JSON.stringify({ context: { client: profile }, ...body })
    });

    if (!response.ok) {
      throw new InnerTubeError(
        "YouTube Music InnerTube request failed (" + response.status + "). Please try again.",
        response.status
      );
    }
    // Stream with a hard byte budget instead of downloading the whole body
    // and only then discovering it was over 5 MB.
    const bodyText = await readBoundedText(response, MAX_INNERTUBE_BYTES, "YouTube Music");
    try {
      const parsed = JSON.parse(bodyText) as Obj;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not an object");
      }
      return parsed;
    } catch {
      throw new InnerTubeError("YouTube Music returned an invalid response. Please try again.");
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new InnerTubeError("YouTube Music request timed out. Check your connection and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function searchRequest(query: string, params?: string, signal?: AbortSignal): Promise<Obj> {
  const body = { query, ...(params ? { params } : {}) };
  try {
    return await innerTubePost(SEARCH_URL, body, { timeoutMs: SEARCH_TIMEOUT_MS, signal });
  } catch (error) {
    // A rejected filter (HTTP 400) justifies one unfiltered retry.
    if (params && error instanceof InnerTubeError && error.status === 400) {
      return innerTubePost(SEARCH_URL, { query }, { timeoutMs: SEARCH_TIMEOUT_MS, signal });
    }
    // 403/429/5xx/timeout: exactly one retry on the fallback profile with
    // a freshly fetched visitorData. (Observed: Songs 403 + other
    // categories timing out at 15s with no visitor identity at all.)
    const status = error instanceof InnerTubeError ? error.status : undefined;
    const message = error instanceof Error ? error.message : "";
    if (!shouldRetryInnerTube(status, message)) throw error;
    const visitorData = await freshVisitorData();
    return innerTubePost(SEARCH_URL, body, {
      timeoutMs: SEARCH_TIMEOUT_MS, signal,
      profile: { ...SEARCH_PROFILES[1], ...(visitorData ? { visitorData } : {}) }
    });
  }
}

/** Last-resort song search via the main YouTube InnerTube endpoint. */
async function fallbackWebTrackSearch(query: string, limit: number): Promise<MusicTrack[]> {
  const payload = await innerTubePost(
    "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
    { query: `${query} official audio` },
    { timeoutMs: SEARCH_TIMEOUT_MS, profile: { clientName: "WEB", clientVersion: "2.20260707.00.00", hl: "en", gl: "IN" } }
  );
  return collectRenderers(payload, "videoRenderer").map((item) => {
    const videoId = item.videoId;
    const title = readText(item.title).trim();
    if (!isValidVideoId(videoId) || !title) return null;
    const artist = readText(item.ownerText).trim() || "Unknown Artist";
    return {
      id: "youtube:" + videoId, source: "youtube_music" as const, sourceTrackId: videoId,
      youtubeVideoId: videoId,
      youtubeUrl: "https://music.youtube.com/watch?v=" + encodeURIComponent(videoId),
      permalink: "https://music.youtube.com/watch?v=" + encodeURIComponent(videoId),
      title, artist, artwork: imageFor(item, videoId),
      durationMs: parseDuration(readText(item.lengthText)) * 1000, isStreamable: true
    } as MusicTrack;
  }).filter((item): item is MusicTrack => Boolean(item)).slice(0, limit);
}

function parseDuration(value: string): number {
  const match = value.match(/(?:^|\D)(\d{1,2}:\d{2}(?::\d{2})?)(?:\D|$)/);
  if (!match) return 0;
  const parts = match[1].split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part)) || parts[parts.length - 1] > 59) return 0;
  if (parts.length === 3 && parts[1] > 59) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function bylineFor(item: Obj): Obj | undefined {
  return item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text ??
    item.shortBylineText ?? item.longBylineText ?? item.subtitle ?? item.ownerText ?? item.author;
}

function linkedArtistsFor(item: Obj): string[] {
  const byline = bylineFor(item);
  const runs: Obj[] = Array.isArray(byline?.runs) ? byline.runs : [];
  return runs
    .filter((run) => {
      const id = run.navigationEndpoint?.browseEndpoint?.browseId ?? "";
      return typeof id === "string" && id.startsWith("UC") && readText(run).trim().length > 0;
    })
    .map((run) => readText(run).trim());
}

function artistFor(item: Obj): string {
  // Linked artist runs are authoritative: one linked run named
  // "Simon & Garfunkel" is one artist, never re-split from text.
  return parseTrackByline(bylineFor(item), linkedArtistsFor(item)).artist || "Unknown Artist";
}

/** First linked artist channel (UC…) in a track byline, when present. */
function artistIdFor(item: Obj): string | undefined {
  const byline = item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text ?? item.shortBylineText;
  const runs: Obj[] = Array.isArray(byline?.runs) ? byline.runs : [];
  const id = runs
    .map((run) => run.navigationEndpoint?.browseEndpoint?.browseId)
    .find((browseId) => typeof browseId === "string" && /^UC[A-Za-z0-9_-]{10,}$/.test(browseId));
  return typeof id === "string" ? id : undefined;
}

function mapTrack(item: Obj): MusicTrack | null {
  if (!item || typeof item !== "object") return null;
  // Podcast episodes / shows are not songs; they used to appear in song
  // lists as playable "Unknown Artist" rows.
  if (isNonSongRow(item)) return null;
  const titleData = item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const title = titleFor(item).trim();
  const rawVideoId =
    item.playlistItemData?.videoId ??
    item.videoId ??
    item.navigationEndpoint?.watchEndpoint?.videoId ??
    item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ??
    titleData?.runs?.find((run: Obj) => run.navigationEndpoint?.watchEndpoint?.videoId)?.navigationEndpoint?.watchEndpoint?.videoId;

  // Unvalidated IDs flowed into playback, artwork URLs and external links.
  if (!isValidVideoId(rawVideoId) || !title) return null;
  const videoId = rawVideoId;

  const durationCandidates = [
    readText(item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text),
    readText(item.lengthText),
    readText(item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text)
  ];
  const durationSeconds = durationCandidates.map(parseDuration).find((value) => value > 0) ?? 0;

  return {
    id: "youtube:" + videoId,
    source: "youtube_music",
    sourceTrackId: videoId,
    youtubeVideoId: videoId,
    youtubeUrl: "https://music.youtube.com/watch?v=" + encodeURIComponent(videoId),
    permalink: "https://music.youtube.com/watch?v=" + encodeURIComponent(videoId),
    title,
    // Byline-less rows: a "(feat. X)" credit in the title is real metadata,
    // better than "Unknown Artist" (dedupe later merges the full credit).
    artist: (() => {
      const credited = artistFor(item);
      if (credited !== "Unknown Artist") return credited;
      const feat = title.match(/\(\s*(?:feat\.?|ft\.?|featuring)\s+([^)]+)\)/i);
      return feat ? feat[1].trim() : credited;
    })(),
    artistId: artistIdFor(item),
    // Album/genre from the byline ("Song \u2022 Artist \u2022 Album \u2022 3:13");
    // dropping them left stats/Re'cap album+genre permanently empty.
    ...(() => {
      const parsed = parseTrackByline(bylineFor(item), linkedArtistsFor(item));
      return {
        ...(parsed.album ? { album: parsed.album } : {}),
        ...(parsed.genre ? { genre: parsed.genre } : {})
      };
    })(),
    artwork: imageFor(item, videoId),
    durationMs: durationSeconds * 1000,
    isStreamable: true
  };
}

function mapPlaylist(item: Obj): MusicPlaylist | null {
  const browseId = browseIdFor(item);
  const endpointId = item.navigationEndpoint?.watchPlaylistEndpoint?.playlistId ?? "";
  const rawId = (typeof endpointId === "string" && endpointId) || browseId;
  const playlistId = rawId.startsWith("VL") ? rawId.slice(2) : rawId;
  const title = titleFor(item).trim();

  if (!/^(PL|RDCLAK|OLAK)[A-Za-z0-9_-]+$/.test(playlistId) || !title) return null;

  return {
    id: "youtube-playlist:" + playlistId,
    source: "youtube_music",
    sourcePlaylistId: playlistId,
    title,
    subtitle: readText(item.subtitle ?? item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text) || "YouTube Music playlist",
    artwork: imageFor(item),
    trackIds: [],
    trackCount: 0,
    permalink: "https://music.youtube.com/playlist?list=" + encodeURIComponent(playlistId)
  };
}

function mapArtist(item: Obj): MusicArtist | null {
  const browseId = browseIdFor(item);
  const name = titleFor(item).trim();
  if (!/^UC[A-Za-z0-9_-]{10,}$/.test(browseId) || !name || isPlaceholderArtistName(name)) return null;

  return {
    id: "youtube-artist:" + browseId,
    sourceArtistId: browseId,
    name,
    // "" when no handle can be derived; the UI shows a generic label
    // instead of a fabricated "@" for non-Latin names.
    handle: artistHandle(name),
    bio: readText(item.subtitle ?? item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text),
    artwork: imageFor(item),
    followerCount: 0,
    trackCount: 0
  };
}

function searchItems(payload: Obj): Obj[] {
  return [
    ...collectRenderers(payload, "musicResponsiveListItemRenderer"),
    ...collectRenderers(payload, "musicTwoRowItemRenderer")
  ];
}

/**
 * Search with continuation pagination until `limit` items survive the
 * caller's post-filter. The old early return at ceil(limit * 0.6)
 * shipped ~60% of the requested results whenever page 1 cleared that
 * bar, and post-filter drops (dedupe, placeholder artists, album/
 * playlist id checks) shrank it further.
 */
async function searchPaged<T extends { id: string }>(
  query: string,
  params: string | undefined,
  limit: number,
  mapItem: (payload: Obj) => T[],
  signal?: AbortSignal,
  refine?: (items: T[]) => T[]
): Promise<T[]> {
  const payload = await searchRequest(query, params, signal);
  return collectSearchPages(
    { items: mapItem(payload), continuationTokens: continuationTokens(payload) },
    limit,
    async (continuation) => {
      const next = await innerTubePost(SEARCH_URL, { continuation }, { timeoutMs: SEARCH_TIMEOUT_MS, signal });
      return { items: mapItem(next), continuationTokens: continuationTokens(next) };
    },
    6,
    refine ? (items) => refine(items).length : undefined
  );
}

async function cachedCategory<T>(key: string, load: () => Promise<T[]>): Promise<T[]> {
  const hit = searchCache.get(key) as T[] | undefined;
  if (hit) return hit;
  const generation = getDataGeneration();
  return coalesce(searchInFlight, key, async () => {
    const value = await load();
    if (value.length && isCurrentDataGeneration(generation)) searchCache.set(key, value);
    return value;
  });
}

export type YouTubeMusicSearchAll = {
  songs: MusicTrack[]; artists: MusicArtist[]; albums: MusicRelease[]; playlists: MusicPlaylist[];
};

/** Parse every category out of ONE unfiltered search payload (pure). */
export function parseSearchAll(payload: Obj, query: string): YouTubeMusicSearchAll {
  const items = searchItems(payload);
  const songs = rankTracksForQuery(dropPlaceholderArtistTracks(dedupeSameSongs(uniqueById(
    collectRenderers(payload, "musicResponsiveListItemRenderer").map(mapTrack).filter((i): i is MusicTrack => Boolean(i))
  ))), query).slice(0, 20);
  return {
    songs,
    artists: uniqueById(items.map(mapArtist).filter((i): i is MusicArtist => Boolean(i))).slice(0, 20),
    albums: uniqueById(items.map(mapRelease).filter((i): i is MusicRelease => Boolean(i))
      .filter((i) => /^(MPRE|OLAK|M(?!PSP))/.test(i.browseId))).slice(0, 20),
    playlists: uniqueById(items.map(mapPlaylist).filter((i): i is MusicPlaylist => Boolean(i))).slice(0, 20)
  };
}

/**
 * "All" search in ONE InnerTube request instead of four filtered ones
 * competing for bandwidth/rate-limit. Category tabs still use the
 * filtered searches for depth.
 */
export async function searchYouTubeMusicAll(query: string, signal?: AbortSignal): Promise<YouTubeMusicSearchAll> {
  const normalized = typeof query === "string" ? query.trim().slice(0, 200) : "";
  const empty: YouTubeMusicSearchAll = { songs: [], artists: [], albums: [], playlists: [] };
  if (!normalized) return empty;
  const key = `all:${normalized.toLowerCase()}`;
  const hit = searchCache.get(key) as YouTubeMusicSearchAll | undefined;
  if (hit) return hit;
  const generation = getDataGeneration();
  return coalesce(searchInFlight, key, async () => {
    const payload = await searchRequest(normalized, undefined, signal);
    const result = parseSearchAll(payload, normalized);
    if ((result.songs.length || result.artists.length || result.albums.length) && isCurrentDataGeneration(generation)) searchCache.set(key, result);
    return result;
  });
}

export async function searchYouTubeMusicTracks(query: string, limit = 25, signal?: AbortSignal): Promise<MusicTrack[]> {
  const normalized = typeof query === "string" ? query.trim().slice(0, 200) : "";
  const safe = safeLimit(limit, 25, 100);
  if (!normalized || safe === 0) return [];
  const mapTracks = (payload: Obj) =>
    collectRenderers(payload, "musicResponsiveListItemRenderer")
      .map(mapTrack)
      .filter((item): item is MusicTrack => Boolean(item));

  const generation = getDataGeneration();
  const cacheKey = `tracks:${normalized.toLowerCase()}:${safe}`;
  const cached = searchCache.get(cacheKey) as MusicTrack[] | undefined;
  if (cached) return cached;
  const refine = (items: MusicTrack[]) =>
    rankTracksForQuery(dropPlaceholderArtistTracks(dedupeSameSongs(uniqueById(items))), normalized);
  let tracks: MusicTrack[];
  try {
    tracks = await searchPaged(normalized, FILTER_SONGS, safe, mapTracks, signal, refine);
    if (refine(tracks).length === 0) tracks = await searchPaged(normalized, undefined, safe, mapTracks, signal, refine);
  } catch (error) {
    // Both Music profiles failed: main-YouTube search still returns songs.
    tracks = await fallbackWebTrackSearch(normalized, safe).catch(() => { throw error; });
  }
  const ranked = refine(tracks).slice(0, safe);
  if (ranked.length && isCurrentDataGeneration(generation)) searchCache.set(cacheKey, ranked);
  return ranked;
}

export async function getDiscoveryTracks(limit = 20): Promise<MusicTrack[]> {
  return searchYouTubeMusicTracks("top hits songs", safeLimit(limit, 20, 100));
}

export async function searchYouTubeMusicPlaylists(query: string, limit = 12, signal?: AbortSignal): Promise<MusicPlaylist[]> {
  const normalized = typeof query === "string" ? query.trim().slice(0, 200) : "";
  const safe = safeLimit(limit, 12, 50);
  if (!normalized || safe === 0) return [];
  return cachedCategory(`playlists:${normalized.toLowerCase()}:${safe}`, () => searchPaged(normalized, FILTER_PLAYLISTS, safe, (payload) =>
    searchItems(payload).map(mapPlaylist).filter((item): item is MusicPlaylist => Boolean(item)), signal
  ));
}

export async function getFeaturedPlaylists(limit = 8): Promise<MusicPlaylist[]> {
  return searchYouTubeMusicPlaylists("popular music playlists", safeLimit(limit, 8, 50));
}

export async function searchYouTubeMusicArtists(query: string, limit = 20, signal?: AbortSignal): Promise<MusicArtist[]> {
  const normalized = typeof query === "string" ? query.trim().slice(0, 200) : "";
  const safe = safeLimit(limit, 20, 50);
  if (!normalized || safe === 0) return [];
  return cachedCategory(`artists:${normalized.toLowerCase()}:${safe}`, () => searchPaged(normalized, FILTER_ARTISTS, safe, (payload) =>
    searchItems(payload).map(mapArtist).filter((item): item is MusicArtist => Boolean(item)), signal
  ));
}

/** Search YouTube Music album and EP shelves. */
export async function searchYouTubeMusicAlbums(query: string, limit = 20, signal?: AbortSignal): Promise<MusicRelease[]> {
  const normalized = typeof query === "string" ? query.trim().slice(0, 200) : "";
  const safe = safeLimit(limit, 20, 50);
  if (!normalized || safe === 0) return [];
  return cachedCategory(`albums:${normalized.toLowerCase()}:${safe}`, () => searchPaged(normalized, FILTER_ALBUMS, safe, (payload) =>
    searchItems(payload)
      .map(mapRelease)
      .filter((item): item is MusicRelease => Boolean(item))
      .filter((item) => /^(MPRE|OLAK|M(?!PSP))/.test(item.browseId)), signal
  ));
}

/**
 * Fetches the "Up Next" / Radio queue for a track directly from InnerTube /next
 */
export async function getYouTubeMusicUpNextTracks(videoId: string, limit = 20): Promise<MusicTrack[]> {
  const cleanId = typeof videoId === "string" ? videoId.replace(/^youtube:/i, "").trim() : "";
  const safe = safeLimit(limit, 20, 100);
  if (!isValidVideoId(cleanId) || safe === 0) return [];
  const payload = await innerTubePost(NEXT_URL, {
    videoId: cleanId,
    enablePersistentPlaylistPanel: true,
    isAudioOnly: true
  });
  const panelItems = collectRenderers(payload, "playlistPanelVideoRenderer");
  const tracks = panelItems.map(mapTrack).filter((item): item is MusicTrack => Boolean(item));
  return dropPlaceholderArtistTracks(dedupeSameSongs(uniqueById(tracks))).slice(0, safe);
}

/**
 * Fetches tracks inside a YouTube Music playlist via InnerTube /browse
 */
export async function getYouTubeMusicPlaylistTracks(playlistId: string, limit = 100): Promise<MusicTrack[]> {
  const cleanId = typeof playlistId === "string"
    ? playlistId.replace(/^youtube-playlist:/i, "").trim()
    : "";
  const safe = safeLimit(limit, 100, 500);
  if (!/^[A-Za-z0-9_-]{10,128}$/.test(cleanId) || safe === 0) return [];
  const browseId = cleanId.startsWith("VL") ? cleanId : `VL${cleanId}`;
  const payload = await browsePayload(browseId);
  return browseTracksWithContinuation(payload, safe);
}

export async function openTrackInYouTubeMusic(track: MusicTrack): Promise<void> {
  // Allowlist: rebuild the URL from a validated video ID instead of
  // opening whatever string happened to be stored on the track.
  const url = youtubeMusicWatchUrl(track);
  if (!url) throw new Error("This track does not have a playable link.");
  await Linking.openURL(url);
}

/**
 * Loads an artist's native YouTube Music page catalogue for in-app discovery.
 * The artist browse ID is the UC... channel ID returned by artist search.
 */
export async function getYouTubeMusicArtistTracks(artistId: string, limit = 30): Promise<MusicTrack[]> {
  const browseId = typeof artistId === "string" ? artistId.trim() : "";
  const safe = safeLimit(limit, 30, 200);
  if (!/^UC[A-Za-z0-9_-]{10,}$/.test(browseId) || safe === 0) return [];
  const key = `artistTracks:${browseId}:${safe}`;
  const hit = artistResultCache.get(key) as MusicTrack[] | undefined;
  if (hit) return hit;
  const generation = getDataGeneration();
  return coalesce(artistInFlight, key, async () => {
    const payload = await browsePayload(browseId);
    const tracks = dedupeSameSongs(await browseTracksWithContinuation(payload, safe, {
      headerArtistFallback: true,
      countCollected: (items) => dropPlaceholderArtistTracks(dedupeSameSongs(items)).length
    }));
    if (tracks.length && isCurrentDataGeneration(generation)) artistResultCache.set(key, tracks);
    return tracks;
  });
}

/**
 * Artist-page hero image for a UC… channel id, from the browse header.
 * Used as the Re'cap artist-photo fallback when artist search has no
 * matching channel avatar. Returns "" when the header carries no image.
 */
export async function getYouTubeMusicArtistHeroImage(artistId: string): Promise<string> {
  const browseId = typeof artistId === "string" ? artistId.trim() : "";
  if (!/^UC[A-Za-z0-9_-]{10,}$/.test(browseId)) return "";
  const payload = await browsePayload(browseId);
  const headers = [
    ...collectRenderers(payload, "musicImmersiveHeaderRenderer"),
    ...collectRenderers(payload, "musicVisualHeaderRenderer"),
    ...collectRenderers(payload, "musicDetailHeaderRenderer")
  ];
  for (const header of headers) {
    for (const candidate of [header.thumbnail, header.foregroundThumbnail, header.background, header]) {
      const raw = thumbnailUrl(candidate);
      if (raw) return upgradeThumbnail(raw);
    }
  }
  return "";
}

export type MusicRelease = {
  id: string;
  browseId: string;
  title: string;
  subtitle: string;
  artwork: string;
  kind: "album" | "ep" | "single";
  trackCount: number;
  /** Full credited album artists from the card byline, when linked. */
  artist: string;
};

function mapRelease(item: Obj): MusicRelease | null {
  const browseId = browseIdFor(item);
  const title = titleFor(item).trim();
  if (!browseId || !title) return null;
  const byline = item.subtitle ?? item.subtitleText ?? item.shortBylineText ??
    item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const details = readText(byline);
  const normalized = details.toLowerCase();
  const kind = /\bep\b/.test(normalized) ? "ep" : /\bsingle\b/.test(normalized) ? "single" : "album";
  const countMatch = details.match(/(\d+)\s*(?:songs?|tracks?)/i);
  return {
    id: "youtube-release:" + browseId,
    browseId,
    title,
    subtitle: details || (kind === "album" ? "Album" : kind === "ep" ? "EP" : "Single"),
    artwork: imageFor(item),
    kind,
    trackCount: countMatch ? Number(countMatch[1]) : 0,
    artist: linkedArtistNames(byline).join(", ") ||
      parseTrackByline(byline).artist
  };
}

/** Reads the artist's catalogue shelves, including album, EP and single cards. */
export async function getYouTubeMusicArtistReleases(artistId: string, limit = 30): Promise<MusicRelease[]> {
  const browseId = typeof artistId === "string" ? artistId.trim() : "";
  const safe = safeLimit(limit, 30, 200);
  if (!/^UC[A-Za-z0-9_-]{10,}$/.test(browseId) || safe === 0) return [];
  const cacheKey = `artistReleases:${browseId}:${safe}`;
  const cachedReleases = artistResultCache.get(cacheKey) as MusicRelease[] | undefined;
  if (cachedReleases) return cachedReleases;
  return coalesce(artistInFlight, cacheKey, () => loadArtistReleases(browseId, safe, cacheKey));
}

async function loadArtistReleases(browseId: string, safe: number, cacheKey: string): Promise<MusicRelease[]> {
  const generation = getDataGeneration();
  const collected: MusicRelease[] = [];
  const seenTokens = new Set<string>();
  let payload = await browsePayload(browseId);

  for (let page = 0; page < 12; page += 1) {
    const cards = [
      ...collectRenderers(payload, "musicTwoRowItemRenderer"),
      ...collectRenderers(payload, "musicResponsiveListItemRenderer")
    ];
    collected.push(...cards
      .map(mapRelease)
      .filter((item): item is MusicRelease => Boolean(item))
      .filter((item) => /^(MPRE|OLAK|M(?!PSP))/.test(item.browseId)));

    if (uniqueById(collected).length >= safe) break;
    const token = continuationTokens(payload).find((candidate) => !seenTokens.has(candidate));
    if (!token) break;
    seenTokens.add(token);
    try {
      payload = await innerTubePost(BROWSE_URL, { continuation: token }, { timeoutMs: 8_000 });
    } catch {
      // Keep the releases already gathered instead of failing the page.
      break;
    }
  }

  const releases = uniqueById(collected).slice(0, safe);
  if (releases.length && isCurrentDataGeneration(generation)) artistResultCache.set(cacheKey, releases);
  return releases;
}

export type YouTubeMusicRelease = {
  tracks: MusicTrack[];
  /** Full album artist list from the browse header, entry-point independent. */
  artist: string;
};

/**
 * Loads an album/EP/single with its full artist list. The header strapline
 * credits every album artist; navigation metadata (the artist page the
 * release was opened from) names only one and is used only as a fallback.
 */
export async function getYouTubeMusicRelease(
  releaseBrowseId: string,
  limit = 100,
  releaseMetadata?: { artist?: string; artwork?: string }
): Promise<YouTubeMusicRelease> {
  const browseId = typeof releaseBrowseId === "string" ? releaseBrowseId.trim() : "";
  const safe = safeLimit(limit, 100, 500);
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(browseId) || safe === 0) return { tracks: [], artist: "" };
  const payload = await browsePayload(browseId);
  const headerArtists = releaseHeaderArtists(payload);
  const artists = headerArtists.length > 0
    ? headerArtists
    : releaseMetadata?.artist ? [releaseMetadata.artist] : [];
  const tracks = await browseTracksWithContinuation(payload, safe, {
    artists,
    artwork: releaseMetadata?.artwork,
    album: browseHeaderTitle(payload) || undefined
  });
  return { tracks, artist: artists.join(", ") };
}

/** Loads all playable tracks from an album, EP or single browse page. */
export async function getYouTubeMusicReleaseTracks(
  releaseBrowseId: string,
  limit = 100,
  releaseMetadata?: { artist?: string; artwork?: string }
): Promise<MusicTrack[]> {
  return (await getYouTubeMusicRelease(releaseBrowseId, limit, releaseMetadata)).tracks;
}
