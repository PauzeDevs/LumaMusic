/**
 * Race several stream-resolution attempts without letting a fast but
 * inferior result (e.g. a manifest-only InnerTube profile) beat a
 * slightly slower direct-audio result.
 *
 * - A result scoring at/above `acceptScore` is taken immediately.
 * - Otherwise, once the first result arrives we wait up to `graceMs`
 *   for a better-scoring one, then take the best seen.
 * - If every attempt fails, the aggregate errors are thrown.
 */
export async function racePreferredAttempts<T>(
  attempts: readonly Promise<T>[],
  score: (value: T) => number,
  options: { graceMs?: number; acceptScore?: number } = {}
): Promise<T> {
  const graceMs = Number.isFinite(options.graceMs)
    ? Math.max(0, Math.min(10_000, options.graceMs as number))
    : 1200;
  const acceptScore = options.acceptScore ?? Number.POSITIVE_INFINITY;

  if (attempts.length === 0) throw new AggregateError([], "No attempts");

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let remaining = attempts.length;
    const errors: unknown[] = [];
    let best: { value: T; score: number } | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (best) resolve(best.value);
      else reject(new AggregateError(errors, "All attempts failed"));
    };

    attempts.forEach((attempt) => {
      attempt.then(
        (value) => {
          if (settled) return;
          const valueScore = score(value);
          if (!best || valueScore > best.score) best = { value, score: valueScore };
          remaining -= 1;
          if (valueScore >= acceptScore || remaining === 0) {
            finish();
            return;
          }
          if (!graceTimer) {
            graceTimer = setTimeout(finish, graceMs);
          }
        },
        (error) => {
          if (settled) return;
          errors.push(error);
          remaining -= 1;
          if (remaining === 0) finish();
        }
      );
    });
  });
}
