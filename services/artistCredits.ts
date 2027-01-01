/**
 * Split a combined artist credit ("Cheema Y, Gur Sidhu",
 * "A feat. B", "A & B", "A x B") into individual artist names.
 *
 * Stats/Re'cap used to key listening time by the whole credit string,
 * so a collaboration showed up as one "artist" with two names. Each
 * credited artist now gets their own entry. Display surfaces that show
 * the track credit itself keep the original combined string.
 *
 * Conservative by design: plain text cannot distinguish a collaboration
 * ("Cheema Y & Gur Sidhu") from a band whose name contains a separator
 * ("Simon & Garfunkel", "Earth, Wind & Fire", "X Ambassadors"). Where
 * the catalogue gives linked artist runs, those are authoritative and
 * arrive already comma-joined; this splitter only handles stored/plain
 * credits, so it protects known band names and never splits a leading
 * or trailing "X" ("X Ambassadors", "Lil Nas X") or "& the …" band
 * suffixes ("Echo & the Bunnymen"). A missed split keeps one combined
 * entry; a wrong split invents artists who do not exist.
 */
const PROTECTED_ARTIST_NAMES = [
  "Earth, Wind & Fire", "Earth Wind & Fire",
  "Crosby, Stills, Nash & Young", "Crosby, Stills & Nash",
  "Crosby Stills Nash & Young", "Crosby Stills & Nash",
  "Emerson, Lake & Palmer", "Emerson Lake & Palmer",
  "Blood, Sweat & Tears", "Blood Sweat & Tears",
  "Peter, Paul and Mary", "Peter Paul and Mary",
  "The Mamas & the Papas", "Mamas & the Papas",
  "Simon & Garfunkel", "Hall & Oates", "Mumford & Sons",
  "Angus & Julia Stone", "Ike & Tina Turner", "Sonny & Cher",
  "Captain & Tennille", "Ashford & Simpson", "Seals & Crofts",
  "Maddie & Tae", "X Ambassadors", "Lil Nas X",
  "Tyler, The Creator", "Above & Beyond", "Chase & Status",
  "Earth, Wind and Fire", "Florence + the Machine"
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function splitArtistCredits(credit: unknown): string[] {
  if (typeof credit !== "string") return [];
  // Protect known band names behind private-use placeholders so the
  // separator split below cannot tear them apart, then restore them.
  const protectedNames: string[] = [];
  let text = credit;
  for (const name of PROTECTED_ARTIST_NAMES) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`,
      "giu"
    );
    text = text.replace(pattern, (match) => {
      protectedNames.push(match.replace(/\s+/g, " ").trim());
      return `\uE000${protectedNames.length - 1}\uE001`;
    });
  }
  const parts = text
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ",")
    // "& the …" is a band suffix, not a collaboration separator.
    .replace(/\s*&\s+(?=the\s)/gi, " \uE002 ")
    .split(/\s*(?:,|&)\s*|\s+x\s+/i)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .map((part) => part.replace(/\uE002/g, "&"))
    .map((part) => part.replace(/\uE000(\d+)\uE001/g, (_, index) => protectedNames[Number(index)] ?? ""))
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
      // Placeholder credits stay in stored stats (backfilled later when a
      // credited copy appears) but never become a named artist surface.
      if (isPlaceholderArtistPart(name)) continue;
      totals.set(name, (totals.get(name) ?? 0) + seconds);
    }
  }
  return totals;
}

const NON_ARTIST_NAMES = new Set([
  "unknown artist", "unknown artists", "unknown",
  "various artist", "various artists", "various",
  "episode", "podcast"
]);

export function isPlaceholderArtistPart(name: unknown): boolean {
  return typeof name === "string" &&
    NON_ARTIST_NAMES.has(name.trim().replace(/\s+/g, " ").toLocaleLowerCase());
}

/**
 * A combined credit with placeholder parts removed:
 * "Unknown Artist, Cheema Y" -> "Cheema Y"; all-placeholder -> "".
 * Combined placeholder credits used to pass the creditable check whole
 * and surface as a named artist.
 */
export function cleanArtistCredit(credit: unknown): string {
  return splitArtistCredits(credit)
    .filter((name) => !isPlaceholderArtistPart(name))
    .join(", ");
}

/**
 * False for placeholder credits ("Unknown Artist", "Various Artists", ...)
 * that catalogue rows carry when no byline was parsed, including combined
 * credits that still contain a placeholder part ("Unknown Artist, X" must
 * be cleaned/backfilled before it is creditable). Placeholder credits
 * must never become a named surface (Essentials shelf, Home hero): they
 * produced an "Unknown Artist Essentials" card dressed in a random
 * track's artwork.
 */
export function isCreditableArtistName(name: unknown): name is string {
  if (typeof name !== "string") return false;
  const parts = splitArtistCredits(name);
  return parts.length > 0 && parts.every((part) => !isPlaceholderArtistPart(part));
}

const UNSAFE_COVER_TEXT = /\b(explicit|erotic|sexual|lingerie|nude|nudity|porn\w*|xxx|adult\s+only)\b/i;

/**
 * True when text must not be dressed up as cover/hero art (an explicit or
 * sexual title's artwork must not become the Home hero or an editorial
 * cover, even when the artist credit itself is real).
 */
export function isUnsafeCoverText(text: unknown): boolean {
  return typeof text === "string" && UNSAFE_COVER_TEXT.test(text);
}
