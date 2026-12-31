import type { RecapCardKind } from "./recapTheme";

export type RecapListItem = {
  title: string; subtitle?: string; artwork?: string; valueLabel?: string;
};
export type RecapCard = {
  id: string;
  kind: RecapCardKind;
  eyebrow: string;
  headline: string;
  subline: string;
  artwork?: string;
  /** Shown if `artwork` fails to load (e.g. song cover behind an artist photo). */
  fallbackArtwork?: string;
  /** Artwork-derived blurred wash behind the card, so cards differ without new colours. */
  backgroundArtwork?: string;
  /** Sampled artwork colours, when a caller has them (see recapTheme). */
  artworkColours?: string[];
  /** Numeric headline value for count-up animation (minutes, days, genre %). */
  value?: number;
  /** Unit shown under a numeric headline, e.g. "minutes of music". */
  unit?: string;
  /** Sticker text, e.g. "12 plays" or a peak-day callout. */
  detail?: string;
  /** Ranked rows for top-5 cards; stat rows for the finale card. */
  list?: RecapListItem[];
  /** Artwork collage for the intro card. */
  artworks?: string[];
  /** Share of genre-tagged listening, 0-100, for the genre card. */
  sharePercent?: number;
};
export type RecapSummary = {
  periodLabel: string; seconds: number; plays: number; songs: number; artists: number; albums: number;
  activeDays: number; longestStreak: number;
  peakDay?: { label: string; minutes: number };
  topTrack?: { title: string; artist: string; artwork?: string; seconds: number; plays: number };
  /** `artwork` is the artist's photo; `fallbackArtwork` is a song cover, used only when no artist image exists. */
  topArtist?: { name: string; seconds: number; artwork?: string; fallbackArtwork?: string };
  topAlbum?: { name: string; seconds: number; artwork?: string };
  /** Ranked tracks/artists for the top-5 cards; only present facets render. */
  topTracks?: { title: string; artist: string; artwork?: string; seconds: number }[];
  topArtists?: { name: string; artwork?: string; seconds: number }[];
  /** Genre is only ever recorded metadata; share is of genre-tagged time. */
  topGenre?: string | { name: string; sharePercent?: number };
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function formatListeningTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes} min`;
  return total > 0 ? "Under a minute" : "0 min";
}

const cleanList = <T,>(items: T[] | undefined): T[] => (Array.isArray(items) ? items.filter(Boolean) : []);

/**
 * Story cards built only from recorded listening data; empty facets are
 * skipped, never invented. A period with no listening yields no cards, so
 * the entry point stays hidden instead of showing a hollow story.
 * Partial data degrades card by card: top-5 lists need at least two real
 * entries, artwork is optional everywhere, and genre appears only when
 * recorded genre metadata exists. The top-artist card carries the
 * artist's photo, with a song cover only as load-failure fallback.
 */
export function buildRecapCards(summary: RecapSummary): RecapCard[] {
  if (!summary || summary.seconds <= 0) return [];
  const totalMinutes = Math.round(summary.seconds / 60);
  const topTracks = cleanList(summary.topTracks).filter((track) => track.title?.trim()).slice(0, 5);
  const topArtists = cleanList(summary.topArtists).filter((artist) => artist.name?.trim()).slice(0, 5);
  const artistArtwork = summary.topArtist?.artwork || summary.topArtist?.fallbackArtwork || undefined;
  const collage = [...new Set(
    [summary.topTrack?.artwork, artistArtwork, ...topTracks.map((t) => t.artwork), summary.topAlbum?.artwork]
      .filter((artwork): artwork is string => Boolean(artwork))
  )].slice(0, 4);

  const cards: RecapCard[] = [{
    id: "intro", kind: "intro", eyebrow: summary.periodLabel,
    headline: "Your Re'cap is here",
    subline: `${formatListeningTime(summary.seconds)} · ${plural(summary.plays, "play", "plays")} · ${plural(summary.artists, "artist", "artists")}`,
    artwork: collage[0], artworks: collage.length > 1 ? collage : undefined,
    backgroundArtwork: summary.topTrack?.artwork || artistArtwork
  }, {
    id: "minutes", kind: "minutes", eyebrow: "My Minutes Listened",
    headline: totalMinutes.toLocaleString("en-IN"), value: totalMinutes, unit: "minutes of music",
    subline: summary.peakDay
      ? `My listening peaked on ${summary.peakDay.label} at ${summary.peakDay.minutes.toLocaleString("en-IN")} ${summary.peakDay.minutes === 1 ? "minute" : "minutes"}`
      : `${formatListeningTime(summary.seconds)} of music · ${plural(summary.plays, "play", "plays")}`,
    detail: summary.peakDay ? `Peak day · ${summary.peakDay.label}` : undefined,
    artwork: summary.topTrack?.artwork || undefined,
    backgroundArtwork: summary.topTrack?.artwork || undefined
  }];
  if (summary.topTrack) cards.push({
    id: "top-song", kind: "top-song", eyebrow: "Your top song", headline: summary.topTrack.title,
    subline: `${summary.topTrack.artist} · ${formatListeningTime(summary.topTrack.seconds)}`,
    detail: summary.topTrack.plays > 0 ? plural(summary.topTrack.plays, "play", "plays") : undefined,
    artwork: summary.topTrack.artwork || undefined,
    backgroundArtwork: summary.topTrack.artwork || undefined
  });
  if (topTracks.length >= 2) cards.push({
    id: "top-songs", kind: "top-songs", eyebrow: "On repeat",
    headline: `Top ${topTracks.length} songs`,
    subline: "The tracks that owned your period",
    artwork: topTracks[0].artwork || undefined,
    backgroundArtwork: topTracks[0].artwork || undefined,
    list: topTracks.map((track) => ({
      title: track.title, subtitle: track.artist,
      artwork: track.artwork || undefined, valueLabel: formatListeningTime(track.seconds)
    }))
  });
  if (summary.topArtist) cards.push({
    id: "top-artist", kind: "top-artist", eyebrow: "Your top artist", headline: summary.topArtist.name,
    subline: `${formatListeningTime(summary.topArtist.seconds)} together`,
    detail: formatListeningTime(summary.topArtist.seconds),
    artwork: artistArtwork,
    fallbackArtwork: summary.topArtist.artwork ? summary.topArtist.fallbackArtwork || undefined : undefined,
    backgroundArtwork: artistArtwork
  });
  if (topArtists.length >= 2) cards.push({
    id: "top-artists", kind: "top-artists", eyebrow: "Heavy rotation",
    headline: `Top ${topArtists.length} artists`,
    subline: "Who you kept coming back to",
    artwork: topArtists[0].artwork || undefined,
    backgroundArtwork: artistArtwork || topArtists[0].artwork || undefined,
    list: topArtists.map((artist) => ({
      title: artist.name, artwork: artist.artwork || undefined,
      valueLabel: formatListeningTime(artist.seconds)
    }))
  });
  if (summary.topAlbum) cards.push({
    id: "top-album", kind: "top-album", eyebrow: "Your top album", headline: summary.topAlbum.name,
    subline: formatListeningTime(summary.topAlbum.seconds),
    detail: formatListeningTime(summary.topAlbum.seconds),
    artwork: summary.topAlbum.artwork || undefined,
    backgroundArtwork: summary.topAlbum.artwork || undefined
  });
  if (summary.activeDays > 0) cards.push({
    id: "days", kind: "days", eyebrow: "You showed up",
    headline: plural(summary.activeDays, "day", "days"), value: summary.activeDays,
    unit: summary.activeDays === 1 ? "day of listening" : "days of listening",
    subline: summary.longestStreak > 1 ? `Longest streak: ${plural(summary.longestStreak, "day", "days")} in a row` : "of listening",
    detail: summary.longestStreak > 1 ? `${summary.longestStreak}-day streak` : undefined,
    backgroundArtwork: summary.topAlbum?.artwork || summary.topArtist?.artwork || undefined
  });
  const genre = typeof summary.topGenre === "string"
    ? { name: summary.topGenre.trim(), sharePercent: undefined }
    : summary.topGenre?.name?.trim()
      ? { name: summary.topGenre.name.trim(), sharePercent: summary.topGenre.sharePercent }
      : null;
  if (genre) {
    const sharePercent = Number.isFinite(genre.sharePercent)
      ? Math.max(0, Math.min(100, Math.round(genre.sharePercent as number)))
      : undefined;
    cards.push({
      id: "genre", kind: "genre", eyebrow: "Dominant genre", headline: genre.name,
      subline: sharePercent !== undefined
        ? `${sharePercent}% of your listening with genre data`
        : "Your sound this period",
      sharePercent, value: sharePercent,
      backgroundArtwork: summary.topTrack?.artwork || undefined
    });
  }
  cards.push({
    id: "share", kind: "share", eyebrow: "LumaMusic Re'cap",
    headline: summary.topArtist?.name ?? "Your music",
    subline: `${formatListeningTime(summary.seconds)} · ${plural(summary.artists, "artist", "artists")} · ${plural(summary.albums, "album", "albums")}`,
    artwork: summary.topArtist?.artwork || summary.topTrack?.artwork || undefined,
    fallbackArtwork: summary.topArtist?.artwork && summary.topTrack?.artwork ? summary.topTrack.artwork : undefined,
    backgroundArtwork: summary.topArtist?.artwork || summary.topTrack?.artwork || undefined,
    list: [
      { title: totalMinutes.toLocaleString("en-IN"), subtitle: "Minutes" },
      { title: summary.plays.toLocaleString("en-IN"), subtitle: summary.plays === 1 ? "Play" : "Plays" },
      { title: summary.songs.toLocaleString("en-IN"), subtitle: summary.songs === 1 ? "Song" : "Songs" },
      { title: summary.artists.toLocaleString("en-IN"), subtitle: summary.artists === 1 ? "Artist" : "Artists" }
    ]
  });
  return cards;
}
export function longestStreak(dayKeys: string[]): number {
  const days = [...new Set(dayKeys)].sort();
  let best = 0, run = 0, previous: number | null = null;
  for (const key of days) {
    const time = Date.parse(key + "T00:00:00Z");
    if (!Number.isFinite(time)) continue;
    run = previous !== null && time - previous === 86_400_000 ? run + 1 : 1;
    best = Math.max(best, run); previous = time;
  }
  return best;
}
