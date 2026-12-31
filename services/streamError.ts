export type StreamFailureKind =
  | "age-restricted"
  | "bot-check"
  | "unavailable"
  | "network"
  | "unknown";

/**
 * Classify raw resolver failures so recovery can pick a strategy instead of
 * retrying the same blocked source. Age-restricted (18+) uploads report
 * LOGIN_REQUIRED / "confirm your age" from InnerTube and an age-restriction
 * exception from NewPipe; the only route that can play those songs is a
 * different upload of the same track, never the same videoId again.
 */
export function classifyStreamFailure(errors: readonly string[]): StreamFailureKind {
  const joined = errors.join(" | ");
  if (
    /age.?restrict|confirm your age|inappropriate for some users|LOGIN_REQUIRED/i.test(joined)
  ) {
    return "age-restricted";
  }
  if (/not a bot|sign in to confirm/i.test(joined)) return "bot-check";
  if (/not available|unavailable|private|removed|deleted|copyright/i.test(joined)) {
    return "unavailable";
  }
  if (/HTTP 4\d\d|HTTP 5\d\d|network|fetch|timed out|timeout/i.test(joined)) {
    return "network";
  }
  return "unknown";
}

/** Human error for the player UI; raw client errors stay in logs only. */
export function friendlyStreamError(title: string, errors: readonly string[]): string {
  switch (classifyStreamFailure(errors)) {
    case "age-restricted":
      return `"${title}" is age-restricted (18+) on YouTube and no other playable version was found. Try another version of this song.`;
    case "bot-check":
      return `YouTube blocked the stream for "${title}" (bot check). Try again in a bit, or play another version of this song.`;
    case "unavailable":
      return `"${title}" isn't available to stream right now. Try another version of this song.`;
    case "network":
      return `Couldn't reach the stream for "${title}". Check your connection and try again.`;
    default:
      return `Could not stream "${title}". Try again, or play another version of this song.`;
  }
}
