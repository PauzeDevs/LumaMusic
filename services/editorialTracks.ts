import type { MusicTrack } from "../types/music";

/**
 * Editorial/chart playlists (Top 50 Global, Punjabi Hits, ...) must be a
 * tracklist of individual songs. Catalogue search for chart queries also
 * returns hour-long compilations ("Top 50 Global 2026 | 60 Minutes
 * Non-Stop Mix") — playing the first result played the compilation.
 * Reject anything that looks like a compilation/long mix.
 */
const COMPILATION_TITLE =
  /\b(compilation|non[-\s]?stop|jukebox|mega\s?mix|dj\s?mix|mix\s?tape|mixtape|full\s+album|all\s+songs|top\s*\d+\s*(songs|hits|global|punjabi|chart)|best\s+of\s+\d{4}|\d+\s*(min|minutes|hour|hr)s?\b.*\b(mix|songs|hits|non))/i;

export const MAX_EDITORIAL_TRACK_MS = 10 * 60 * 1000;

export function isIndividualSong(track: Pick<MusicTrack, "title" | "durationMs">): boolean {
  if (!track.title?.trim()) return false;
  // Unknown duration (0) is kept: search results sometimes omit it, and the
  // title check still catches compilations.
  if (track.durationMs > MAX_EDITORIAL_TRACK_MS) return false;
  if (COMPILATION_TITLE.test(track.title)) return false;
  return true;
}

export function editorialTracklist(tracks: readonly MusicTrack[], limit = 50): MusicTrack[] {
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const track of tracks) {
    if (!isIndividualSong(track) || seen.has(track.id)) continue;
    seen.add(track.id);
    out.push(track);
    if (out.length >= limit) break;
  }
  return out;
}

/** Date seed so chart playlists refresh daily, not on every open. */
export function editorialDayKey(now = new Date()): string {
  // Local calendar day, not UTC: a UTC key flipped the daily shuffle at
  // 05:30 IST instead of local midnight.
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export type EditorialPlaylist = { id: string; title: string; cover: string; query: string; palette: [string, string] };

/** Shared editorial catalogue surfaced on Home and Search. */
export const EDITORIAL_PLAYLISTS: EditorialPlaylist[] = [
  { id: "top-50-global", title: "Top 50 Global", cover: "Top 50", query: "global top songs chart", palette: ["#0F766E", "#042F2E"] },
  { id: "top-50-punjabi", title: "Top 50 Punjabi", cover: "Top 50", query: "top Punjabi songs chart", palette: ["#EA580C", "#7C2D12"] },
  { id: "punjabi-essentials", title: "Punjabi Essentials", cover: "Punjabi", query: "Punjabi hits Cheema Y Gur Sidhu", palette: ["#6D28D9", "#4C1D95"] },
  { id: "punjabi-hits", title: "Punjabi Hits", cover: "Hits", query: "latest Punjabi songs", palette: ["#DB2777", "#831843"] },
  { id: "hindi-hits", title: "Hindi Hits", cover: "Hindi", query: "latest Hindi Bollywood hits", palette: ["#B91C1C", "#450A0A"] },
  { id: "hiphop-essentials", title: "Hip-Hop Essentials", cover: "Hip-Hop", query: "hip hop hits", palette: ["#111827", "#374151"] },
  { id: "pop-hits", title: "Pop Hits", cover: "Pop", query: "pop hits 2026", palette: ["#2563EB", "#172554"] },
  { id: "new-releases", title: "New Releases", cover: "New", query: "new song release", palette: ["#7C2D12", "#431407"] }
];

/**
 * Deterministic daily shuffle: same order all day (stable UI/cache),
 * different order tomorrow. Seed is any string (date + playlist id).
 */
export function dailySeededShuffle<T>(items: readonly T[], seed: string): T[] {
  let state = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    state ^= seed.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  const next = () => {
    state = Math.imul(state ^ (state >>> 15), 2246822519);
    state ^= state >>> 13;
    return (state >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
