/**
 * Pure playback decisions, extracted from AudioPlayerProvider so the queue,
 * shuffle, crossfade-preload and early-end rules can be unit tested without
 * React Native. Everything here is deterministic given an injected `random`.
 */

export type PlaybackRepeatMode = "off" | "all" | "one";

export type QueueSelection<T> = { track: T; index: number; resetHistory: boolean };

type Identified = { id: string };

export type ResolveNextArgs<T extends Identified> = {
  queue: readonly T[];
  currentIndex: number;
  isShuffled: boolean;
  repeatMode: PlaybackRepeatMode;
  /**
   * Manual skips (Next button, notification, Android Auto transport) ignore
   * repeat-one: they move to another track instead of restarting the current
   * one. Automatic advance (track ended, crossfade) returns null for
   * repeat-one so the caller restarts / does not crossfade.
   */
  manual: boolean;
  /** Track ids already played in this shuffle cycle (excluding current). */
  historyIds?: readonly string[];
  isPlayable: (track: T) => boolean;
  random?: () => number;
};

/**
 * Pick the next track. Shuffle avoids the current track and everything in
 * `historyIds` until that pool is exhausted; only then does a new cycle start
 * (signalled via `resetHistory`) which still avoids repeating the current
 * track back-to-back when the queue has another playable track.
 */
export function resolveNextTrack<T extends Identified>(args: ResolveNextArgs<T>): QueueSelection<T> | null {
  const { queue, currentIndex, isShuffled, repeatMode, manual, isPlayable } = args;
  const random = args.random ?? Math.random;
  if (queue.length === 0 || currentIndex < 0 || currentIndex >= queue.length) return null;
  if (repeatMode === "one" && !manual) return null;

  if (isShuffled) {
    const currentId = queue[currentIndex]?.id;
    const history = new Set(args.historyIds ?? []);
    const playable = queue
      .map((track, index) => ({ track, index }))
      .filter(({ track, index }) => index !== currentIndex && track.id !== currentId && isPlayable(track));
    if (playable.length === 0) {
      // Single playable track: automatic advance may wrap under repeat-all;
      // a manual skip has nowhere to go (caller falls back to autoplay/stop).
      if (!manual && repeatMode === "all" && isPlayable(queue[currentIndex])) {
        return { track: queue[currentIndex], index: currentIndex, resetHistory: true };
      }
      return null;
    }
    const fresh = playable.filter(({ track }) => !history.has(track.id));
    const pool = fresh.length > 0 ? fresh : playable;
    const picked = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
    return { ...picked, resetHistory: fresh.length === 0 };
  }

  // Sequential. Repeat-one is treated as "off" for wrapping on a manual skip:
  // pressing Next on the last track exhausts the queue (autoplay/stop)
  // instead of silently wrapping, which is repeat-all's job.
  const wrap = repeatMode === "all";
  for (let offset = 1; offset <= queue.length; offset += 1) {
    let index = currentIndex + offset;
    if (index >= queue.length) {
      if (!wrap) return null;
      index %= queue.length;
    }
    const track = queue[index];
    if (isPlayable(track)) return { track, index, resetHistory: false };
  }
  return null;
}

/** Sequential previous track. Manual previous likewise ignores repeat-one. */
export function resolvePreviousTrack<T extends Identified>(args: {
  queue: readonly T[];
  currentIndex: number;
  repeatMode: PlaybackRepeatMode;
  isPlayable: (track: T) => boolean;
}): QueueSelection<T> | null {
  const { queue, currentIndex, repeatMode, isPlayable } = args;
  if (queue.length === 0 || currentIndex < 0 || currentIndex >= queue.length) return null;
  const wrap = repeatMode === "all";
  for (let offset = 1; offset <= queue.length; offset += 1) {
    let index = currentIndex - offset;
    if (index < 0) {
      if (!wrap) return null;
      index = ((index % queue.length) + queue.length) % queue.length;
    }
    const track = queue[index];
    if (isPlayable(track)) return { track, index, resetHistory: false };
  }
  return null;
}

/** Append a track id to the shuffle history, de-duplicated and capped. */
export function pushPlaybackHistory(history: readonly string[], trackId: string | null | undefined, cap = 200): string[] {
  if (!trackId) return [...history];
  const next = history.filter((id) => id !== trackId);
  next.push(trackId);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/**
 * Pop the most recent history entry that is still in the queue, playable and
 * not the current track. Stale entries (removed from the queue, unplayable,
 * or the current track) are discarded so repeated Previous walks backwards
 * through what actually played.
 */
export function popPlaybackHistory<T extends Identified>(args: {
  history: readonly string[];
  queue: readonly T[];
  currentTrackId: string | null | undefined;
  isPlayable: (track: T) => boolean;
}): { selection: QueueSelection<T> | null; history: string[] } {
  const history = [...args.history];
  while (history.length > 0) {
    const trackId = history.pop() as string;
    if (trackId === args.currentTrackId) continue;
    const index = args.queue.findIndex((track) => track.id === trackId);
    if (index < 0 || !args.isPlayable(args.queue[index])) continue;
    return { selection: { track: args.queue[index], index, resetHistory: false }, history };
  }
  return { selection: null, history };
}

/**
 * How far from the end of the current track the next track may be preloaded.
 * Preloading buffers the whole next song, so it must not start at the
 * beginning of a track (wasted data if the user skips). Data Saver disables
 * crossfade preload entirely: preparing the incoming deck buffers the whole
 * next song, which is exactly the data use Data Saver exists to avoid. The
 * next track then resolves at the normal track-end advance instead.
 */
export function preloadWindowSeconds(crossfadeDurationSeconds: number, dataSaverEnabled: boolean): number {
  const crossfade = Number.isFinite(crossfadeDurationSeconds)
    ? Math.max(1, Math.min(12, crossfadeDurationSeconds))
    : 5;
  return dataSaverEnabled ? crossfade + 10 : Math.max(45, crossfade + 30);
}

export function shouldPreloadNextTrack(args: {
  enabled: boolean;
  intentPlaying: boolean;
  isPlaying: boolean;
  sleepTimerMinutes: number | null;
  repeatMode: PlaybackRepeatMode;
  durationSeconds: number;
  positionSeconds: number;
  crossfadeDurationSeconds: number;
  dataSaverEnabled: boolean;
  hasNextTrack: boolean;
}): boolean {
  if (!args.enabled || !args.hasNextTrack || !args.intentPlaying || !args.isPlaying) return false;
  if (args.dataSaverEnabled) return false;
  // End-of-track sleep timer and repeat-one both mean "do not move on".
  if (args.sleepTimerMinutes === -1 || args.repeatMode === "one") return false;
  if (!Number.isFinite(args.durationSeconds) || args.durationSeconds <= 0) return false;
  const remaining = args.durationSeconds - Math.max(0, args.positionSeconds || 0);
  return remaining <= preloadWindowSeconds(args.crossfadeDurationSeconds, args.dataSaverEnabled);
}

export function shouldStartCrossfade(args: {
  enabled: boolean;
  intentPlaying: boolean;
  isPlaying: boolean;
  sleepTimerMinutes: number | null;
  repeatMode: PlaybackRepeatMode;
  durationSeconds: number;
  positionSeconds: number;
  crossfadeDurationSeconds: number;
  /** Playback rate (0.5–2). The native fade runs in real time, so the
   * remaining *media* seconds it needs scale with the rate: at 0.5x a 5s
   * fade only consumes 2.5 media-seconds (starting at 5 media-seconds left
   * cut the tail), at 2x it needs 10 (starting at 5 snapped the fade). */
  playbackRate?: number;
  preparedTrackId: string | null | undefined;
  nextTrackId: string | null | undefined;
  nextStillInQueue: boolean;
}): boolean {
  if (!args.enabled || !args.intentPlaying || !args.isPlaying) return false;
  if (args.sleepTimerMinutes === -1 || args.repeatMode === "one") return false;
  if (!args.preparedTrackId || args.preparedTrackId !== args.nextTrackId || !args.nextStillInQueue) return false;
  if (!Number.isFinite(args.durationSeconds) || args.durationSeconds <= 0) return false;
  const rate = Number.isFinite(args.playbackRate)
    ? Math.max(0.5, Math.min(2, args.playbackRate as number))
    : 1;
  // Cap is 13, not 12: an Automix plan may run the full 12s blend plus up
  // to one beat of alignment wait before the fade itself starts.
  const fade = Math.max(1, Math.min(13, args.crossfadeDurationSeconds || 5)) * rate;
  // A track no longer than twice the fade would start fading almost as soon
  // as it starts, eating the whole intro/outro. Short tracks transition
  // cleanly at their end instead.
  if (args.durationSeconds <= fade * 2) return false;
  const remaining = args.durationSeconds - Math.max(0, args.positionSeconds || 0);
  return remaining > 0 && remaining <= fade;
}

/**
 * The track a crossfade may preload: only the *true* next track, and only
 * when it is external (native deck). Picking the next external track instead
 * scanned past local tracks, so crossfade skipped them and — via the shared
 * cached-next — manual Next and shuffle inherited the skip. A local true
 * next simply means no crossfade; it plays normally at track end.
 */
export function crossfadeNextSelection<T extends Identified>(
  selection: { track: T; index: number } | null,
  isExternal: (track: T) => boolean
): { track: T; index: number } | null {
  return selection && isExternal(selection.track) ? selection : null;
}

/**
 * A cached "next" choice (rolled once for shuffle) stays valid while it is
 * still queued, is not the current track, and — for sequential playback — is
 * still the track that would play next. Any queue/shuffle change that breaks
 * one of those invalidates it instead of re-rolling on every status tick.
 */
export function isCachedNextValid<T extends Identified>(args: {
  cachedTrackId: string | null | undefined;
  queue: readonly T[];
  currentIndex: number;
  currentTrackId: string | null | undefined;
  isShuffled: boolean;
  repeatMode: PlaybackRepeatMode;
  isPlayable: (track: T) => boolean;
}): boolean {
  if (!args.cachedTrackId || args.cachedTrackId === args.currentTrackId) return false;
  const index = args.queue.findIndex((track) => track.id === args.cachedTrackId);
  if (index < 0 || !args.isPlayable(args.queue[index])) return false;
  if (args.isShuffled) return index !== args.currentIndex;
  const sequential = resolveNextTrack({
    queue: args.queue,
    currentIndex: args.currentIndex,
    isShuffled: false,
    repeatMode: args.repeatMode,
    manual: true,
    isPlayable: args.isPlayable
  });
  return sequential?.track.id === args.cachedTrackId;
}

/**
 * Decide whether an "ended" event really is the end of the track.
 *
 * The catalogue duration can simply be wrong (longer than the real stream);
 * trusting `max(catalogue, stream)` then replays the tail, ends again and
 * stalls on an error. So when the stream's own duration is known and the
 * position reached it, the track is finished whatever the catalogue says.
 * It is only an early end when playback stopped well short of every known
 * duration (e.g. a truncated stream URL).
 */
export function earlyEndInfo(args: {
  positionSeconds: number;
  catalogueDurationSeconds: number;
  streamDurationSeconds: number;
}): { isEarlyEnd: boolean; expectedDurationSeconds: number; remainingSeconds: number } {
  const position = Math.max(0, Number.isFinite(args.positionSeconds) ? args.positionSeconds : 0);
  const catalogue = Math.max(0, Number.isFinite(args.catalogueDurationSeconds) ? args.catalogueDurationSeconds : 0);
  const stream = Math.max(0, Number.isFinite(args.streamDurationSeconds) ? args.streamDurationSeconds : 0);
  const expected = stream > 0 ? stream : catalogue;
  const threshold = Math.max(8, expected * 0.03);
  const remaining = expected - position;
  return {
    isEarlyEnd: expected > 0 && remaining > threshold,
    expectedDurationSeconds: expected,
    remainingSeconds: remaining
  };
}

/**
 * What a play/pause toggle should do, based on the user's playback *intent*
 * rather than the lagging native isPlaying flag. That makes a double-tap
 * toggle twice (even while buffering, when isPlaying is still false) and
 * lets buffering playback be paused.
 */
export function toggleAction(args: {
  intentPlaying: boolean;
  hasError: boolean;
  sourceReady: boolean;
}): "pause" | "play" | "retry" {
  if (args.intentPlaying) return "pause";
  if (args.hasError || !args.sourceReady) return "retry";
  return "play";
}

/**
 * Reconcile JS playback intent with the native player's playWhenReady.
 *
 * Session transport (lock screen / media card / headset) is routed through
 * JS, but some native pauses still bypass it — headphone-unplug/BT
 * "becoming noisy" pauses the player directly, and a session command can
 * land while no JS listener is registered. If intent is never updated,
 * opening the app resurrects a track the user paused from the card, and a
 * card Play after an in-app pause stops dead at track end because the
 * ended handler keys off intent.
 *
 * playWhenReady is the distinguishing signal: an audio-focus suppression
 * (call, navigation prompt) leaves playWhenReady true while isPlaying goes
 * false, so it must NOT withdraw intent — playback resumes on focus regain.
 * Only an actual playWhenReady flip is an external transport command.
 *
 * Returns the intent to adopt, or null to leave intent unchanged. Callers
 * must only apply this for the currently loaded track, outside a short
 * window after a JS-initiated transport change (a stale native snapshot
 * emitted before that change reached the player would otherwise flip
 * intent straight back).
 */
export function reconcileNativeIntent(args: {
  intentPlaying: boolean;
  /** Native playWhenReady; undefined from older native builds = unknown. */
  playWhenReady: boolean | undefined;
  isPlaying: boolean;
  isBuffering: boolean;
  isEnded: boolean;
  hasError: boolean;
  /** A source is loaded for the current track (not still resolving). */
  sourceReady: boolean;
  /** ExoPlayer playbackSuppressionReason; 0 = NONE. */
  playbackSuppressionReason?: number;
}): boolean | null {
  if (args.playWhenReady === undefined || !args.sourceReady) return null;
  if (args.isEnded || args.hasError) return null;
  if (args.intentPlaying && !args.playWhenReady) {
    // External pause (card/headset/noisy) that bypassed JS. A suppression
    // keeps playWhenReady true, so reaching here with a suppression reason
    // means something else already paused the deck — still a real pause.
    return false;
  }
  if (!args.intentPlaying && args.playWhenReady && (args.isPlaying || args.isBuffering)) {
    // External play that bypassed JS: adopt intent so track-end advance,
    // crossfade and the foreground-resume path agree with what is audible.
    // Require audible/buffering playback so a merely-armed deck (load with
    // autoplay while JS intent is off) cannot resurrect intent by itself.
    if ((args.playbackSuppressionReason ?? 0) !== 0) return null;
    return true;
  }
  return null;
}

/**
 * What a manual Play after a playback error must do. "Tap Play to retry"
 * used to re-resolve through the stream cache and replay the same dead
 * cached URL forever, with the automatic-recovery counters already spent.
 * A manual retry after an error therefore forces a fresh resolve, resets
 * the recovery counters so the bounded strategies can run again, and
 * prefers a verified alternate upload when this source is already marked
 * failed. A retry without an error (pause during resolution) keeps the
 * cheap cached resolve.
 */
export function manualRetryPlan(args: {
  hasError: boolean;
  sourceMarkedFailed: boolean;
}): { forceStreamRefresh: boolean; preferAlternateSource: boolean; resetRecoveryCounters: boolean } {
  if (!args.hasError) {
    return { forceStreamRefresh: false, preferAlternateSource: false, resetRecoveryCounters: false };
  }
  return {
    forceStreamRefresh: true,
    preferAlternateSource: args.sourceMarkedFailed,
    resetRecoveryCounters: true
  };
}

/**
 * Automatic stream-recovery budget for one track.
 *
 * The counter used to reset on *any* isPlaying tick, so a stream that
 * played for a second and then errored re-earned both recovery strategies
 * forever — an endless re-extraction loop draining data. Now the budget
 * only refills after sustained healthy playback (~30s continuous), or
 * after a long quiet window since the last attempt (a genuinely new
 * incident later in the session). That caps recovery at
 * RECOVERY_MAX_ATTEMPTS per window no matter how the stream flaps.
 */
export const RECOVERY_MAX_ATTEMPTS = 2;
export const RECOVERY_SUSTAINED_HEALTHY_MS = 30_000;
export const RECOVERY_WINDOW_MS = 5 * 60_000;

export type RecoveryWindow = {
  trackId: string | null;
  attempts: number;
  lastAttemptAtMs: number | null;
  healthySinceMs: number | null;
  lastHealthyAtMs: number | null;
};

export const emptyRecoveryWindow = (trackId: string | null = null): RecoveryWindow => ({
  trackId,
  attempts: 0,
  lastAttemptAtMs: null,
  healthySinceMs: null,
  lastHealthyAtMs: null
});

/** Note an isPlaying tick. A gap in ticks breaks the healthy streak. */
export function noteHealthyPlayback(
  window: RecoveryWindow,
  trackId: string,
  nowMs: number
): RecoveryWindow {
  if (window.trackId !== trackId) {
    return { ...emptyRecoveryWindow(trackId), healthySinceMs: nowMs, lastHealthyAtMs: nowMs };
  }
  const streakBroken =
    window.lastHealthyAtMs === null || nowMs - window.lastHealthyAtMs > 2_000 || nowMs < window.lastHealthyAtMs;
  const healthySinceMs = streakBroken ? nowMs : window.healthySinceMs ?? nowMs;
  if (window.attempts > 0 && nowMs - healthySinceMs >= RECOVERY_SUSTAINED_HEALTHY_MS) {
    // Sustained playback earns a fresh budget for a later, unrelated error.
    return { trackId, attempts: 0, lastAttemptAtMs: null, healthySinceMs, lastHealthyAtMs: nowMs };
  }
  return { ...window, healthySinceMs, lastHealthyAtMs: nowMs };
}

/** Playback stopped/errored: the healthy streak ends, attempts stay spent. */
export function noteUnhealthyPlayback(window: RecoveryWindow, trackId: string): RecoveryWindow {
  if (window.trackId !== trackId) return emptyRecoveryWindow(trackId);
  return { ...window, healthySinceMs: null, lastHealthyAtMs: null };
}

/**
 * Try to spend one recovery attempt. Returns the updated window and the
 * 1-based attempt number, or null when the budget for this window is
 * exhausted (the caller then surfaces the error instead of looping).
 */
export function spendRecoveryAttempt(
  window: RecoveryWindow,
  trackId: string,
  nowMs: number
): { window: RecoveryWindow; attempt: number } | null {
  let current = window.trackId === trackId ? window : emptyRecoveryWindow(trackId);
  if (
    current.attempts >= RECOVERY_MAX_ATTEMPTS &&
    current.lastAttemptAtMs !== null &&
    nowMs - current.lastAttemptAtMs >= RECOVERY_WINDOW_MS
  ) {
    current = emptyRecoveryWindow(trackId);
  }
  if (current.attempts >= RECOVERY_MAX_ATTEMPTS) return null;
  const attempts = current.attempts + 1;
  return {
    window: { ...current, attempts, lastAttemptAtMs: nowMs, healthySinceMs: null, lastHealthyAtMs: null },
    attempt: attempts
  };
}

/**
 * The 12s startup-fallback timer: switch from the native route to the
 * element route only when the native player is genuinely stalled trying
 * to start (buffering, intent on, not playing). A pause from the media
 * card inside the startup window leaves the player not-buffering (and
 * intent reconciled off); switching routes then would resurrect playback
 * the user just paused. The timer is also cleared on the first native
 * isPlaying, so reaching here at all means playback never started.
 */
export function shouldStartupFallback(args: {
  intentPlaying: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
}): boolean {
  return args.intentPlaying && !args.isPlaying && args.isBuffering;
}

/**
 * Up-Next radio fetch outcome. Intent is respected always — including for
 * a manual Next: pressing Next and then pausing (or the sleep timer
 * firing) while recommendations load must queue them for later instead of
 * autoplaying over the pause. The old `!manual` exemption overrode exactly
 * that pause.
 */
export function radioFetchOutcome(args: {
  intentPlaying: boolean;
  freshTrackCount: number;
}): "play" | "queue" | "exhausted" {
  if (args.freshTrackCount <= 0) return "exhausted";
  return args.intentPlaying ? "play" : "queue";
}

/**
 * Whether the react-native-audio-api notification may be shown. When the
 * native Media3 session is (or is about to be) the playback route, showing
 * the RNAA notification too creates a second competing media session and
 * notification with its own transport state. RNAA is only the fallback for
 * the element route: native engine unavailable, a local track outside
 * Android Auto, or an external track whose native load failed over to the
 * element.
 */
export function shouldShowRnaaNotification(args: {
  nativeEngineAvailable: boolean;
  nativePlaybackActive: boolean;
  /** Current track will use the native route (external, or local in Auto). */
  nativeRouteTrack: boolean;
}): boolean {
  if (!args.nativeEngineAvailable) return true;
  return !args.nativePlaybackActive && !args.nativeRouteTrack;
}

/**
 * A seek tapped while the stream is still resolving. It used to no-op
 * (nothing loaded to seek) and playback then started from 0; now the
 * target is kept and consumed as the start position once a source loads.
 */
export type PendingSeek = { trackId: string; seconds: number };

export function consumePendingSeek(
  pending: PendingSeek | null,
  trackId: string,
  fallbackSeconds: number | undefined
): { startSeconds: number; pending: PendingSeek | null } {
  if (pending && pending.trackId === trackId && Number.isFinite(pending.seconds) && pending.seconds >= 0) {
    return { startSeconds: pending.seconds, pending: null };
  }
  // A pending seek for another track is stale (the user moved on); drop it
  // rather than applying it if that track happens to play later.
  return { startSeconds: fallbackSeconds ?? 0, pending: null };
}

/**
 * Whether a rejected native startCrossfade may be retried on the next
 * status tick. JS marks the preload ready as soon as prepareNext()
 * resolves, but the native deck may still be buffering (STATE_READY is
 * required natively); the old code treated that rejection as fatal,
 * discarded the preload and Automix silently never happened. "Not
 * ready / not playing" are transient within the fade window; anything
 * else (no prepared deck, already fading) is final.
 */
export function isRetryableCrossfadeStartError(message: unknown): boolean {
  if (typeof message !== "string") return false;
  return /not ready|not playing/i.test(message);
}

/** Bounded start retries (status ticks are ~250ms, so 20 ≈ 5s of fade window). */
export const MAX_CROSSFADE_START_ATTEMPTS = 20;

/**
 * Autoplay refill vs Next/advance. The endless-refill fetch (triggered
 * while ~2 tracks remain) used to make advanceNext() return immediately,
 * swallowing a manual Next even when the queue already had a next track,
 * and swallowing the track-end advance when the queue had run out — the
 * song ended, the refill landed seconds later, and nothing played.
 * Now: a real selection always proceeds; only an exhausted queue defers,
 * and the caller remembers a pending advance to run when the refill lands.
 */
export function advanceWhileRefilling(args: {
  fetchingAutoplay: boolean;
  hasSelection: boolean;
}): "proceed" | "defer" {
  return args.fetchingAutoplay && !args.hasSelection ? "defer" : "proceed";
}

/**
 * Crossfade preload failure budget. A failed preload (stream extraction
 * or native prepare) used to clear the preload slot, so the next ~250ms
 * native status tick re-ran extraction, for the whole ~45s preload
 * window — hammering the resolver for a track that had already failed.
 * At most CROSSFADE_PRELOAD_MAX_FAILURES attempts per (from,to) pair,
 * at least CROSSFADE_PRELOAD_BACKOFF_MS apart; after that the transition
 * simply happens at track end like a normal advance.
 */
export const CROSSFADE_PRELOAD_MAX_FAILURES = 2;
export const CROSSFADE_PRELOAD_BACKOFF_MS = 10_000;

export type CrossfadePreloadFailure = {
  key: string;
  failures: number;
  nextAttemptAtMs: number;
};

export function crossfadePreloadKey(fromTrackId: string, toTrackId: string): string {
  return `${fromTrackId}->${toTrackId}`;
}

export function canAttemptCrossfadePreload(
  failure: CrossfadePreloadFailure | null,
  key: string,
  nowMs: number
): boolean {
  if (!failure || failure.key !== key) return true;
  if (failure.failures >= CROSSFADE_PRELOAD_MAX_FAILURES) return false;
  return nowMs >= failure.nextAttemptAtMs;
}

export function noteCrossfadePreloadFailure(
  failure: CrossfadePreloadFailure | null,
  key: string,
  nowMs: number
): CrossfadePreloadFailure {
  const failures = failure && failure.key === key ? failure.failures + 1 : 1;
  return { key, failures, nextAttemptAtMs: nowMs + CROSSFADE_PRELOAD_BACKOFF_MS };
}

/**
 * A crossfade/Automix fade is actually in flight (incoming deck audible,
 * UI showing the incoming track) only once it has started — a merely
 * prepared preload still belongs to the outgoing track, so seek/previous
 * cancel it and act on the outgoing track as before. During the fade,
 * seek/previous must promote the incoming deck first and then act on it;
 * acting on the outgoing deck sought/restarted a song the user was no
 * longer looking at and snapped the UI back to it.
 */
export function isCrossfadeInFlight(args: {
  displayTrackId: string | null | undefined;
  currentTrackId: string | null | undefined;
  triggeredForTrackId: string | null | undefined;
  preloadStarting: boolean;
}): boolean {
  if (!args.displayTrackId || !args.currentTrackId) return false;
  if (args.displayTrackId === args.currentTrackId) return false;
  return args.triggeredForTrackId === args.currentTrackId || args.preloadStarting;
}

/**
 * Intent for a track change. Tapping a track means "play it"; Next /
 * Previous are queue navigation and must preserve the user's intent —
 * skipping while paused used to unpause because setTrack forced intent
 * on. Automatic advance preserves too (intent is already on then).
 */
export function trackChangeIntent(args: {
  preserveIntent: boolean;
  intentBefore: boolean;
}): boolean {
  return args.preserveIntent ? args.intentBefore : true;
}

/**
 * Element-route (fallback/local) error handling. onError used to zero
 * the position and duration and surface the error immediately, losing
 * the listener's place with no recovery — unlike the native route's
 * bounded strategies. Preserve position/duration always; recover
 * (bounded by the shared recovery window) only when the user still
 * wants playback, otherwise surface the error where they left off.
 */
export function elementErrorOutcome(args: {
  intentPlaying: boolean;
  positionSeconds: number;
  durationSeconds: number;
  catalogueDurationSeconds: number;
}): { action: "recover" | "surface"; positionSeconds: number; durationSeconds: number } {
  const positionSeconds = Math.max(0, Number.isFinite(args.positionSeconds) ? args.positionSeconds : 0);
  const durationSeconds = Math.max(
    0,
    Number.isFinite(args.durationSeconds) && args.durationSeconds > 0
      ? args.durationSeconds
      : Number.isFinite(args.catalogueDurationSeconds)
        ? args.catalogueDurationSeconds
        : 0
  );
  return {
    action: args.intentPlaying ? "recover" : "surface",
    positionSeconds: durationSeconds > 0 ? Math.min(positionSeconds, durationSeconds) : positionSeconds,
    durationSeconds
  };
}
