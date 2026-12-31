import test from "node:test";
import assert from "node:assert/strict";
import {
  earlyEndInfo,
  isCachedNextValid,
  popPlaybackHistory,
  preloadWindowSeconds,
  pushPlaybackHistory,
  resolveNextTrack,
  resolvePreviousTrack,
  shouldPreloadNextTrack,
  shouldStartCrossfade,
  toggleAction
} from "../services/playbackLogic";

type Track = { id: string; playable?: boolean };
const queue = (...ids: string[]): Track[] => ids.map((id) => ({ id }));
const isPlayable = (track: Track) => track.playable !== false;
const first = () => 0;

// --- repeat-one vs manual skips -------------------------------------------

test("manual next/previous ignore repeat-one, automatic advance does not", () => {
  const tracks = queue("a", "b", "c");
  const base = { queue: tracks, isShuffled: false, repeatMode: "one" as const, isPlayable };
  assert.equal(resolveNextTrack({ ...base, currentIndex: 0, manual: true })?.track.id, "b");
  assert.equal(resolveNextTrack({ ...base, currentIndex: 0, manual: false }), null);
  // Manual next on the last track exhausts the queue instead of wrapping.
  assert.equal(resolveNextTrack({ ...base, currentIndex: 2, manual: true }), null);
  assert.equal(resolvePreviousTrack({ queue: tracks, currentIndex: 1, repeatMode: "one", isPlayable })?.track.id, "a");
  assert.equal(resolvePreviousTrack({ queue: tracks, currentIndex: 0, repeatMode: "one", isPlayable }), null);
});

test("repeat-all wraps sequential next and previous", () => {
  const tracks = queue("a", "b", "c");
  assert.equal(
    resolveNextTrack({ queue: tracks, currentIndex: 2, isShuffled: false, repeatMode: "all", manual: true, isPlayable })?.track.id,
    "a"
  );
  assert.equal(resolvePreviousTrack({ queue: tracks, currentIndex: 0, repeatMode: "all", isPlayable })?.track.id, "c");
  assert.equal(
    resolveNextTrack({ queue: tracks, currentIndex: 2, isShuffled: false, repeatMode: "off", manual: false, isPlayable }),
    null
  );
});

test("sequential next skips unplayable tracks", () => {
  const tracks: Track[] = [{ id: "a" }, { id: "b", playable: false }, { id: "c" }];
  assert.equal(
    resolveNextTrack({ queue: tracks, currentIndex: 0, isShuffled: false, repeatMode: "off", manual: true, isPlayable })?.track.id,
    "c"
  );
});

// --- shuffle history --------------------------------------------------------

test("shuffle next avoids current and history until the cycle is exhausted", () => {
  const tracks = queue("a", "b", "c", "d");
  const pick = (historyIds: string[]) => resolveNextTrack({
    queue: tracks, currentIndex: 0, isShuffled: true, repeatMode: "off",
    manual: true, historyIds, isPlayable, random: first
  });
  assert.equal(pick([])?.track.id, "b");
  assert.equal(pick(["b"])?.track.id, "c");
  assert.equal(pick(["b", "c"])?.track.id, "d");
  const exhausted = pick(["b", "c", "d"]);
  assert.equal(exhausted?.resetHistory, true);
  assert.notEqual(exhausted?.track.id, "a"); // never back-to-back repeat
});

test("shuffle with a single playable track only repeats under automatic repeat-all", () => {
  const tracks = queue("a");
  const base = { queue: tracks, currentIndex: 0, isShuffled: true, isPlayable, random: first };
  assert.equal(resolveNextTrack({ ...base, repeatMode: "all", manual: true }), null);
  assert.equal(resolveNextTrack({ ...base, repeatMode: "all", manual: false })?.track.id, "a");
  assert.equal(resolveNextTrack({ ...base, repeatMode: "off", manual: false }), null);
});

test("history push de-duplicates and caps; pop returns the actual previous track", () => {
  let history: string[] = [];
  history = pushPlaybackHistory(history, "a");
  history = pushPlaybackHistory(history, "b");
  history = pushPlaybackHistory(history, "a");
  assert.deepEqual(history, ["b", "a"]);
  assert.deepEqual(pushPlaybackHistory(["a", "b", "c"], "d", 3), ["b", "c", "d"]);

  const tracks = queue("a", "b", "c");
  const popped = popPlaybackHistory({ history: ["a", "b"], queue: tracks, currentTrackId: "c", isPlayable });
  assert.equal(popped.selection?.track.id, "b");
  assert.deepEqual(popped.history, ["a"]);
});

test("history pop discards removed, unplayable and current entries", () => {
  const tracks: Track[] = [{ id: "a" }, { id: "b", playable: false }, { id: "c" }];
  const popped = popPlaybackHistory({
    history: ["a", "gone", "b", "c"], queue: tracks, currentTrackId: "c", isPlayable
  });
  assert.equal(popped.selection?.track.id, "a");
  assert.deepEqual(popped.history, []);
  assert.equal(
    popPlaybackHistory({ history: [], queue: tracks, currentTrackId: "c", isPlayable }).selection,
    null
  );
});

// --- cached next ------------------------------------------------------------

test("cached shuffle next stays valid until removed or it becomes current", () => {
  const tracks = queue("a", "b", "c");
  const base = { queue: tracks, currentIndex: 0, currentTrackId: "a", isShuffled: true, repeatMode: "off" as const, isPlayable };
  assert.equal(isCachedNextValid({ ...base, cachedTrackId: "c" }), true);
  assert.equal(isCachedNextValid({ ...base, cachedTrackId: "a" }), false);
  assert.equal(isCachedNextValid({ ...base, cachedTrackId: "gone" }), false);
  assert.equal(isCachedNextValid({ ...base, cachedTrackId: null }), false);
  // Queue cleared down to the current track invalidates the cache.
  assert.equal(isCachedNextValid({ ...base, queue: queue("a"), cachedTrackId: "c" }), false);
});

test("cached sequential next is invalidated by a reorder or repeat change", () => {
  const base = { currentIndex: 0, currentTrackId: "a", isShuffled: false, isPlayable };
  assert.equal(isCachedNextValid({ ...base, queue: queue("a", "b", "c"), repeatMode: "off", cachedTrackId: "b" }), true);
  assert.equal(isCachedNextValid({ ...base, queue: queue("a", "c", "b"), repeatMode: "off", cachedTrackId: "b" }), false);
  // Wrap-around cache only valid under repeat-all.
  const last = { ...base, currentIndex: 2, currentTrackId: "c", queue: queue("a", "b", "c"), cachedTrackId: "a" };
  assert.equal(isCachedNextValid({ ...last, repeatMode: "all" }), true);
  assert.equal(isCachedNextValid({ ...last, repeatMode: "one" }), false);
  assert.equal(isCachedNextValid({ ...last, repeatMode: "off" }), false);
});

// --- crossfade preload window ------------------------------------------------

test("preload is delayed until near the end and data saver disables it", () => {
  assert.equal(preloadWindowSeconds(5, false), 45);
  assert.equal(preloadWindowSeconds(12, false), 45);
  assert.equal(preloadWindowSeconds(5, true), 15);
  assert.equal(preloadWindowSeconds(12, true), 22);

  const base = {
    enabled: true, intentPlaying: true, isPlaying: true, sleepTimerMinutes: null,
    repeatMode: "off" as const, durationSeconds: 240, crossfadeDurationSeconds: 5,
    dataSaverEnabled: false, hasNextTrack: true
  };
  assert.equal(shouldPreloadNextTrack({ ...base, positionSeconds: 0 }), false);
  assert.equal(shouldPreloadNextTrack({ ...base, positionSeconds: 200 }), true);
  assert.equal(shouldPreloadNextTrack({ ...base, positionSeconds: 200, dataSaverEnabled: true }), false);
  // Data Saver: preparing the incoming deck buffers the whole next song,
  // so no preload at any position.
  assert.equal(shouldPreloadNextTrack({ ...base, positionSeconds: 230, dataSaverEnabled: true }), false);
});

test("preload/crossfade are blocked by sleep end-of-track, repeat-one and withdrawn intent", () => {
  const preload = {
    enabled: true, intentPlaying: true, isPlaying: true, sleepTimerMinutes: null as number | null,
    repeatMode: "off" as const, durationSeconds: 240, positionSeconds: 238,
    crossfadeDurationSeconds: 5, dataSaverEnabled: false, hasNextTrack: true
  };
  assert.equal(shouldPreloadNextTrack({ ...preload, sleepTimerMinutes: -1 }), false);
  assert.equal(shouldPreloadNextTrack({ ...preload, repeatMode: "one" }), false);
  assert.equal(shouldPreloadNextTrack({ ...preload, intentPlaying: false }), false);
  assert.equal(shouldPreloadNextTrack({ ...preload, isPlaying: false }), false);

  const fade = {
    enabled: true, intentPlaying: true, isPlaying: true, sleepTimerMinutes: null as number | null,
    repeatMode: "off" as const, durationSeconds: 240, positionSeconds: 236,
    crossfadeDurationSeconds: 5, preparedTrackId: "b", nextTrackId: "b", nextStillInQueue: true
  };
  assert.equal(shouldStartCrossfade(fade), true);
  assert.equal(shouldStartCrossfade({ ...fade, positionSeconds: 200 }), false);
  assert.equal(shouldStartCrossfade({ ...fade, sleepTimerMinutes: -1 }), false);
  // Next removed from the queue during the fade window: do not start.
  assert.equal(shouldStartCrossfade({ ...fade, nextStillInQueue: false }), false);
  assert.equal(shouldStartCrossfade({ ...fade, nextTrackId: "c" }), false);
});

// --- early end ---------------------------------------------------------------

test("early end: truncated stream is early, wrong catalogue duration is not", () => {
  // 3-minute song ending at 1:50 against both durations: truncated.
  assert.equal(earlyEndInfo({ positionSeconds: 110, catalogueDurationSeconds: 180, streamDurationSeconds: 180 }).isEarlyEnd, true);
  // Catalogue says 4:00, real stream is 3:00 and reached its end: finished,
  // must not replay the tail and stall.
  assert.equal(earlyEndInfo({ positionSeconds: 180, catalogueDurationSeconds: 240, streamDurationSeconds: 180 }).isEarlyEnd, false);
  // No stream duration known: fall back to the catalogue.
  assert.equal(earlyEndInfo({ positionSeconds: 110, catalogueDurationSeconds: 180, streamDurationSeconds: 0 }).isEarlyEnd, true);
  assert.equal(earlyEndInfo({ positionSeconds: 179, catalogueDurationSeconds: 180, streamDurationSeconds: 0 }).isEarlyEnd, false);
  assert.equal(earlyEndInfo({ positionSeconds: 0, catalogueDurationSeconds: 0, streamDurationSeconds: 0 }).isEarlyEnd, false);
});

// --- toggle intent -------------------------------------------------------------

test("toggle keys off intent so buffering can pause and double-tap toggles twice", () => {
  assert.equal(toggleAction({ intentPlaying: true, hasError: false, sourceReady: true }), "pause");
  assert.equal(toggleAction({ intentPlaying: true, hasError: false, sourceReady: false }), "pause");
  assert.equal(toggleAction({ intentPlaying: false, hasError: false, sourceReady: true }), "play");
  assert.equal(toggleAction({ intentPlaying: false, hasError: true, sourceReady: true }), "retry");
  assert.equal(toggleAction({ intentPlaying: false, hasError: false, sourceReady: false }), "retry");
});
