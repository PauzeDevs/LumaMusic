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
  preparedTrackId: string | null | undefined;
  nextTrackId: string | null | undefined;
  nextStillInQueue: boolean;
}): boolean {
  if (!args.enabled || !args.intentPlaying || !args.isPlaying) return false;
  if (args.sleepTimerMinutes === -1 || args.repeatMode === "one") return false;
  if (!args.preparedTrackId || args.preparedTrackId !== args.nextTrackId || !args.nextStillInQueue) return false;
  if (!Number.isFinite(args.durationSeconds) || args.durationSeconds <= 0) return false;
  const fade = Math.max(1, Math.min(12, args.crossfadeDurationSeconds || 5));
  // A track no longer than twice the fade would start fading almost as soon
  // as it starts, eating the whole intro/outro. Short tracks transition
  // cleanly at their end instead.
  if (args.durationSeconds <= fade * 2) return false;
  const remaining = args.durationSeconds - Math.max(0, args.positionSeconds || 0);
  return remaining > 0 && remaining <= fade;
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
