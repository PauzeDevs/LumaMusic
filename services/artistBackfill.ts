import { cleanArtistCredit, isCreditableArtistName } from "./artistCredits";

/**
 * Backfill real artists onto stored tracks that were saved with a
 * placeholder credit ("Unknown Artist" — e.g. Luxury played from a
 * byline-less search row, then crowned by the Home hero as
 * "Because you listen to Unknown Artist — Luxury").
 *
 * Sources are the user's own stored tracks/stats only. A placeholder row
 * is healed from a credited copy of the same song, and only on evidence
 * that cannot plausibly name the wrong artist:
 * - identity: an exact namespaced id match (see identityKeys — a local
 *   track id, a source id and a YouTube video id live in different
 *   namespaces and must never collide), or
 * - title: same normalised title plus at least TWO independent
 *   corroborators (artwork, duration, album, artist channel id).
 *   Title alone, or title + duration alone, healed same-title songs
 *   onto whichever credited copy happened to be in the library.
 * Rows with no unambiguous credited copy stay placeholder and are
 * excluded from hero/Essentials surfaces instead of being dressed up
 * as an artist. Combined credits containing a placeholder part
 * ("Unknown Artist, Cheema Y") are cleaned to their real names first.
 */
export type ArtistBearingTrack = {
  id: string;
  title: string;
  artist: string;
  artwork?: string;
  durationMs?: number;
  youtubeVideoId?: string;
  sourceTrackId?: string;
  artistId?: string;
  artistArtwork?: string;
  source?: string;
  album?: string;
};

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * "Louie V (feat. Gurlez Akhtar) [Official Video]" -> "louie v".
 * Unicode-aware: letters/marks from every script are kept (the old
 * Latin+Devanagari+Gurmukhi allowlist collapsed Tamil/Korean/Arabic
 * titles to ""), Latin diacritics fold, combining marks stay because
 * they distinguish words in Indic scripts.
 */
export function normalizeTrackTitle(title: unknown): string {
  if (typeof title !== "string") return "";
  return title
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200c\u200d]/g, "")
    .replace(/\((?:feat\.?|ft\.?|featuring)[^)]*\)/g, " ")
    .replace(/\[(?:official[^\]]*|lyrics?|audio|video|visualizer|hd|4k)[^\]]*\]/g, " ")
    .replace(/\((?:official[^)]*|lyrics?|audio|video|visualizer|hd|4k)[^)]*\)/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/, " ")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeLoose(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200c\u200d]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Artwork identity ignoring rendition size: the same cover arrives as
 * …=w544-h544-l90-rj in search and …=w1200-h1200 in the player, and a
 * video thumb as maxresdefault/hqdefault. Exact-URL comparison missed
 * those corroborations (and only those — different covers still differ).
 */
export function artworkIdentityKey(artwork: unknown): string {
  if (typeof artwork !== "string" || !artwork.trim()) return "";
  const raw = artwork.trim();
  const ytimg = raw.match(/i\.ytimg\.com\/vi\/([A-Za-z0-9_-]{11})\//);
  if (ytimg) return `ytimg:${ytimg[1]}`;
  try {
    const url = new URL(raw);
    const path = url.pathname
      .replace(/=w\d+-h\d+(?:-[a-z0-9]+)*/gi, "")
      .replace(/=s\d+(?:-[a-z0-9]+)*/gi, "")
      .replace(/-w\d+-h\d+(?:-[a-z0-9]+)*/gi, "");
    return `${url.hostname.toLowerCase()}${path}`;
  } catch {
    return raw.replace(/=w\d+-h\d+(?:-[a-z0-9]+)*/gi, "").replace(/=s\d+(?:-[a-z0-9]+)*/gi, "");
  }
}

/**
 * Namespaced identity keys. The old index keyed id, youtubeVideoId and
 * sourceTrackId in one map, so a local track whose id equalled another
 * song's video id (or a source id from a different source) healed onto
 * that song's artist. YouTube ids unify across their three spellings
 * (id "youtube:XYZ", youtubeVideoId, youtube_music sourceTrackId);
 * everything else stays in its own namespace.
 */
export function identityKeys(track: ArtistBearingTrack): string[] {
  const keys = new Set<string>();
  const id = typeof track.id === "string" ? track.id.trim() : "";
  if (id) keys.add(`id:${id}`);
  if (id.startsWith("youtube:") && VIDEO_ID.test(id.slice("youtube:".length))) {
    keys.add(`yt:${id.slice("youtube:".length)}`);
  }
  const videoId = typeof track.youtubeVideoId === "string" ? track.youtubeVideoId.trim() : "";
  if (VIDEO_ID.test(videoId)) keys.add(`yt:${videoId}`);
  const sourceTrackId = typeof track.sourceTrackId === "string" ? track.sourceTrackId.trim() : "";
  if (sourceTrackId) {
    if (track.source === "youtube_music" && VIDEO_ID.test(sourceTrackId)) {
      keys.add(`yt:${sourceTrackId}`);
    } else if (track.source) {
      keys.add(`src:${track.source}:${sourceTrackId}`);
    }
    // No source: a bare sourceTrackId has no namespace, so it is not
    // identity evidence at all.
  }
  return [...keys];
}

export type ArtistIndex = {
  byId: Map<string, ArtistBearingTrack[]>;
  byTitle: Map<string, ArtistBearingTrack[]>;
};

export function buildArtistIndex(known: readonly ArtistBearingTrack[]): ArtistIndex {
  const byId = new Map<string, ArtistBearingTrack[]>();
  const byTitle = new Map<string, ArtistBearingTrack[]>();
  for (const track of known) {
    if (!track) continue;
    const cleaned = cleanArtistCredit(track.artist);
    if (!cleaned) continue;
    const donor = cleaned === track.artist ? track : { ...track, artist: cleaned };
    for (const key of identityKeys(donor)) {
      const list = byId.get(key) ?? [];
      list.push(donor);
      byId.set(key, list);
    }
    const title = normalizeTrackTitle(donor.title);
    if (!title) continue;
    const list = byTitle.get(title) ?? [];
    list.push(donor);
    byTitle.set(title, list);
  }
  return { byId, byTitle };
}

/** Independent corroborators beyond the shared title. */
function corroboratorCount(unknown: ArtistBearingTrack, candidate: ArtistBearingTrack): number {
  let count = 0;
  const artworkA = artworkIdentityKey(unknown.artwork);
  if (artworkA && artworkA === artworkIdentityKey(candidate.artwork)) count += 1;
  const a = unknown.durationMs ?? 0;
  const b = candidate.durationMs ?? 0;
  if (a > 0 && b > 0 && Math.abs(a - b) <= 3000) count += 1;
  const albumA = normalizeLoose(unknown.album);
  if (albumA && albumA === normalizeLoose(candidate.album)) count += 1;
  if (unknown.artistId && candidate.artistId && unknown.artistId === candidate.artistId) count += 1;
  return count;
}

function singleArtist(candidates: ArtistBearingTrack[]): ArtistBearingTrack | null {
  const artists = new Set(candidates.map((c) => c.artist.trim().toLocaleLowerCase()));
  // Same title/id, different artists: never guess.
  return artists.size === 1 ? candidates[0] : null;
}

/** The credited copy of this song, when one is known unambiguously. */
export function resolveCreditedCopy(
  track: ArtistBearingTrack,
  index: ArtistIndex
): ArtistBearingTrack | null {
  const identityHits: ArtistBearingTrack[] = [];
  for (const key of identityKeys(track)) {
    identityHits.push(...(index.byId.get(key) ?? []));
  }
  if (identityHits.length > 0) return singleArtist(identityHits);
  const candidates = index.byTitle.get(normalizeTrackTitle(track.title)) ?? [];
  const corroborated = candidates.filter((candidate) => corroboratorCount(track, candidate) >= 2);
  return singleArtist(corroborated);
}

/** Fill a placeholder credit from a credited copy; real credits untouched. */
export function backfillTrackArtist<T extends ArtistBearingTrack>(track: T, index: ArtistIndex): T {
  if (isCreditableArtistName(track.artist)) return track;
  const cleaned = cleanArtistCredit(track.artist);
  if (cleaned) {
    // "Unknown Artist, Cheema Y": the real names were there all along.
    return { ...track, artist: cleaned };
  }
  const copy = resolveCreditedCopy(track, index);
  if (!copy) return track;
  return {
    ...track,
    artist: copy.artist,
    artistId: track.artistId || copy.artistId,
    artistArtwork: track.artistArtwork || copy.artistArtwork,
    album: track.album || copy.album
  };
}

export function backfillTrackArtists<T extends ArtistBearingTrack>(
  tracks: readonly T[],
  known: readonly ArtistBearingTrack[] = tracks
): T[] {
  const index = buildArtistIndex(known);
  return tracks.map((track) => backfillTrackArtist(track, index));
}

/** True for placeholder credits ("Unknown Artist", "Various Artists", ...). */
export function isPlaceholderArtistName(name: unknown): boolean {
  return !isCreditableArtistName(name);
}

/**
 * Backfill first, then drop — for transient catalogue surfaces only
 * (search, browse, Up Next). Stored user data (liked, playlists, recents,
 * stats) must NEVER go through this: unhealed placeholder rows are kept
 * in storage, hidden by isSurfaceVisibleTrack, and healed later when a
 * credited copy of the same song appears.
 */
export function dropPlaceholderArtistTracks<T extends ArtistBearingTrack>(
  tracks: readonly T[],
  known: readonly ArtistBearingTrack[] = tracks
): T[] {
  return backfillTrackArtists(tracks, known).filter((track) => isCreditableArtistName(track.artist));
}

/**
 * Display gate for stored tracks: a placeholder-credit catalogue track is
 * quarantined — kept in storage for later backfill, hidden from Home,
 * Library, Liked and playlist surfaces. The user's own local files always
 * show, placeholder tag or not.
 */
export function isSurfaceVisibleTrack(
  track: { artist: string; source?: string }
): boolean {
  return track.source === "local" || isCreditableArtistName(track.artist);
}
