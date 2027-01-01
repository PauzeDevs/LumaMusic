import { isCreditableArtistName } from "./artistCredits";

/**
 * Backfill real artists onto stored tracks that were saved with a
 * placeholder credit ("Unknown Artist" — e.g. Luxury played from a
 * byline-less search row, then crowned by the Home hero as
 * "Because you listen to Unknown Artist — Luxury").
 *
 * Sources are the user's own stored tracks/stats only: a placeholder row
 * is healed from a credited copy of the same song (same id/video id, or
 * same normalised title corroborated by artwork/duration). Rows with no
 * credited copy stay placeholder and are excluded from hero/Essentials
 * surfaces instead of being dressed up as an artist.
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
};

/** "Louie V (feat. Gurlez Akhtar) [Official Video]" -> "louie v" */
export function normalizeTrackTitle(title: unknown): string {
  if (typeof title !== "string") return "";
  return title
    .toLocaleLowerCase()
    .replace(/\((?:feat\.?|ft\.?|featuring)[^)]*\)/g, " ")
    .replace(/\[(?:official[^\]]*|lyrics?|audio|video|visualizer|hd|4k)[^\]]*\]/g, " ")
    .replace(/\((?:official[^)]*|lyrics?|audio|video|visualizer|hd|4k)[^)]*\)/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/, " ")
    .replace(/[^a-z0-9\u0900-\u097F\u0A00-\u0A7F]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export type ArtistIndex = {
  byId: Map<string, ArtistBearingTrack>;
  byTitle: Map<string, ArtistBearingTrack[]>;
};

export function buildArtistIndex(known: readonly ArtistBearingTrack[]): ArtistIndex {
  const byId = new Map<string, ArtistBearingTrack>();
  const byTitle = new Map<string, ArtistBearingTrack[]>();
  for (const track of known) {
    if (!track || !isCreditableArtistName(track.artist)) continue;
    for (const key of [track.id, track.youtubeVideoId, track.sourceTrackId]) {
      if (key && !byId.has(key)) byId.set(key, track);
    }
    const title = normalizeTrackTitle(track.title);
    if (!title) continue;
    const list = byTitle.get(title) ?? [];
    list.push(track);
    byTitle.set(title, list);
  }
  return { byId, byTitle };
}

function corroborates(unknown: ArtistBearingTrack, candidate: ArtistBearingTrack): boolean {
  if (unknown.artwork && candidate.artwork && unknown.artwork === candidate.artwork) return true;
  const a = unknown.durationMs ?? 0;
  const b = candidate.durationMs ?? 0;
  if (a > 0 && b > 0) return Math.abs(a - b) <= 3000;
  // No artwork/duration evidence either way (e.g. a stats row): an
  // unambiguous title match in the user's own library is enough.
  return !unknown.artwork && a <= 0;
}

/** The credited copy of this song, when one is known unambiguously. */
export function resolveCreditedCopy(
  track: ArtistBearingTrack,
  index: ArtistIndex
): ArtistBearingTrack | null {
  for (const key of [track.id, track.youtubeVideoId, track.sourceTrackId]) {
    const hit = key ? index.byId.get(key) : undefined;
    if (hit) return hit;
  }
  const candidates = index.byTitle.get(normalizeTrackTitle(track.title)) ?? [];
  const corroborated = candidates.filter((candidate) => corroborates(track, candidate));
  const artists = new Set(corroborated.map((c) => c.artist.trim().toLocaleLowerCase()));
  // Same title, different artists (two different "Luxury"s): never guess.
  return artists.size === 1 ? corroborated[0] : null;
}

/** Fill a placeholder credit from a credited copy; real credits untouched. */
export function backfillTrackArtist<T extends ArtistBearingTrack>(track: T, index: ArtistIndex): T {
  if (isCreditableArtistName(track.artist)) return track;
  const copy = resolveCreditedCopy(track, index);
  if (!copy) return track;
  return {
    ...track,
    artist: copy.artist,
    artistId: track.artistId || copy.artistId,
    artistArtwork: track.artistArtwork || copy.artistArtwork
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
