/**
 * Overall deadline + loser cancellation for stream resolution.
 *
 * Blocked-track recovery used to have no overall bound: a 15s alternate
 * search plus parallel alternate pairs, each with its own extraction
 * timeouts, could buffer for 30–45s+, and the losing attempts (NewPipe
 * grace loser, alternate-pair loser) kept extracting to completion because
 * no AbortSignal was ever passed in.
 *
 * RESOLVE_DEADLINE_MS = 25s. Justification: the bounded pieces of a legit
 * slow-network play are a 5s InnerTube profile race (parallel), a 5s
 * NewPipe wait after InnerTube failure, an alternate search, and one
 * alternate pair (~5s). 25s covers that stack with headroom, while still
 * failing — with a retryable error and all losers aborted — well before
 * the old 45s Android Auto hang. Cache hits never pay it.
 */
export const RESOLVE_DEADLINE_MS = 25_000;

export class ResolveDeadlineError extends Error {
  constructor(message = "Stream lookup timed out. Check your connection and tap Play to retry.") {
    super(message);
    this.name = "ResolveDeadlineError";
  }
}

export type Deadline = {
  signal: AbortSignal;
  /** Stop the timer without aborting (the work finished in time). */
  cancel: () => void;
  /** Abort now (a winner was chosen; cancel the losers). */
  abort: () => void;
};

export function createDeadline(timeoutMs: number = RESOLVE_DEADLINE_MS): Deadline {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new ResolveDeadlineError()), timeoutMs);
  // Never keep a Node/test process alive just for this timer.
  (timer as { unref?: () => void }).unref?.();
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
    abort: () => {
      clearTimeout(timer);
      if (!controller.signal.aborted) controller.abort(new ResolveDeadlineError());
    }
  };
}

/** Child signal that aborts when the parent does, or on its own abort(). */
export function childAbort(parent: AbortSignal | undefined): {
  signal: AbortSignal;
  abort: () => void;
  dispose: () => void;
} {
  const controller = new AbortController();
  const onParentAbort = () => {
    if (!controller.signal.aborted) controller.abort(parent?.reason);
  };
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener("abort", onParentAbort, { once: true });
  return {
    signal: controller.signal,
    abort: () => {
      if (!controller.signal.aborted) controller.abort(new ResolveDeadlineError());
    },
    dispose: () => parent?.removeEventListener("abort", onParentAbort)
  };
}

/** Reject with ResolveDeadlineError if `signal` aborts before `promise` settles. */
export function withDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new ResolveDeadlineError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ResolveDeadlineError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? new ResolveDeadlineError() : error);
      }
    );
  });
}
