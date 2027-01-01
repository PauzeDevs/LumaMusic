/**
 * Picks the artist for Home's "Because you listen to X" hero.
 *
 * Listening stats are the source of truth (most seconds listened, plays as
 * the tie-break). Recent tracks only fill in for listeners who have recents
 * but no recorded stats yet, so the hero never invents a favourite.
 */
import { isCreditableArtistName, isUnsafeCoverText } from "./artistCredits";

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
  // Artist identity is case-insensitive ("Cheema Y" vs "cheema y" from
  // different sources split the totals and could crown the wrong artist);
  // the display name comes from the variant with the most seconds. The top
  // track aggregates seconds across days instead of taking the best single
  // day's entry.
  type ArtistEntry = {
    seconds: number;
    plays: number;
    display: string;
    displaySeconds: number;
    tracks: Map<string, { track: StatTrack; seconds: number }>;
  };
  const byArtist = new Map<string, ArtistEntry>();
  for (const day of Object.values(days ?? {})) {
    for (const track of Object.values(day?.tracks ?? {})) {
      const artist = track.artist?.trim();
      // Placeholder credits ("Unknown Artist") never become the hero:
      // their artwork is whatever uncredited track happened to play.
      if (!isCreditableArtistName(artist) || !(track.seconds > 0)) continue;
      const key = artist.toLocaleLowerCase();
      const entry = byArtist.get(key) ??
        { seconds: 0, plays: 0, display: artist, displaySeconds: 0, tracks: new Map() };
      entry.seconds += track.seconds;
      entry.plays += track.plays || 0;
      if (track.seconds > entry.displaySeconds) {
        entry.display = artist;
        entry.displaySeconds = track.seconds;
      }
      const trackKey = (track.title ?? "").trim().toLocaleLowerCase();
      const aggregated = entry.tracks.get(trackKey) ?? { track, seconds: 0 };
      aggregated.seconds += track.seconds;
      if (track.artwork && !aggregated.track.artwork) aggregated.track = track;
      entry.tracks.set(trackKey, aggregated);
      byArtist.set(key, entry);
    }
  }
  const ranked = [...byArtist.values()].sort(
    (a, b) => b.seconds - a.seconds || b.plays - a.plays || a.display.localeCompare(b.display)
  );
  if (ranked.length) {
    const entry = ranked[0];
    // An explicit/sexual track title must not dress the hero: fall to
    // the artist's next track for artwork/headline, or none.
    const top = [...entry.tracks.values()]
      .sort((a, b) => b.seconds - a.seconds)
      .find(({ track }) => !isUnsafeCoverText(track.title))?.track;
    return {
      artist: entry.display,
      artwork: top?.artwork || undefined,
      topTrackTitle: top?.title || undefined
    };
  }

  const counts = new Map<string, { count: number; first: RecentTrack }>();
  for (const track of recentTracks) {
    const artist = track.artist?.trim();
    if (!isCreditableArtistName(artist) || isUnsafeCoverText(track.title)) continue;
    const key = artist.toLocaleLowerCase();
    const entry = counts.get(key) ?? { count: 0, first: track };
    entry.count += 1;
    counts.set(key, entry);
  }
  const recentRanked = [...counts.values()].sort((a, b) => b.count - a.count);
  if (!recentRanked.length) return null;
  const entry = recentRanked[0];
  return {
    artist: entry.first.artist.trim(),
    artwork: entry.first.artwork || undefined,
    topTrackTitle: entry.first.title || undefined
  };
}
