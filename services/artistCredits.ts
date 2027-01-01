/**
 * Split a combined artist credit ("Cheema Y, Gur Sidhu",
 * "A feat. B", "A & B", "A x B") into individual artist names.
 *
 * Stats/Re'cap used to key listening time by the whole credit string,
 * so a collaboration showed up as one "artist" with two names. Each
 * credited artist now gets their own entry. Display surfaces that show
 * the track credit itself keep the original combined string.
 */
export function splitArtistCredits(credit: unknown): string[] {
  if (typeof credit !== "string") return [];
  const parts = credit
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ",")
    .split(/\s*(?:,|&|\bx\b)\s*/i)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter((part) => part.length > 0);
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of parts) {
    const key = part.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(part);
  }
  return names;
}

/**
 * Listening seconds per individual artist. Every credited artist is
 * credited the track's full seconds (a collaboration counts for each
 * artist, matching how fans think about "time with" an artist).
 * Stored rows with combined credits are split on read, so existing
 * history self-corrects without clearing data.
 */
export function aggregateArtistSeconds(
  tracks: readonly { artist: string; seconds: number }[]
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const track of tracks) {
    const seconds = Number.isFinite(track.seconds) && track.seconds > 0 ? track.seconds : 0;
    for (const name of splitArtistCredits(track.artist)) {
      totals.set(name, (totals.get(name) ?? 0) + seconds);
    }
  }
  return totals;
}
