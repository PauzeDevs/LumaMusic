/**
 * Pure InnerTube parsing/validation helpers, kept free of React Native
 * imports so they can be unit-tested directly.
 */

export type Obj = Record<string, any>;

export const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isValidVideoId(value: unknown): value is string {
  return typeof value === "string" && VIDEO_ID_PATTERN.test(value);
}

/** Sanitise a caller-supplied limit: NaN/Infinity/negative must not slice weirdly or paginate forever. */
export function safeLimit(value: unknown, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return Math.max(0, Math.min(max, Math.floor(fallback)));
  return Math.max(0, Math.min(max, Math.floor(parsed)));
}

export function readText(value: any): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value.text === "string") return value.text;
  if (Array.isArray(value.runs)) {
    return value.runs.map((run: Obj) => (typeof run?.text === "string" ? run.text : "")).join("");
  }
  return typeof value.simpleText === "string" ? value.simpleText : "";
}

/**
 * Artist handle derived from the display name, Unicode-aware. Returns ""
 * when nothing handle-like remains instead of fabricating a bare "@"
 * (which is what every non-Latin artist name used to collapse to).
 */
export function artistHandle(name: string): string {
  if (typeof name !== "string") return "";
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}._]+/gu, "")
    .replace(/^[._]+|[._]+$/g, "");
  return slug ? `@${slug}` : "";
}

const MAX_CONTINUATION_TOKEN_LENGTH = 8192;

function pushToken(output: string[], token: unknown) {
  if (
    typeof token === "string" &&
    token.length > 0 &&
    token.length <= MAX_CONTINUATION_TOKEN_LENGTH &&
    !output.includes(token)
  ) {
    output.push(token);
  }
}

/**
 * Continuation tokens from the structures that actually carry page
 * continuations. The previous version accepted a `continuation` field on
 * ANY object in the payload, so an unrelated menu/shelf token could be
 * followed as if it were the next page.
 */
export function continuationTokens(root: any): string[] {
  const output: string[] = [];
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 50_000 && output.length < 100) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    visited += 1;
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const record = current as Obj;

    const item = record.continuationItemRenderer;
    if (item && typeof item === "object") {
      pushToken(output, item.continuationEndpoint?.continuationCommand?.token);
    }
    // Shelf-level continuations: `continuations: [{ nextContinuationData: { continuation } }]`
    if (Array.isArray(record.continuations)) {
      for (const entry of record.continuations) {
        pushToken(output, entry?.nextContinuationData?.continuation);
        pushToken(output, entry?.reloadContinuationData?.continuation);
      }
    }
    if (record.nextContinuationData && typeof record.nextContinuationData === "object") {
      pushToken(output, record.nextContinuationData.continuation);
    }

    const values = Object.values(record);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] && typeof values[index] === "object") stack.push(values[index]);
    }
  }
  return output;
}

type Shelf = { shelf: Obj; title: string; isContinuation: boolean; order: number };

function collectShelves(root: any): Shelf[] {
  const shelves: Shelf[] = [];
  const stack: unknown[] = [root];
  let visited = 0;
  let order = 0;
  while (stack.length > 0 && visited < 50_000) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    visited += 1;
    if (Array.isArray(current)) {
      // Preserve document order so "first shelf" tie-breaking is meaningful.
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const record = current as Obj;
    const shelf = record.musicShelfRenderer ?? record.musicShelfContinuation ??
      record.musicPlaylistShelfRenderer ?? record.musicPlaylistShelfContinuation;
    if (shelf && typeof shelf === "object" && Array.isArray(shelf.contents)) {
      shelves.push({
        shelf,
        title: readText(shelf.title).trim(),
        isContinuation: Boolean(record.musicShelfContinuation || record.musicPlaylistShelfContinuation),
        order: order++
      });
      continue;
    }
    const values = Object.values(record);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] && typeof values[index] === "object") stack.push(values[index]);
    }
  }
  return shelves;
}

const TRACKLIST_TITLES = new Set([
  "songs", "top songs", "tracks", "tracklist", "track list",
  "popular", "top tracks", "all songs", "latest songs"
]);
// Shelves that are never the release/playlist tracklist. Relabelling one of
// these as the tracklist (the old "largest shelf" behaviour) showed
// recommendations as if they were the album's songs.
const NON_TRACKLIST_TITLE =
  /\b(you might also like|more from|related|recommend\w*|fans also like|similar|also like|up next|radio|videos?|playlists?|albums?|singles?|eps?|artists?|about|lyrics)\b/i;

function shelfScore({ title, isContinuation }: Shelf): number | null {
  const normalized = title.toLowerCase().trim();
  if (isContinuation) return 90;
  // Untitled shelf on a browse page is usually the main list, but it must
  // not beat a shelf actually titled "... Songs" (70) when both exist.
  if (!normalized) return 60;
  if (TRACKLIST_TITLES.has(normalized)) return 100;
  if (NON_TRACKLIST_TITLE.test(normalized)) return null;
  if (/\b(songs?|tracks?)\b/i.test(normalized)) return 70;
  return 10; // e.g. a playlist shelf titled with the playlist name.
}

/**
 * Select the tracklist shelf by title/type, never by size. Returns null
 * when the page only carries recommendation/other shelves, so callers
 * show nothing instead of mislabelled recommendations.
 */
export function selectTracklistSection(root: any): Obj | null {
  const candidates = collectShelves(root)
    .map((entry) => ({ entry, score: shelfScore(entry) }))
    .filter((item): item is { entry: Shelf; score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score || a.entry.order - b.entry.order);
  return candidates[0]?.entry.shelf ?? null;
}

/** Direct rows of a shelf (not nested renderers from embedded cards/menus). */
export function shelfRows(section: Obj | null): Obj[] {
  if (!section || !Array.isArray(section.contents)) return [];
  const rows: Obj[] = [];
  for (const entry of section.contents) {
    const row = entry?.musicResponsiveListItemRenderer;
    if (row && typeof row === "object") rows.push(row);
  }
  return rows;
}

const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com",
  "music.youtube.com", "youtu.be", "www.youtu.be",
  "youtube-nocookie.com", "www.youtube-nocookie.com"
]);

/** Extract a validated video ID from watch/youtu.be/shorts/embed/live/v URLs. */
export function extractVideoIdFromUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return "";

  if (host === "youtu.be" || host === "www.youtu.be") {
    const id = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    return isValidVideoId(id) ? id : "";
  }
  const fromQuery = parsed.searchParams.get("v") ?? "";
  if (isValidVideoId(fromQuery)) return fromQuery;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length >= 2 && ["shorts", "embed", "live", "v"].includes(segments[0])) {
    return isValidVideoId(segments[1]) ? segments[1] : "";
  }
  return "";
}

type TrackIdLike = {
  id?: unknown;
  youtubeVideoId?: unknown;
  sourceTrackId?: unknown;
  youtubeUrl?: unknown;
};

/**
 * Resolve a validated YouTube video ID for a track, trying each stored
 * field in turn. An invalid stored ID no longer shadows a valid URL.
 */
export function extractYouTubeVideoId(track: TrackIdLike): string {
  if (!track || typeof track !== "object") return "";
  const candidates: unknown[] = [
    typeof track.youtubeVideoId === "string" ? track.youtubeVideoId.trim() : "",
    typeof track.sourceTrackId === "string"
      ? track.sourceTrackId.replace(/^youtube:/i, "").trim()
      : "",
    typeof track.id === "string" && track.id.startsWith("youtube:")
      ? track.id.slice("youtube:".length).trim()
      : ""
  ];
  for (const candidate of candidates) {
    if (isValidVideoId(candidate)) return candidate;
  }
  return extractVideoIdFromUrl(track.youtubeUrl);
}

/**
 * Allowlisted YouTube Music watch URL for opening externally, or null.
 * Never passes a stored URL straight to Linking.openURL: a poisoned
 * `youtubeUrl` could otherwise open arbitrary schemes/hosts.
 */
export function youtubeMusicWatchUrl(track: TrackIdLike): string | null {
  const videoId = extractYouTubeVideoId(track);
  if (!videoId) return null;
  return `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}
