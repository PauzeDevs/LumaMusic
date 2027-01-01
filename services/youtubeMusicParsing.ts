/**
 * Pure InnerTube parsing/validation helpers, kept free of React Native
 * imports so they can be unit-tested directly.
 */

import { isPlaceholderArtistPart, splitArtistCredits } from "./artistCredits";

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

/** Linked artist-channel (UC…) names in a byline/strapline text object, in order. */
export function linkedArtistNames(value: any): string[] {
  const runs: Obj[] = Array.isArray(value?.runs) ? value.runs : [];
  const names: string[] = [];
  for (const run of runs) {
    const id = run?.navigationEndpoint?.browseEndpoint?.browseId;
    const name = typeof run?.text === "string" ? run.text.trim() : "";
    if (typeof id === "string" && /^UC[A-Za-z0-9_-]{10,}$/.test(id) && name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

const HEADER_RENDERERS = [
  "musicResponsiveHeaderRenderer",
  "musicDetailHeaderRenderer",
  "musicImmersiveHeaderRenderer",
  "musicVisualHeaderRenderer"
];

/**
 * Full album artist list from the release browse header, independent of
 * which artist page the release was opened from. Album track rows often
 * carry an empty byline (e.g. Bermuda Triangle: every row blank), and the
 * header strapline is the only place crediting all album artists
 * ("Cheema Y & Gur Sidhu"). Navigation params only ever name the single
 * entry-point artist, which is how the other artists went missing.
 */
export function findBrowseHeader(root: any): Obj | null {
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 50_000) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    visited += 1;
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const record = current as Obj;
    for (const rendererName of HEADER_RENDERERS) {
      const header = record[rendererName];
      if (header && typeof header === "object") return header;
    }
    const values = Object.values(record);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] && typeof values[index] === "object") stack.push(values[index]);
    }
  }
  return null;
}

export function releaseHeaderArtists(root: any): string[] {
  const header = findBrowseHeader(root);
  if (!header) return [];
  for (const field of ["straplineTextOne", "subtitle", "secondSubtitle"]) {
    const names = linkedArtistNames(header[field]);
    if (names.length > 0) return names;
  }
  // Unlinked strapline (plain text credit): keep it whole rather than
  // dropping to the single navigation artist.
  const strapline = readText(header.straplineTextOne).trim();
  return strapline ? [strapline] : [];
}

/** Header title (album/playlist/artist name) for metadata backfill. */
export function browseHeaderTitle(root: any): string {
  const header = findBrowseHeader(root);
  return header ? readText(header.title).trim() : "";
}

const GENRE_SEGMENTS = new Set([
  "pop", "rock", "hip-hop", "hip hop", "rap", "r&b", "jazz", "classical",
  "electronic", "dance", "country", "metal", "punk", "blues", "reggae",
  "soul", "funk", "disco", "folk", "indie", "latin", "k-pop", "devotional",
  "ghazal", "sufi", "bhangra", "phonk", "drill", "trap", "lo-fi", "lofi",
  "house", "techno", "trance", "dubstep", "gospel", "ambient"
]);

const BYLINE_TYPE_LABELS = new Set([
  "song", "video", "album", "single", "ep", "playlist", "music video",
  "episode", "episodes", "podcast", "podcasts", "official audio",
  "official video", "artist", "profile"
]);

function isBylineMetaSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  return BYLINE_TYPE_LABELS.has(lower) ||
    /^\d+:\d{2}(:\d{2})?$/.test(segment) ||
    /^\d{4}$/.test(segment) ||
    /\bviews?\b/i.test(segment) ||
    /\bago\b/i.test(segment) ||
    /^\d[\d,.]*\s*[kmb]?\s*(subscribers?|followers?|monthly listeners?|songs?|tracks?)$/i.test(segment) ||
    /^\d+\s*(songs?|tracks?)$/i.test(segment);
}

export type TrackByline = { artist: string; album: string; genre: string };

/**
 * Parse a track byline ("Song • Artist • Album • 3:13") into artist,
 * album and (only when a segment is unambiguously a genre) genre.
 * Album/genre used to be dropped on the floor, so stats/Re'cap album
 * and genre shelves were permanently empty. Linked artist runs are
 * authoritative for the artist (a linked "Simon & Garfunkel" run is
 * one artist); the text segments then only supply album/genre.
 */
export function parseTrackByline(byline: any, linkedArtists: readonly string[] = []): TrackByline {
  const segments = readText(byline).split("\u2022").map((part) => part.trim()).filter(Boolean);
  const candidates = segments.filter((segment) => !isBylineMetaSegment(segment));
  let artist = linkedArtists.filter(Boolean).join(", ");
  let rest = candidates;
  if (!artist) {
    artist = candidates[0] ?? "";
    rest = candidates.slice(1);
  } else {
    // Drop the segment(s) that merely repeat the linked credit.
    const linked = new Set(linkedArtists.map((name) => name.toLowerCase()));
    rest = candidates.filter((segment) =>
      !linked.has(segment.toLowerCase()) &&
      segment.toLowerCase() !== artist.toLowerCase());
  }
  let album = "";
  let genre = "";
  for (const segment of rest) {
    if (!genre && GENRE_SEGMENTS.has(segment.toLowerCase())) { genre = segment; continue; }
    if (!album) album = segment;
  }
  // A lone genre-word segment is more likely an album titled "Pop"
  // than genre metadata with no album; keep it as the album.
  if (!album && genre && rest.length === 1) { album = genre; genre = ""; }
  return { artist, album, genre };
}

/** Genre from a browse header subtitle, when a segment names one. */
export function browseHeaderGenre(root: any): string {
  const header = findBrowseHeader(root);
  if (!header) return "";
  for (const field of ["secondSubtitle", "subtitle", "straplineTextTwo"]) {
    const segments = readText(header[field]).split("\u2022").map((part) => part.trim()).filter(Boolean);
    const genre = segments.find((segment) => GENRE_SEGMENTS.has(segment.toLowerCase()));
    if (genre) return genre;
  }
  return "";
}

/**
 * Union of a track's own credit with the album credit, so every artist
 * shows on every song: blank/unknown track bylines inherit the full album
 * list, and a track crediting only one collaborator gains the rest.
 * Order: album artists first (stable across the tracklist), then any
 * track-only names (features). Splitting goes through
 * splitArtistCredits so protected band names ("Simon & Garfunkel")
 * survive as one artist instead of being torn into two people.
 */
export function mergeArtistCredits(trackArtist: unknown, albumArtists: readonly string[]): string {
  const names: string[] = [];
  const push = (name: string) => {
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean || isPlaceholderArtistPart(clean)) return;
    if (!names.some((existing) => existing.toLowerCase() === clean.toLowerCase())) names.push(clean);
  };
  for (const credit of albumArtists) for (const name of splitArtistCredits(credit)) push(name);
  for (const name of splitArtistCredits(trackArtist)) push(name);
  return names.join(", ");
}

/** Byline type labels that are not songs (podcast episodes etc.). */
const NON_SONG_BYLINE_TYPES = new Set([
  "episode", "episodes", "podcast", "podcasts", "show", "shows"
]);

/**
 * True when a search/list row is a podcast episode or similar non-song.
 * Episode rows carry a byline like "Episode • <show> • <date>" and used
 * to be mapped as tracks, showing up in song lists (and playing as
 * "Unknown Artist" songs). Checked from byline segments and badges.
 */
export function isNonSongRow(item: Obj): boolean {
  if (!item || typeof item !== "object") return false;
  const bylines = [
    item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text,
    item.shortBylineText, item.longBylineText, item.subtitle, item.subtitleText
  ];
  for (const byline of bylines) {
    const segments = readText(byline).split("•").map((part) => part.trim().toLowerCase()).filter(Boolean);
    if (segments.length > 0 && NON_SONG_BYLINE_TYPES.has(segments[0])) return true;
  }
  const badges = Array.isArray(item.badges) ? item.badges : [];
  for (const badge of badges) {
    const label = readText(
      badge?.musicInlineBadgeRenderer?.accessibilityData?.accessibilityData?.label ??
      badge?.musicInlineBadgeRenderer?.icon?.iconType
    ).trim().toLowerCase();
    if (NON_SONG_BYLINE_TYPES.has(label)) return true;
  }
  // Podcast browse endpoints (MPSP… show / episode pages) are not songs.
  const browseId = item.navigationEndpoint?.browseEndpoint?.browseId;
  if (typeof browseId === "string" && /^MPSP/.test(browseId)) return true;
  return false;
}

/** Normalised song title for duplicate detection: feat./version noise removed. */
export function normalizeSongTitle(title: unknown): string {
  if (typeof title !== "string") return "";
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200c\u200d]/g, "")
    .replace(/\((?:feat\.?|ft\.?|featuring)[^)]*\)/g, " ")
    .replace(/\[(?:feat\.?|ft\.?|featuring)[^\]]*\]/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/g, " ")
    .replace(/\((?:official\s+)?(?:audio|video|music video|lyric video|visualizer|remaster(?:ed)?(?:\s+\d{4})?)\)/g, " ")
    // Unicode letters/marks, not [a-z0-9]: non-Latin titles used to
    // normalise to "" and dedupe silently never applied to them.
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeArtistName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200c\u200d]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function artistNameSet(artist: unknown): Set<string> {
  const names = new Set<string>();
  for (const part of splitArtistCredits(artist)) {
    if (isPlaceholderArtistPart(part)) continue;
    const clean = normalizeArtistName(part);
    if (clean) names.add(clean);
  }
  return names;
}

type DedupeTrackLike = {
  title: string;
  artist: string;
  artistId?: string;
  artwork?: string;
  durationMs?: number;
  album?: string;
  genre?: string;
};

/**
 * Collapse duplicate rows of the same song in search/artist lists.
 * YouTube Music returns the song, its music video and sometimes a
 * byline-less copy as separate rows (different videoIds, so id dedupe
 * missed them): "G-Star" twice, "Luxury" + "Luxury / Unknown Artist".
 * Rows merge only when titles match after normalisation AND artists
 * overlap (or one side is unknown and the title has exactly one
 * credited artist in the list). Duration agreement must NEVER override
 * an artist conflict: same-title songs by different artists routinely
 * land within 3s of each other and used to merge into one row.
 * A large duration gap (>30s) keeps versions (radio edit vs extended)
 * separate even for the same artist. The kept row inherits the richest
 * metadata. Playlists/albums must NOT use this: repeats stay.
 */
export function dedupeSameSongs<T extends DedupeTrackLike>(tracks: readonly T[]): T[] {
  // Distinct credited artists per title, so an unknown-artist copy is
  // only absorbed when there is exactly one artist it could belong to.
  const creditedByTitle = new Map<string, Set<string>[]>();
  for (const track of tracks) {
    const titleKey = normalizeSongTitle(track.title);
    if (!titleKey) continue;
    const artists = artistNameSet(track.artist);
    if (artists.size === 0) continue;
    const sets = creditedByTitle.get(titleKey) ?? [];
    sets.push(artists);
    creditedByTitle.set(titleKey, sets);
  }
  // Ambiguous when two credited copies share no artist at all (two
  // different songs with one title); overlapping credits ("Cheema Y"
  // vs "Cheema Y, Gur Sidhu") are the same song family.
  const ambiguousTitle = (titleKey: string): boolean => {
    const sets = creditedByTitle.get(titleKey) ?? [];
    return sets.some((a, i) => sets.some((b, j) =>
      j > i && ![...a].some((name) => b.has(name))));
  };
  const kept: T[] = [];
  for (const track of tracks) {
    const titleKey = normalizeSongTitle(track.title);
    if (!titleKey) { kept.push(track); continue; }
    const artists = artistNameSet(track.artist);
    const existingIndex = kept.findIndex((candidate) => {
      if (normalizeSongTitle(candidate.title) !== titleKey) return false;
      const a = candidate.durationMs ?? 0;
      const b = track.durationMs ?? 0;
      if (a > 0 && b > 0 && Math.abs(a - b) > 30_000) return false;
      const candidateArtists = artistNameSet(candidate.artist);
      if (artists.size > 0 && candidateArtists.size > 0) {
        for (const name of artists) if (candidateArtists.has(name)) return true;
        return false; // artist conflict: duration cannot override it
      }
      // One side unknown: absorb only when unambiguous for this title.
      return !ambiguousTitle(titleKey);
    });
    if (existingIndex === -1) { kept.push(track); continue; }
    const existing = kept[existingIndex];
    // mergeArtistCredits puts its second argument first: existing credit
    // first, then any names only the duplicate row carried.
    const mergedArtist = mergeArtistCredits(track.artist, splitArtistCredits(existing.artist));
    kept[existingIndex] = {
      ...existing,
      artist: mergedArtist || existing.artist,
      artistId: existing.artistId ?? track.artistId,
      artwork: existing.artwork || track.artwork,
      album: existing.album || track.album,
      genre: existing.genre || track.genre,
      durationMs: (existing.durationMs ?? 0) > 0 ? existing.durationMs : track.durationMs
    };
  }
  return kept;
}
