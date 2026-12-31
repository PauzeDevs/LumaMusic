import type { MusicTrack } from "../types/music";
import { isValidVideoId } from "./youtubeMusicParsing";
import { normalizeTrackWords } from "./youtubeMusicVideoMatch";

/**
 * Pure stream-recovery decisions, extracted from youtubePlayback so they can
 * be unit tested without React Native: which videoIds are known-bad sources,
 * and whether an alternate upload verifiably is the same song.
 */

/**
 * VideoIds that recently failed as a source (age-restricted, unavailable,
 * bot-blocked, or a native source error). Recovery and replays go straight
 * to a verified alternate upload instead of re-extracting the same blocked
 * source. Session-scoped with a TTL so a transient block can heal.
 */
const FAILED_SOURCE_TTL_MS = 30 * 60 * 1000;
const failedSourceIds = new Map<string, number>();

export function markStreamSourceFailed(videoId: string): void {
  if (!isValidVideoId(videoId)) return;
  failedSourceIds.set(videoId, Date.now() + FAILED_SOURCE_TTL_MS);
  while (failedSourceIds.size > 64) {
    const oldest = failedSourceIds.keys().next().value;
    if (!oldest) break;
    failedSourceIds.delete(oldest);
  }
}

export function isStreamSourceFailed(videoId: string): boolean {
  const expiresAt = failedSourceIds.get(videoId);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    failedSourceIds.delete(videoId);
    return false;
  }
  return true;
}

/** Test hook. */
export function clearFailedStreamSources(): void {
  failedSourceIds.clear();
}

const ALTERNATE_REJECT_MARKERS =
  /\b(live|cover|karaoke|sped up|slowed|nightcore|8d|bass boosted|instrumental|remix|mashup|reaction|tutorial)\b/i;
const ALTERNATE_TITLE_FILLER = new Set([
  "official", "audio", "video", "music", "lyrics", "lyric", "visualizer",
  "remaster", "remastered", "hd", "4k", "full", "song"
]);

/**
 * An alternate upload must verifiably be the same song: exact title (modulo
 * official/audio filler), primary artist present, close duration, and no
 * live/cover/remix markers the original title doesn't have. The old
 * fallback took the first two search hits by duration alone, so a blocked
 * track could silently play a live or cover version — or fail again.
 */
export function isVerifiedAlternateCandidate(
  track: MusicTrack,
  candidate: Pick<MusicTrack, "title" | "artist" | "durationMs">
): boolean {
  if (!candidate?.title || !candidate?.artist) return false;
  if (
    ALTERNATE_REJECT_MARKERS.test(candidate.title) &&
    !ALTERNATE_REJECT_MARKERS.test(track.title)
  ) {
    return false;
  }
  const titleWords = normalizeTrackWords(track.title);
  const candidateWords = normalizeTrackWords(candidate.title).filter(
    (word) => !ALTERNATE_TITLE_FILLER.has(word) || titleWords.includes(word)
  );
  if (titleWords.length === 0 || candidateWords.length !== titleWords.length) return false;
  if (!titleWords.every((word, index) => candidateWords[index] === word)) return false;

  const primaryArtist = track.artist.split(/\s*(?:,|&|\bx\b|\bfeat\.?\b|\bfeaturing\b|\bft\.?\b)\s*/i)[0] ?? track.artist;
  const primaryWords = normalizeTrackWords(primaryArtist);
  const candidateArtistWords = new Set([
    ...normalizeTrackWords(candidate.artist),
    ...normalizeTrackWords(candidate.title)
  ]);
  if (primaryWords.length > 0 && !primaryWords.every((word) => candidateArtistWords.has(word))) {
    return false;
  }

  const trackSeconds = (track.durationMs || 0) / 1000;
  const candidateSeconds = (candidate.durationMs || 0) / 1000;
  if (trackSeconds > 0 && candidateSeconds > 0 && Math.abs(candidateSeconds - trackSeconds) > 20) {
    return false;
  }
  return true;
}

