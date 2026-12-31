import test from "node:test";
import assert from "node:assert/strict";
import {
  consumePendingSeek,
  crossfadeNextSelection,
  emptyRecoveryWindow,
  noteHealthyPlayback,
  noteUnhealthyPlayback,
  resolveNextTrack,
  shouldStartCrossfade,
  spendRecoveryAttempt,
  RECOVERY_SUSTAINED_HEALTHY_MS,
  RECOVERY_WINDOW_MS
} from "../services/playbackLogic";
import { buildMediaCatalog, mediaCatalogFingerprint, CATALOG_CAPS } from "../services/mediaCatalog";
import { childAbort, createDeadline, ResolveDeadlineError, withDeadline } from "../services/resolveDeadline";
import { sanitizeVolume, usePlayerStore } from "../store/player";
import type { MusicTrack } from "../types/music";

// --- #12 crossfade must not skip local tracks ------------------------------

type QTrack = { id: string; local?: boolean };
const isPlayableQ = () => true;
const isExternalQ = (track: QTrack) => !track.local;

test("#12 sequential true next is the local track; crossfade declines instead of skipping it", () => {
  const queue: QTrack[] = [{ id: "a" }, { id: "local1", local: true }, { id: "b" }];
  const next = resolveNextTrack({
    queue, currentIndex: 0, isShuffled: false, repeatMode: "off", manual: false, isPlayable: isPlayableQ
  });
  assert.equal(next?.track.id, "local1");
  // Crossfade gets nothing (no preload), it does not jump to "b".
  assert.equal(crossfadeNextSelection(next, isExternalQ), null);
  // Manual Next uses the same true next, so it lands on the local track.
  const manual = resolveNextTrack({
    queue, currentIndex: 0, isShuffled: false, repeatMode: "off", manual: true, isPlayable: isPlayableQ
  });
  assert.equal(manual?.track.id, "local1");
});

test("#12 shuffle can land on a local track after an external one", () => {
  const queue: QTrack[] = [{ id: "a" }, { id: "local1", local: true }, { id: "b" }];
  const next = resolveNextTrack({
    queue, currentIndex: 0, isShuffled: true, repeatMode: "off", manual: false,
    historyIds: ["b"], isPlayable: isPlayableQ, random: () => 0
  });
  assert.equal(next?.track.id, "local1");
  assert.equal(crossfadeNextSelection(next, isExternalQ), null);
  const externalNext = resolveNextTrack({
    queue, currentIndex: 1, isShuffled: false, repeatMode: "off", manual: false, isPlayable: isPlayableQ
  });
  assert.equal(crossfadeNextSelection(externalNext, isExternalQ)?.track.id, "b");
});

// --- #13 crossfade timing scales with playback rate ------------------------

const crossfadeBase = {
  enabled: true, intentPlaying: true, isPlaying: true, sleepTimerMinutes: null,
  repeatMode: "off" as const, durationSeconds: 200, crossfadeDurationSeconds: 5,
  preparedTrackId: "b", nextTrackId: "b", nextStillInQueue: true
};

test("#13 crossfade start remaining-media-seconds scale with rate", () => {
  // 1x: start at 5 media-seconds remaining.
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 195, playbackRate: 1 }), true);
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 194, playbackRate: 1 }), false);
  // 0.5x: 5s real-time fade consumes 2.5 media-seconds; starting at 5 left cut the tail.
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 195, playbackRate: 0.5 }), false);
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 197.5, playbackRate: 0.5 }), true);
  // 2x: needs 10 media-seconds; starting at 5 left snapped the fade.
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 190, playbackRate: 2 }), true);
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 189, playbackRate: 2 }), false);
  // Missing/invalid rate defaults to 1x.
  assert.equal(shouldStartCrossfade({ ...crossfadeBase, positionSeconds: 195 }), true);
});

// --- #18 recovery budget ----------------------------------------------------

test("#18 play-1s-then-error cannot loop recovery forever", () => {
  let window = emptyRecoveryWindow("t");
  let now = 0;
  for (let cycle = 0; cycle < 10; cycle += 1) {
    // 1s of healthy ticks, then error.
    for (let tick = 0; tick <= 4; tick += 1) {
      window = noteHealthyPlayback(window, "t", now + tick * 250);
    }
    now += 1_000;
    window = noteUnhealthyPlayback(window, "t");
    const spent = spendRecoveryAttempt(window, "t", now);
    if (cycle < 2) {
      assert.ok(spent, `attempt ${cycle + 1} should be allowed`);
      window = spent.window;
    } else {
      assert.equal(spent, null, "budget exhausted: error surfaces instead of looping");
    }
    now += 1_000;
  }
});

test("#18 sustained healthy playback refills the budget; a long quiet window too", () => {
  let window = emptyRecoveryWindow("t");
  window = spendRecoveryAttempt(window, "t", 0)!.window;
  window = spendRecoveryAttempt(window, "t", 1_000)!.window;
  assert.equal(spendRecoveryAttempt(window, "t", 2_000), null);
  // 30s of continuous healthy ticks refills.
  for (let t = 2_000; t <= 2_000 + RECOVERY_SUSTAINED_HEALTHY_MS; t += 250) {
    window = noteHealthyPlayback(window, "t", t);
  }
  assert.equal(window.attempts, 0);
  assert.ok(spendRecoveryAttempt(window, "t", 40_000));
  // A gap breaks the streak.
  let gapped = emptyRecoveryWindow("t");
  gapped = spendRecoveryAttempt(gapped, "t", 0)!.window;
  gapped = noteHealthyPlayback(gapped, "t", 1_000);
  gapped = noteHealthyPlayback(gapped, "t", 1_000 + RECOVERY_SUSTAINED_HEALTHY_MS + 5_000);
  assert.equal(gapped.attempts, 1);
  // Quiet window expiry refills even without healthy playback.
  let quiet = emptyRecoveryWindow("t");
  quiet = spendRecoveryAttempt(quiet, "t", 0)!.window;
  quiet = spendRecoveryAttempt(quiet, "t", 1_000)!.window;
  assert.ok(spendRecoveryAttempt(quiet, "t", 1_000 + RECOVERY_WINDOW_MS));
  // A different track gets its own budget.
  assert.ok(spendRecoveryAttempt(quiet, "other", 2_000));
});

// --- #19 pending seek --------------------------------------------------------

test("#19 seek during resolution is consumed as the start position", () => {
  assert.deepEqual(
    consumePendingSeek({ trackId: "a", seconds: 83 }, "a", undefined),
    { startSeconds: 83, pending: null }
  );
  assert.deepEqual(consumePendingSeek(null, "a", 12), { startSeconds: 12, pending: null });
  // Stale seek for another track is dropped, never applied later.
  assert.deepEqual(
    consumePendingSeek({ trackId: "old", seconds: 83 }, "a", undefined),
    { startSeconds: 0, pending: null }
  );
});

// --- #21 volume store --------------------------------------------------------

test("#21 volume is stored, clamped, and survives slider remount reads", () => {
  assert.equal(sanitizeVolume(0.3), 0.3);
  assert.equal(sanitizeVolume(2), 1);
  assert.equal(sanitizeVolume(-1), 0);
  assert.equal(sanitizeVolume(Number.NaN), undefined);
  usePlayerStore.getState().setVolume(0.3);
  assert.equal(usePlayerStore.getState().volume, 0.3);
  usePlayerStore.getState().setVolume(Number.POSITIVE_INFINITY);
  assert.equal(usePlayerStore.getState().volume, 0.3);
  usePlayerStore.getState().setVolume(1);
});

// --- #22 resolve deadline -----------------------------------------------------

test("#22 deadline aborts losers and withDeadline rejects", async () => {
  const deadline = createDeadline(20);
  await assert.rejects(withDeadline(new Promise(() => undefined), deadline.signal), ResolveDeadlineError);
  assert.equal(deadline.signal.aborted, true);

  const parent = createDeadline(60_000);
  const child = childAbort(parent.signal);
  child.abort(); // loser cancellation
  assert.equal(child.signal.aborted, true);
  assert.equal(parent.signal.aborted, false);
  parent.abort();
  const child2 = childAbort(parent.signal);
  assert.equal(child2.signal.aborted, true);
  child.dispose();
  child2.dispose();

  const fast = createDeadline(60_000);
  assert.equal(await withDeadline(Promise.resolve(7), fast.signal), 7);
  fast.cancel();
  assert.equal(fast.signal.aborted, false);
});

// --- #23 media catalog --------------------------------------------------------

const track = (id: string, overrides: Partial<MusicTrack> = {}): MusicTrack => ({
  id, title: `Song ${id}`, artist: "Artist", artwork: "", durationMs: 180_000,
  source: "youtube_music", youtubeVideoId: id, ...overrides
} as MusicTrack);

const catalogArgs = (overrides: Partial<Parameters<typeof buildMediaCatalog>[0]> = {}) => ({
  likedTracks: [], recentTracks: [], localTracks: [], playlists: [],
  isPlayable: () => true,
  isLocal: (t: MusicTrack) => t.source === "local",
  resolveLocalUri: (t: MusicTrack) => `file:///music/${t.id}`,
  resolveCoverUri: (uri: string) => uri,
  ...overrides
});

test("#23 catalog dedupes per section and fingerprints real changes only", () => {
  const a = buildMediaCatalog(catalogArgs({
    likedTracks: [track("1"), track("1"), track("2")],
    recentTracks: [track("2"), track("1")]
  }));
  assert.deepEqual(a.likedTracks.map((t) => t.id), ["1", "2"]);
  const same = buildMediaCatalog(catalogArgs({
    likedTracks: [track("1"), track("2")],
    recentTracks: [track("2"), track("1")]
  }));
  assert.equal(mediaCatalogFingerprint(a), mediaCatalogFingerprint(same));
  const recentMoved = buildMediaCatalog(catalogArgs({
    likedTracks: [track("1"), track("2")],
    recentTracks: [track("1"), track("2")]
  }));
  assert.notEqual(mediaCatalogFingerprint(a), mediaCatalogFingerprint(recentMoved));
  const retitled = buildMediaCatalog(catalogArgs({
    likedTracks: [track("1", { title: "New title" }), track("2")],
    recentTracks: [track("2"), track("1")]
  }));
  assert.notEqual(mediaCatalogFingerprint(a), mediaCatalogFingerprint(retitled));
});

test("#23 catalog total cap trims playlist entries, never liked/local", () => {
  const many = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => track(`${prefix}${i}`));
  const catalog = buildMediaCatalog(catalogArgs({
    likedTracks: many("liked", CATALOG_CAPS.likedTracks),
    localTracks: many("local", CATALOG_CAPS.localTracks)
      .map((t) => ({ ...t, source: "local" as const, localUri: `music/${t.id}` })),
    playlists: Array.from({ length: 20 }, (_, i) => ({
      id: `p${i}`, name: `Playlist ${i}`, tracks: many(`p${i}-`, CATALOG_CAPS.tracksPerPlaylist)
    }))
  }));
  assert.equal(catalog.likedTracks.length, CATALOG_CAPS.likedTracks);
  assert.equal(catalog.localTracks.length, CATALOG_CAPS.localTracks);
  const total = catalog.likedTracks.length + catalog.recentTracks.length +
    catalog.localTracks.length +
    catalog.playlists.reduce((sum, playlist) => sum + playlist.tracks.length, 0);
  assert.ok(total <= CATALOG_CAPS.totalEntries, `total ${total} within cap`);
  assert.equal(catalog.playlists.length, 20);
});
