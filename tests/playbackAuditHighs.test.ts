import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  advanceWhileRefilling,
  canAttemptCrossfadePreload,
  crossfadePreloadKey,
  elementErrorOutcome,
  emptyRecoveryWindow,
  isCrossfadeInFlight,
  noteCrossfadePreloadFailure,
  spendRecoveryAttempt,
  trackChangeIntent,
  CROSSFADE_PRELOAD_BACKOFF_MS,
  CROSSFADE_PRELOAD_MAX_FAILURES
} from "../services/playbackLogic";

const provider = readFileSync(new URL("../providers/AudioPlayerProvider.tsx", import.meta.url), "utf8");
const serviceKt = readFileSync(
  new URL("../modules/luma-audio-engine/android/src/main/java/dev/pauze/lumamusic/audio/LumaMediaLibraryService.kt", import.meta.url),
  "utf8"
);
const moduleKt = readFileSync(
  new URL("../modules/luma-audio-engine/android/src/main/java/dev/pauze/lumamusic/audio/LumaAudioEngineModule.kt", import.meta.url),
  "utf8"
);

// --- #6 autoplay refill must not swallow Next / stall at queue end --------

test("#6 Next with a real selection proceeds even while a refill is loading", () => {
  assert.equal(advanceWhileRefilling({ fetchingAutoplay: true, hasSelection: true }), "proceed");
});

test("#6 exhausted queue during refill defers to a pending advance", () => {
  assert.equal(advanceWhileRefilling({ fetchingAutoplay: true, hasSelection: false }), "defer");
  assert.equal(advanceWhileRefilling({ fetchingAutoplay: false, hasSelection: false }), "proceed");
  // Provider remembers and runs the pending advance when the fetch lands,
  // and an explicit selection drops it.
  assert.match(provider, /pendingAdvance\.current = \{ manual, explicitSelectionCount/);
  assert.match(provider, /advanceNext\(pending\.manual\)/);
  assert.doesNotMatch(provider, /if \(fetchingAutoplayQueue\.current\) return;/);
});

// --- #8 crossfade preload failure budget ----------------------------------

test("#8 preload failures are capped at 2 attempts, >=10s apart", () => {
  const key = crossfadePreloadKey("a", "b");
  assert.equal(CROSSFADE_PRELOAD_MAX_FAILURES, 2);
  assert.ok(CROSSFADE_PRELOAD_BACKOFF_MS >= 10_000);
  assert.equal(canAttemptCrossfadePreload(null, key, 0), true);
  const first = noteCrossfadePreloadFailure(null, key, 1_000);
  // The old code retried on the next 250ms status tick.
  assert.equal(canAttemptCrossfadePreload(first, key, 1_250), false);
  assert.equal(canAttemptCrossfadePreload(first, key, 1_000 + CROSSFADE_PRELOAD_BACKOFF_MS - 1), false);
  assert.equal(canAttemptCrossfadePreload(first, key, 1_000 + CROSSFADE_PRELOAD_BACKOFF_MS), true);
  const second = noteCrossfadePreloadFailure(first, key, 20_000);
  assert.equal(second.failures, 2);
  // Budget spent: no third extraction for this transition, ever.
  assert.equal(canAttemptCrossfadePreload(second, key, 10_000_000), false);
  // A different transition is unaffected.
  assert.equal(canAttemptCrossfadePreload(second, crossfadePreloadKey("b", "c"), 20_000), true);
  assert.match(provider, /canAttemptCrossfadePreload\(/);
  assert.match(provider, /noteCrossfadePreloadFailure\(/);
});

// --- #9 seek/previous during Automix act on the incoming track ------------

test("#9 only a started fade counts as in flight", () => {
  const base = { displayTrackId: "b", currentTrackId: "a", triggeredForTrackId: "a", preloadStarting: true };
  assert.equal(isCrossfadeInFlight(base), true);
  // Merely prepared preload: UI still on outgoing, seek cancels + acts there.
  assert.equal(isCrossfadeInFlight({ ...base, displayTrackId: null, triggeredForTrackId: null, preloadStarting: false }), false);
  assert.equal(isCrossfadeInFlight({ ...base, displayTrackId: "a" }), false);
  assert.equal(isCrossfadeInFlight({ ...base, triggeredForTrackId: null, preloadStarting: false }), false);
});

test("#9 seek and previous promote the fade before acting", () => {
  assert.match(provider, /await promoteFadeIfInFlight\(\);\n      const state = usePlayerStore\.getState\(\);/);
  assert.match(provider, /await promoteFadeIfInFlight\(\)\) \{[\s\S]*?await seekNativeAudio\(target\)/);
  assert.match(moduleKt, /AsyncFunction\("promoteCrossfade"\)/);
  assert.match(moduleKt, /if \(crossfadeActive && incomingPlayer != null\) promoteIncomingPlayer\(\)/);
});

// --- #10 foreground-service re-promotion ----------------------------------

test("#10 service promotes on every start command and resets on destroy", () => {
  const onStart = serviceKt.slice(serviceKt.indexOf("override fun onStartCommand"), serviceKt.indexOf("private fun promoteToForeground"));
  assert.match(onStart, /foregroundPromoted = promoteToForeground\(\)/);
  assert.doesNotMatch(onStart, /if \(!foregroundPromoted\) \{\s*foregroundPromoted = promoteToForeground/);
  assert.match(serviceKt, /override fun onDestroy\(\) \{\s*foregroundPromoted = false/);
});

test("#10 module re-starts the service on load and never assumes a prior start", () => {
  assert.doesNotMatch(moduleKt, /foregroundPlaybackStarted/);
  const load = moduleKt.slice(moduleKt.indexOf('AsyncFunction("load")'), moduleKt.indexOf('AsyncFunction("prepareNext")'));
  assert.match(load, /if \(autoPlay \?: true\) startMediaLibraryService\(\)/);
  const start = moduleKt.slice(moduleKt.indexOf("private fun startMediaLibraryService()"));
  assert.doesNotMatch(start.slice(0, 600), /return\s*\n\s*val context/);
});

// --- #11 Next/Previous while paused preserve intent ------------------------

test("#11 queue navigation preserves intent; tapping a track plays", () => {
  assert.equal(trackChangeIntent({ preserveIntent: true, intentBefore: false }), false);
  assert.equal(trackChangeIntent({ preserveIntent: true, intentBefore: true }), true);
  assert.equal(trackChangeIntent({ preserveIntent: false, intentBefore: false }), true);
  // Next/Previous pass preserveIntent through playTrackSafely.
  assert.match(provider, /playTrackSafely\(selection\.track, state\.queue, selection\.index, undefined, false, false, false, true\)/);
  // Paused external navigation lands paused without extracting a stream.
  assert.match(provider, /Paused queue navigation: land on the track paused/);
});

// --- #12 fallback/local onError preserves position, bounded recovery ------

test("#12 element error preserves position and duration", () => {
  assert.deepEqual(
    elementErrorOutcome({ intentPlaying: true, positionSeconds: 83, durationSeconds: 200, catalogueDurationSeconds: 210 }),
    { action: "recover", positionSeconds: 83, durationSeconds: 200 }
  );
  assert.deepEqual(
    elementErrorOutcome({ intentPlaying: false, positionSeconds: 83, durationSeconds: 0, catalogueDurationSeconds: 210 }),
    { action: "surface", positionSeconds: 83, durationSeconds: 210 }
  );
  // Position is clamped, never zeroed by a bogus duration.
  assert.equal(
    elementErrorOutcome({ intentPlaying: true, positionSeconds: 250, durationSeconds: 200, catalogueDurationSeconds: 200 }).positionSeconds,
    200
  );
  assert.doesNotMatch(provider, /playbackPosition: 0, playbackDuration: 0, playbackError: error\.message/);
});

test("#12 element recovery is bounded by the shared recovery window", () => {
  let window = emptyRecoveryWindow("t");
  const first = spendRecoveryAttempt(window, "t", 0);
  assert.ok(first);
  window = first.window;
  const second = spendRecoveryAttempt(window, "t", 1_000);
  assert.ok(second);
  assert.equal(second.attempt, 2);
  assert.equal(spendRecoveryAttempt(second.window, "t", 2_000), null);
  // Provider routes element errors through that budget at the preserved
  // position, with a verified alternate on the second external attempt.
  assert.match(provider, /outcome\.positionSeconds, isExternalTrack\(track\), false, preferAlternate/);
});
