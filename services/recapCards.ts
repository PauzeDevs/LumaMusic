export type RecapCard = {
  id: string; eyebrow: string; headline: string; subline: string; artwork?: string;
  /** Shown if `artwork` fails to load (e.g. song cover behind an artist photo). */
  fallbackArtwork?: string;
  /** Artwork-derived blurred wash behind the card, so cards differ without new colours. */
  backgroundArtwork?: string;
};
export type RecapSummary = {
  periodLabel: string; seconds: number; plays: number; songs: number; artists: number; albums: number;
  activeDays: number; longestStreak: number;
  peakDay?: { label: string; minutes: number };
  topTrack?: { title: string; artist: string; artwork?: string; seconds: number; plays: number };
  /** `artwork` is the artist's photo; `fallbackArtwork` is a song cover, used only when no artist image exists. */
  topArtist?: { name: string; seconds: number; artwork?: string; fallbackArtwork?: string };
  topAlbum?: { name: string; seconds: number; artwork?: string };
  topGenre?: string;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function formatListeningTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes} min`;
  return total > 0 ? "Under a minute" : "0 min";
}
/** Story cards built only from recorded listening data; empty facets are skipped, never invented. */
export function buildRecapCards(summary: RecapSummary): RecapCard[] {
  if (!summary || summary.seconds <= 0) return [];
  const totalMinutes = Math.round(summary.seconds / 60);
  const cards: RecapCard[] = [{
    id: "minutes", eyebrow: "My Minutes Listened", headline: totalMinutes.toLocaleString("en-IN"),
    subline: summary.peakDay
      ? `My listening peaked on ${summary.peakDay.label} at ${summary.peakDay.minutes.toLocaleString("en-IN")} ${summary.peakDay.minutes === 1 ? "minute" : "minutes"}`
      : `${formatListeningTime(summary.seconds)} of music · ${plural(summary.plays, "play", "plays")}`,
    backgroundArtwork: summary.topTrack?.artwork || undefined
  }];
  if (summary.topTrack) cards.push({
    id: "top-song", eyebrow: "Your top song", headline: summary.topTrack.title,
    subline: `${summary.topTrack.artist} · ${formatListeningTime(summary.topTrack.seconds)}`,
    artwork: summary.topTrack.artwork || undefined,
    backgroundArtwork: summary.topTrack.artwork || undefined
  });
  if (summary.topArtist) cards.push({
    id: "top-artist", eyebrow: "Your top artist", headline: summary.topArtist.name,
    subline: `${formatListeningTime(summary.topArtist.seconds)} together`,
    artwork: summary.topArtist.artwork || summary.topArtist.fallbackArtwork || undefined,
    fallbackArtwork: summary.topArtist.artwork ? summary.topArtist.fallbackArtwork || undefined : undefined,
    backgroundArtwork: summary.topArtist.artwork || summary.topArtist.fallbackArtwork || undefined
  });
  if (summary.topAlbum) cards.push({
    id: "top-album", eyebrow: "Your top album", headline: summary.topAlbum.name,
    subline: formatListeningTime(summary.topAlbum.seconds),
    artwork: summary.topAlbum.artwork || undefined,
    backgroundArtwork: summary.topAlbum.artwork || undefined
  });
  if (summary.activeDays > 0) cards.push({
    id: "days", eyebrow: "You showed up", headline: plural(summary.activeDays, "day", "days"),
    subline: summary.longestStreak > 1 ? `Longest streak: ${plural(summary.longestStreak, "day", "days")} in a row` : "of listening",
    backgroundArtwork: summary.topAlbum?.artwork || summary.topArtist?.artwork || undefined
  });
  if (summary.topGenre?.trim()) cards.push({
    id: "genre", eyebrow: "Dominant genre", headline: summary.topGenre.trim(), subline: "Your sound this period",
    backgroundArtwork: summary.topTrack?.artwork || undefined
  });
  cards.push({
    id: "share", eyebrow: "LumaMusic Re'cap", headline: summary.topArtist?.name ?? "Your music",
    subline: `${formatListeningTime(summary.seconds)} · ${plural(summary.artists, "artist", "artists")} · ${plural(summary.albums, "album", "albums")}`,
    artwork: summary.topArtist?.artwork || summary.topTrack?.artwork || undefined,
    fallbackArtwork: summary.topArtist?.artwork && summary.topTrack?.artwork ? summary.topTrack.artwork : undefined,
    backgroundArtwork: summary.topArtist?.artwork || summary.topTrack?.artwork || undefined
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
