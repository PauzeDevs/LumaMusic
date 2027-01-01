import { keyCompatibility, sanitizeBpm, sanitizeEnergy } from "./automix";
import type { MusicTrack } from "../types/music";

/**
 * Autoplay similarity ranking: when the queue ends (or is about to), the
 * catalogue radio/search candidates are re-ranked against what the person
 * is actually listening to — seed artist/genre/language plus BPM/key/energy
 * when known, and their recent listening history — then deduped against
 * the queue and recent plays. Familiar artists and discovery (new artists)
 * are interleaved so it neither loops one artist nor jumps genre.
 */

export type AutoplaySeed = {
  track: MusicTrack;
  bpm?: number | null;
  musicalKey?: string | null;
  energy?: number | null;
};

const LANGUAGE_HINTS: [RegExp, string][] = [
  [/[\u0A00-\u0A7F]/, "punjabi"], // Gurmukhi
  [/[\u0900-\u097F]/, "hindi"], // Devanagari
  [/[\u0B80-\u0BFF]/, "tamil"],
  [/[\u0C00-\u0C7F]/, "telugu"],
  [/[\u0C80-\u0CFF]/, "kannada"],
  [/[\u0D00-\u0D7F]/, "malayalam"],
  [/[\u0980-\u09FF]/, "bengali"],
  [/[\u0A80-\u0AFF]/, "gujarati"],
  [/[\u0B00-\u0B7F]/, "odia"],
  [/\b(punjabi|bhangra)\b/i, "punjabi"],
  [/\b(hindi|bollywood)\b/i, "hindi"],
  [/\b(tamil|kollywood)\b/i, "tamil"],
  [/\b(telugu|tollywood)\b/i, "telugu"]
];

export function detectLanguageHint(track: Pick<MusicTrack, "title" | "artist" | "genre" | "album">): string | null {
  const text = `${track.title} ${track.artist} ${track.genre ?? ""} ${track.album ?? ""}`;
  for (const [pattern, language] of LANGUAGE_HINTS) {
    if (pattern.test(text)) return language;
  }
  return null;
}

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function primaryArtist(artist: string): string {
  return normalize(artist.split(/,|&|feat\.?|ft\.?|featuring|\bx\b/i)[0] ?? artist);
}

/** 0..1 similarity of a candidate to the seed + listening history. */
export function autoplaySimilarity(args: {
  seed: AutoplaySeed;
  candidate: MusicTrack & { bpm?: number | null; musicalKey?: string | null; energy?: number | null };
  historyArtists?: readonly string[];
  historyGenres?: readonly string[];
}): number {
  const { seed, candidate } = args;
  let score = 0;
  let weight = 0;
  const add = (value: number, w: number) => { score += value * w; weight += w; };

  const seedArtist = primaryArtist(seed.track.artist);
  const candidateArtist = primaryArtist(candidate.artist);
  add(seedArtist && seedArtist === candidateArtist ? 1 : 0, 3);

  const historyArtists = new Set((args.historyArtists ?? []).map(primaryArtist));
  add(candidateArtist && historyArtists.has(candidateArtist) ? 0.8 : 0, 1.5);

  if (seed.track.genre && candidate.genre) {
    add(normalize(seed.track.genre) === normalize(candidate.genre) ? 1 : 0, 2.5);
  }
  const historyGenres = new Set((args.historyGenres ?? []).map(normalize));
  if (candidate.genre && historyGenres.size > 0) {
    add(historyGenres.has(normalize(candidate.genre)) ? 0.8 : 0, 1);
  }

  const seedLanguage = detectLanguageHint(seed.track);
  const candidateLanguage = detectLanguageHint(candidate);
  if (seedLanguage && candidateLanguage) add(seedLanguage === candidateLanguage ? 1 : 0, 2);

  const seedBpm = sanitizeBpm(seed.bpm ?? seed.track.bpm);
  const candidateBpm = sanitizeBpm(candidate.bpm);
  if (seedBpm && candidateBpm) {
    let ratio = seedBpm / candidateBpm;
    while (ratio > 1.5) ratio /= 2;
    while (ratio < 0.75) ratio *= 2;
    add(Math.max(0, 1 - Math.abs(1 - ratio) * 4), 1.5);
  }

  const keyScore = keyCompatibility(seed.musicalKey ?? seed.track.musicalKey, candidate.musicalKey);
  if (keyScore !== null) add(keyScore, 1);

  const seedEnergy = sanitizeEnergy(seed.energy ?? seed.track.energy);
  const candidateEnergy = sanitizeEnergy(candidate.energy);
  if (seedEnergy !== null && candidateEnergy !== null) {
    add(1 - Math.abs(seedEnergy - candidateEnergy), 1);
  }

  return weight > 0 ? score / weight : 0;
}

export function rankAutoplayCandidates(args: {
  seed: AutoplaySeed;
  candidates: readonly MusicTrack[];
  queueIds?: ReadonlySet<string> | readonly string[];
  recentIds?: ReadonlySet<string> | readonly string[];
  historyArtists?: readonly string[];
  historyGenres?: readonly string[];
  limit?: number;
  /** Fraction of slots reserved for new-artist discovery (0..0.8). */
  discoveryRatio?: number;
}): MusicTrack[] {
  const queueIds = new Set(args.queueIds ?? []);
  const recentIds = new Set(args.recentIds ?? []);
  const limit = Math.max(0, Math.min(50, Math.floor(args.limit ?? 20)));
  if (limit === 0) return [];

  const seen = new Set<string>();
  const seenTitles = new Set<string>();
  const scored: { track: MusicTrack; score: number; familiar: boolean }[] = [];
  const familiarArtists = new Set([
    primaryArtist(args.seed.track.artist),
    ...(args.historyArtists ?? []).map(primaryArtist)
  ]);
  for (const candidate of args.candidates) {
    if (!candidate?.id || candidate.id === args.seed.track.id) continue;
    if (queueIds.has(candidate.id) || recentIds.has(candidate.id) || seen.has(candidate.id)) continue;
    // Same song under a different upload id is still a repeat.
    const titleKey = `${normalize(candidate.title)}|${primaryArtist(candidate.artist)}`;
    if (seenTitles.has(titleKey)) continue;
    seen.add(candidate.id);
    seenTitles.add(titleKey);
    scored.push({
      track: candidate,
      score: autoplaySimilarity({ seed: args.seed, candidate, historyArtists: args.historyArtists, historyGenres: args.historyGenres }),
      familiar: familiarArtists.has(primaryArtist(candidate.artist))
    });
  }
  scored.sort((a, b) => b.score - a.score);

  // Interleave familiar + discovery: e.g. ratio 0.4 → roughly 3 familiar,
  // 2 new, repeating — similar vibe without one-artist tunnel vision.
  const discoveryRatio = Math.max(0, Math.min(0.8, args.discoveryRatio ?? 0.4));
  const familiar = scored.filter((item) => item.familiar);
  const discovery = scored.filter((item) => !item.familiar);
  const result: MusicTrack[] = [];
  let familiarIndex = 0;
  let discoveryIndex = 0;
  while (result.length < limit && (familiarIndex < familiar.length || discoveryIndex < discovery.length)) {
    const wantDiscovery = discoveryIndex < discovery.length &&
      (familiarIndex >= familiar.length || (result.length + 1) * discoveryRatio > discoveryIndex + 0.5);
    if (wantDiscovery) result.push(discovery[discoveryIndex++].track);
    else if (familiarIndex < familiar.length) result.push(familiar[familiarIndex++].track);
    else result.push(discovery[discoveryIndex++].track);
  }
  return result;
}

/**
 * Endless refill decision: top up before the queue actually ends so the
 * next track exists early enough for Automix preload/crossfade.
 */
export function shouldRefillAutoplay(args: {
  enabled: boolean;
  intentPlaying: boolean;
  repeatMode: "off" | "all" | "one";
  queueLength: number;
  currentIndex: number;
  fetching: boolean;
  /** Refill when this many tracks remain after the current one. */
  threshold?: number;
}): boolean {
  if (!args.enabled || !args.intentPlaying || args.fetching) return false;
  if (args.repeatMode !== "off") return false;
  if (args.queueLength <= 0 || args.currentIndex < 0) return false;
  const remainingAfterCurrent = args.queueLength - 1 - args.currentIndex;
  return remainingAfterCurrent <= Math.max(0, args.threshold ?? 2);
}
