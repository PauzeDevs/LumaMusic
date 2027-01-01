import type { MusicTrack } from "../types/music";
import { dedupeSameSongs } from "./youtubeMusicParsing";

/**
 * Unicode-aware normalization for matching. Latin diacritics are folded
 * (é -> e) but letters and combining marks from other scripts are kept:
 * stripping everything outside [a-z0-9] collapsed every Punjabi/Hindi
 * title to "" and deduped distinct songs away. Combining marks (\p{M})
 * matter in Gurmukhi/Devanagari, where vowel signs distinguish words.
 */
export function normalizeForMatch(value: string): string {
  if (typeof value !== "string") return "";
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200c\u200d]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const NOISE_WORDS = ["official video", "music video", "lyric video", "lyrics", "remix", "live", "sped up", "slowed", "karaoke", "cover", "instrumental", "8d audio", "bass boosted"];

/** Whole-word/phrase containment on normalized text ("live" must not match "Alive"). */
function containsPhrase(normalized: string, phrase: string): boolean {
  return ` ${normalized} `.includes(` ${phrase} `);
}

/** Rank catalogue results the way a listener expects: the song they typed first. */
export function rankTracksForQuery(tracks: MusicTrack[], query: string): MusicTrack[] {
  const q = normalizeForMatch(query);
  if (!q) return tracks;
  const queryWords = q.split(" ").filter(Boolean);
  const scored = tracks.map((track, index) => {
    const title = normalizeForMatch(track.title);
    const artist = normalizeForMatch(track.artist);
    let score = -index * 0.01;
    if (title === q) score += 100;
    else if (title.startsWith(q)) score += 60;
    else if (title.includes(q)) score += 40;
    if (artist === q) score += 50;
    else if (artist.includes(q)) score += 25;
    const titleWords = new Set(title.split(" ").filter(Boolean));
    const artistWords = new Set(artist.split(" ").filter(Boolean));
    for (const word of queryWords) {
      if (titleWords.has(word)) score += 6;
      if (artistWords.has(word)) score += 4;
    }
    for (const noise of NOISE_WORDS) {
      if (containsPhrase(title, noise) && !containsPhrase(q, noise)) score -= 18;
    }
    if (track.durationMs > 0 && track.durationMs < 45_000) score -= 10;
    return { track, score };
  });
  scored.sort((a, b) => b.score - a.score);
  // Same dedupe rules as the catalogue lists (artist overlap required,
  // duration never overrides an artist conflict, unknown copies absorb
  // only when unambiguous). The old title|artist|duration-bucket key
  // kept unknown+credited copies of one song and split true duplicates
  // that straddled a 15s bucket boundary.
  return dedupeSameSongs(scored.map(({ track }) => track));
}
