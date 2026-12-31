/**
 * Picks the artist for Home's "Because you listen to X" hero.
 *
 * Listening stats are the source of truth (most seconds listened, plays as
 * the tie-break). Recent tracks only fill in for listeners who have recents
 * but no recorded stats yet, so the hero never invents a favourite.
 */
export type HomeHeroArtist = {
  artist: string;
  /** Artwork of that artist's most-listened track, when one is known. */
  artwork?: string;
  /** That artist's most-listened track title, for the hero headline. */
  topTrackTitle?: string;
};

type StatTrack = {
  artist: string;
  title: string;
  artwork: string;
  seconds: number;
  plays: number;
};
type StatDay = { tracks: Record<string, StatTrack> };
type RecentTrack = { artist: string; title: string; artwork?: string };

export function pickBecauseYouListenArtist(
  days: Record<string, StatDay>,
  recentTracks: readonly RecentTrack[] = []
): HomeHeroArtist | null {
  const byArtist = new Map<string, { seconds: number; plays: number; top?: StatTrack }>();
  for (const day of Object.values(days ?? {})) {
    for (const track of Object.values(day?.tracks ?? {})) {
      const artist = track.artist?.trim();
      if (!artist || !(track.seconds > 0)) continue;
      const entry = byArtist.get(artist) ?? { seconds: 0, plays: 0 };
      entry.seconds += track.seconds;
      entry.plays += track.plays || 0;
      if (!entry.top || track.seconds > entry.top.seconds) entry.top = track;
      byArtist.set(artist, entry);
    }
  }
  const ranked = [...byArtist.entries()].sort(
    (a, b) => b[1].seconds - a[1].seconds || b[1].plays - a[1].plays || a[0].localeCompare(b[0])
  );
  if (ranked.length) {
    const [artist, entry] = ranked[0];
    return {
      artist,
      artwork: entry.top?.artwork || undefined,
      topTrackTitle: entry.top?.title || undefined
    };
  }

  const counts = new Map<string, { count: number; first: RecentTrack }>();
  for (const track of recentTracks) {
    const artist = track.artist?.trim();
    if (!artist) continue;
    const entry = counts.get(artist) ?? { count: 0, first: track };
    entry.count += 1;
    counts.set(artist, entry);
  }
  const recentRanked = [...counts.entries()].sort((a, b) => b[1].count - a[1].count);
  if (!recentRanked.length) return null;
  const [artist, entry] = recentRanked[0];
  return { artist, artwork: entry.first.artwork || undefined, topTrackTitle: entry.first.title || undefined };
}
