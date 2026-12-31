/** Human error for the player UI; raw client errors stay in logs only. */
export function friendlyStreamError(title: string, errors: readonly string[]): string {
  const joined = errors.join(" | ");
  if (/not a bot|sign in to confirm/i.test(joined)) {
    return `YouTube blocked the stream for "${title}" (bot check). Try again in a bit, or play another version of this song.`;
  }
  if (/not available|unavailable|private|removed/i.test(joined)) {
    return `"${title}" isn't available to stream right now. Try another version of this song.`;
  }
  if (/HTTP 4\d\d|HTTP 5\d\d|network|fetch/i.test(joined)) {
    return `Couldn't reach the stream for "${title}". Check your connection and try again.`;
  }
  return `Could not stream "${title}". Try again, or play another version of this song.`;
}

