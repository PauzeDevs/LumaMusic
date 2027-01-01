/**
 * Artist-photo resolution for the Re'cap top-artist card.
 *
 * Listening stats only ever recorded the *track's* artwork, so the
 * top-artist card showed a song cover. This module picks a real artist
 * photo (channel avatar from artist search, then the artist-page hero)
 * and only falls back to song artwork when no artist image exists.
 * Pure and dependency-injected so the selection/cache rules are testable;
 * app/stats.tsx wires in the YouTube Music services.
 */

export type ArtistImageCandidate = {
  name: string;
  artwork?: string;
  /** UC… channel/browse id when the source provides one. */
  sourceArtistId?: string;
};

const httpsArtwork = (value: unknown): string =>
  typeof value === "string" && /^https:\/\//i.test(value.trim()) ? value.trim() : "";

/**
 * Normalizes an artist name for matching: case/punctuation-insensitive and
 * tolerant of the suffixes YouTube channels carry ("- Topic", "VEVO",
 * "Official") that track bylines usually omit.
 */
export function normalizeArtistName(name: string): string {
  return (typeof name === "string" ? name : "")
    .toLowerCase()
    .replace(/\s*-\s*topic\s*$/i, "")
    .replace(/vevo\s*$/i, " ")
    .replace(/\bvevo\b/gi, " ")
    .replace(/\bofficial\b/gi, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Picks the artist photo from search candidates. An exact channel-id match
 * wins, then an exact normalized-name match. A merely similar name is not
 * trusted — showing the wrong artist's face is worse than the song cover.
 */
export function pickArtistImage(
  candidates: ArtistImageCandidate[],
  artistName: string,
  artistId?: string
): string | undefined {
  const usable = (Array.isArray(candidates) ? candidates : [])
    .map((candidate) => ({ candidate, artwork: httpsArtwork(candidate?.artwork) }))
    .filter((entry) => entry.artwork);
  if (artistId) {
    const byId = usable.find((entry) => entry.candidate.sourceArtistId === artistId);
    if (byId) return byId.artwork;
  }
  const wanted = normalizeArtistName(artistName);
  if (!wanted) return undefined;
  const byName = usable.find((entry) => normalizeArtistName(entry.candidate.name) === wanted);
  return byName?.artwork;
}

/**
 * The Re'cap artwork fallback chain, in order: resolved artist photo,
 * artist photo captured when the stats were recorded, artist-page hero
 * image, and only then the top song's artwork.
 */
export function chooseRecapArtistArtwork(sources: {
  resolvedArtistImage?: string;
  storedArtistImage?: string;
  heroImage?: string;
  fallbackTrackArtwork?: string;
}): string | undefined {
  for (const value of [
    sources.resolvedArtistImage,
    sources.storedArtistImage,
    sources.heroImage,
    sources.fallbackTrackArtwork
  ]) {
    const artwork = httpsArtwork(value);
    if (artwork) return artwork;
  }
  return undefined;
}

export type ArtistImageFetchers = {
  /** Artist search by name (channel avatar candidates). */
  searchArtists: (name: string) => Promise<ArtistImageCandidate[]>;
  /** Artist-page hero image by UC… channel id, when known. */
  fetchHeroImage?: (artistId: string) => Promise<string | undefined>;
};

export type ArtistImageResolver = {
  resolve: (artistName: string, artistId?: string) => Promise<string | undefined>;
  /** Test/inspection hook: number of cached entries. */
  cacheSize: () => number;
  /** Drop cached artist photos (clear-local-data). */
  clear: () => void;
};

// Every live resolver registers here so clear-local-data can empty the
// Re'cap artist-photo cache without importing the stats screen that
// owns the singleton instance.
const liveResolvers = new Set<ArtistImageResolver>();

/** Clear every registered artist-image resolver (clear-local-data). */
export function clearArtistImageResolvers(): void {
  liveResolvers.forEach((resolver) => resolver.clear());
}

const SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50;

/**
 * Cached, de-duplicated artist-image resolver. Re'cap re-renders (period
 * switches, story navigation) must not refetch: successes are cached for a
 * day, misses briefly, and concurrent resolves for the same artist share
 * one in-flight request. Keyed by channel id when known, else by
 * normalized name — so stats recorded before artist ids existed still
 * resolve by name.
 */
export function createArtistImageResolver(
  fetchers: ArtistImageFetchers,
  now: () => number = Date.now
): ArtistImageResolver {
  const cache = new Map<string, { artwork?: string; expiresAt: number }>();
  const inFlight = new Map<string, Promise<string | undefined>>();
  // Bumped by clear(): a resolve that started before the clear must not
  // repopulate the cache when it lands afterwards.
  let generation = 0;

  const resolve = (artistName: string, artistId?: string): Promise<string | undefined> => {
    const name = typeof artistName === "string" ? artistName.trim() : "";
    const id = typeof artistId === "string" && /^UC[A-Za-z0-9_-]{10,}$/.test(artistId) ? artistId : undefined;
    if (!name && !id) return Promise.resolve(undefined);
    const key = id ? `id:${id}` : `name:${normalizeArtistName(name)}`;

    const cached = cache.get(key);
    if (cached && cached.expiresAt > now()) return Promise.resolve(cached.artwork);
    const pending = inFlight.get(key);
    if (pending) return pending;

    const requestGeneration = generation;
    const request = (async (): Promise<string | undefined> => {
      let artwork: string | undefined;
      if (name) {
        try {
          artwork = pickArtistImage(await fetchers.searchArtists(name), name, id);
        } catch {
          artwork = undefined;
        }
      }
      if (!artwork && id && fetchers.fetchHeroImage) {
        try {
          artwork = httpsArtwork(await fetchers.fetchHeroImage(id)) || undefined;
        } catch {
          artwork = undefined;
        }
      }
      if (requestGeneration !== generation) return artwork;
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, { artwork, expiresAt: now() + (artwork ? SUCCESS_TTL_MS : MISS_TTL_MS) });
      return artwork;
    })();
    inFlight.set(key, request);
    void request.finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key);
    });
    return request;
  };

  const resolver: ArtistImageResolver = {
    resolve,
    cacheSize: () => cache.size,
    clear: () => {
      generation += 1;
      cache.clear();
      inFlight.clear();
    }
  };
  liveResolvers.add(resolver);
  return resolver;
}
