import type { MusicTrack } from "../types/music";

function normalizeForMatch(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
}

const NOISE_WORDS = ["official video", "music video", "lyric video", "lyrics", "remix", "live", "sped up", "slowed", "karaoke", "cover", "instrumental", "8d audio", "bass boosted"];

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
    for (const word of queryWords) {
      if (title.split(" ").includes(word)) score += 6;
      if (artist.split(" ").includes(word)) score += 4;
    }
    for (const noise of NOISE_WORDS) {
      if (title.includes(noise) && !q.includes(noise)) score -= 18;
    }
    if (track.durationMs > 0 && track.durationMs < 45_000) score -= 10;
    return { track, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  return scored.map(({ track }) => track).filter((track) => {
    const key = normalizeForMatch(track.title) + "|" + normalizeForMatch(track.artist);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

