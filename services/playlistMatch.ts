import type { ImportedPlaylistEntry } from "./playlistImport";
import type { MusicTrack } from "../types/music";

/**
 * Catalogue matching for imported entries. Scoring uses title, artist and
 * (when the source reported it) duration. A duration that disagrees by a
 * lot lowers the score instead of being ignored, so a same-title live /
 * sped-up / extended version does not silently win over the studio cut.
 */

export function normalizeMatchText(value: string): string {
  return value
    .normalize("NFKD")
    .toLocaleLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200c\u200d]/g, "")
    // Keep combining marks: stripping them mangled non-Latin titles
    // (Gurmukhi/Devanagari vowel signs) and broke matching for them.
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const VERSION_MARKERS = [
  "live", "remix", "sped up", "slowed", "karaoke", "cover",
  "instrumental", "acoustic", "demo", "radio edit", "extended",
  "reprise", "8d audio", "bass boosted", "nightcore", "mashup"
];

/** Version markers present in one title but not the other. */
export function versionMarkerMismatch(entryTitle: string, candidateTitle: string): boolean {
  const entry = ` ${normalizeMatchText(entryTitle)} `;
  const candidate = ` ${normalizeMatchText(candidateTitle)} `;
  return VERSION_MARKERS.some((marker) =>
    entry.includes(` ${marker} `) !== candidate.includes(` ${marker} `));
}

/**
 * Hard duration gate: when both durations are known and disagree by
 * more than 30s (and 10%), it is a different version/recording, no
 * matter how well the title matches.
 */
export function durationGateFails(entryMs: number | undefined, trackMs: number | undefined): boolean {
  if (!entryMs || !trackMs || !Number.isFinite(entryMs) || !Number.isFinite(trackMs)) return false;
  const diff = Math.abs(entryMs - trackMs);
  return diff > 30_000 && diff > entryMs * 0.1;
}

export function textSimilarity(left: string, right: string): number {
  const a = normalizeMatchText(left);
  const b = normalizeMatchText(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aWords = new Set(a.split(/\s+/));
  const bWords = new Set(b.split(/\s+/));
  let overlap = 0;
  aWords.forEach((word) => { if (bWords.has(word)) overlap += 1; });
  return overlap / Math.max(aWords.size, bWords.size);
}

/** 1 when durations agree within 2s, decaying to 0 at 30s+ apart. */
export function durationSimilarity(entryMs: number | undefined, trackMs: number | undefined): number | null {
  if (!entryMs || !trackMs || !Number.isFinite(entryMs) || !Number.isFinite(trackMs)) return null;
  const diffSeconds = Math.abs(entryMs - trackMs) / 1000;
  if (diffSeconds <= 2) return 1;
  if (diffSeconds >= 30) return 0;
  return 1 - (diffSeconds - 2) / 28;
}

export type ScoredCandidate = { track: MusicTrack; score: number; titleScore: number; artistScore: number };

export function scoreCandidate(entry: ImportedPlaylistEntry, track: MusicTrack): ScoredCandidate {
  const titleScore = textSimilarity(entry.title, track.title);
  const artistScore = entry.artist ? textSimilarity(entry.artist, track.artist) : 0.5;
  const durationScore = durationSimilarity(entry.durationMs, track.durationMs);
  let score = durationScore === null
    ? titleScore * 0.82 + artistScore * 0.18
    : titleScore * 0.72 + artistScore * 0.16 + durationScore * 0.12;
  // A live/remix/sped-up version must not outrank the studio cut just
  // because the catalogue returned it first.
  if (versionMarkerMismatch(entry.title, track.title)) score -= 0.35;
  if (durationGateFails(entry.durationMs, track.durationMs)) score -= 0.35;
  return { track, score, titleScore, artistScore };
}

export function rankCandidates(entry: ImportedPlaylistEntry, candidates: MusicTrack[]): ScoredCandidate[] {
  return candidates.map((track) => scoreCandidate(entry, track)).sort((a, b) => b.score - a.score);
}

export function isConfidentMatch(entry: ImportedPlaylistEntry, best: ScoredCandidate | undefined): best is ScoredCandidate {
  if (!best) return false;
  // Duration/version gates are hard: a confident-looking title match
  // that is the live cut, a remix, or minutes longer is not the song
  // the source playlist listed.
  if (durationGateFails(entry.durationMs, best.track.durationMs)) return false;
  if (versionMarkerMismatch(entry.title, best.track.title)) return false;
  const hasArtist = Boolean(entry.artist.trim());
  return best.score >= 0.76 && best.titleScore >= 0.72 && (!hasArtist || best.artistScore >= 0.5);
}

/** Search query for an entry; ISRC first on retry when the source gave one. */
export function matchQuery(entry: ImportedPlaylistEntry, preferIsrc = false): string {
  if (preferIsrc && entry.isrc) return entry.isrc;
  return [entry.title, entry.artist].filter(Boolean).join(" ");
}
