import assert from "node:assert/strict";
import test from "node:test";
import {
  automixLevels,
  automixTransition,
  automixTriggerDurationSeconds,
  bassSwapAt,
  keyCompatibility,
  planTransitionWithRules,
  tempoStretchAt,
  tempoStretchFor,
  validateTransitionPlan
} from "../services/automix";
import {
  mergeMeasuredTrackAudioFeatures,
  sanitizeTrackAudioFeaturesCatalogue,
  trackAudioFeatureKeys
} from "../services/trackAudioFeatures";
import { shouldStartCrossfade } from "../services/playbackLogic";
import { parseAiPlanJson, planTransition } from "../services/automixAi";
import {
  autoplaySimilarity,
  detectLanguageHint,
  rankAutoplayCandidates,
  shouldRefillAutoplay
} from "../services/autoplay";
import {
  clearPrefetchQueue,
  prefetchQueueState,
  prefetchTrackStream,
  setPrefetchResolverForTests
} from "../services/streamPrefetch";
import type { MusicTrack } from "../types/music";

const track = (id: string, title: string, artist: string, extra: Partial<MusicTrack> = {}): MusicTrack => ({
  id, title, artist, artwork: "", durationMs: 200_000, source: "youtube_music", ...extra
});

test("rule planner beatmatches close tempos and aligns to beat", () => {
  const plan = planTransitionWithRules({
    outgoing: { bpm: 100, musicalKey: "A minor", energy: 0.8, durationSeconds: 200 },
    incoming: { bpm: 104, musicalKey: "C major", energy: 0.75, durationSeconds: 210 },
    preferredDurationSeconds: 8
  });
  assert.ok(Math.abs(plan.tempoStretchRatio - 100 / 104) < 0.001);
  assert.equal(plan.beatAlign, true);
  assert.ok(plan.durationSeconds >= 8 && plan.durationSeconds <= 12);
  assert.ok(plan.bassSwapDb > 0);
  assert.equal(plan.source, "rules");
});

test("rule planner honest fallback when tempo unknown", () => {
  const plan = planTransitionWithRules({
    outgoing: { durationSeconds: 200 },
    incoming: { durationSeconds: 200 }
  });
  assert.equal(plan.tempoStretchRatio, 1);
  assert.equal(plan.beatAlign, false);
  assert.match(plan.rationale, /tempo unknown/i);
});

test("tempo stretch folds half/double time and refuses extreme stretch", () => {
  assert.equal(tempoStretchFor(140, 70), 1);
  assert.equal(tempoStretchFor(100, 130), 1);
  assert.ok(Math.abs(tempoStretchFor(99, 102) - 99 / 102) < 0.001);
});

test("AI plan validation clamps hostile output into safe envelope", () => {
  const plan = validateTransitionPlan(
    {
      incomingStartOffsetSeconds: 9999,
      durationSeconds: 120,
      tempoStretchRatio: 3,
      curve: "evil",
      bassSwapDb: 60,
      beatAlign: "yes",
      source: "ai",
      rationale: "x".repeat(500)
    },
    { outgoing: { bpm: 100 }, incoming: { durationSeconds: 180 } }
  );
  assert.ok(plan.incomingStartOffsetSeconds <= 30);
  assert.equal(plan.durationSeconds, 12);
  assert.equal(plan.tempoStretchRatio, 1.08);
  assert.equal(plan.curve, "equalPower");
  assert.equal(plan.bassSwapDb, 12);
  assert.equal(plan.beatAlign, true);
  assert.ok(plan.rationale.length <= 120);
});

test("curves, tempo ramp and bass swap are deterministic", () => {
  const mid = automixLevels("equalPower", 0.5);
  assert.ok(Math.abs(mid.outgoing - mid.incoming) < 0.001);
  assert.deepEqual(automixLevels("linear", 0.25), { outgoing: 0.75, incoming: 0.25 });
  const plan = planTransitionWithRules({
    outgoing: { bpm: 100, durationSeconds: 200 },
    incoming: { bpm: 105, durationSeconds: 200 }
  });
  assert.ok(Math.abs(tempoStretchAt(plan, 1) - 1) < 0.001);
  assert.equal(bassSwapAt(plan, 0).outgoingDb, 0);
  assert.ok(bassSwapAt(plan, 0).incomingDb < 0);
  assert.ok(bassSwapAt(plan, 1).outgoingDb < 0);
  assert.equal(bassSwapAt(plan, 1).incomingDb, 0);
});

test("state machine: pause holds, next/seek cancel, complete promotes", () => {
  assert.equal(automixTransition("preloaded", "startRequested"), "aligning");
  assert.equal(automixTransition("aligning", "beatReached"), "mixing");
  assert.equal(automixTransition("mixing", "pause"), "mixing");
  assert.equal(automixTransition("mixing", "next"), "cancelled");
  assert.equal(automixTransition("mixing", "seek"), "cancelled");
  assert.equal(automixTransition("mixing", "progressComplete"), "promoted");
});

test("key compatibility uses Camelot adjacency", () => {
  assert.equal(keyCompatibility("A minor", "C major"), 1);
  assert.ok((keyCompatibility("A minor", "E minor") ?? 0) >= 0.85);
  assert.equal(keyCompatibility(null, "C major"), null);
});

test("AI planner: no key / failure / bad JSON fall back to rules; valid AI plan clamped", async () => {
  const base = {
    outgoing: { bpm: 100, durationSeconds: 200 },
    incoming: { bpm: 104, durationSeconds: 200 },
    aiEnabled: true
  };
  const noKey = await planTransition({ ...base, getApiKey: async () => null });
  assert.equal(noKey.source, "rules");

  const failed = await planTransition({
    ...base,
    getApiKey: async () => "sk-or-test",
    fetchImpl: (async () => { throw new Error("network"); }) as typeof fetch
  });
  assert.equal(failed.source, "rules");

  const ai = await planTransition({
    ...base,
    getApiKey: async () => "sk-or-test",
    fetchImpl: (async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "```json\n{\"durationSeconds\":99,\"tempoStretchRatio\":2,\"curve\":\"smooth\",\"bassSwapDb\":8,\"beatAlign\":true,\"incomingStartOffsetSeconds\":4,\"rationale\":\"blend\"}\n```" } }]
      })
    })) as unknown as typeof fetch
  });
  assert.equal(ai.source, "ai");
  assert.equal(ai.durationSeconds, 12);
  // Tempo math is deterministic: with both BPMs measured the stretch is
  // the beatmatch ratio, not whatever the AI guessed (it asked for 2x).
  assert.ok(Math.abs(ai.tempoStretchRatio - 100 / 104) < 0.001);
  assert.notEqual(ai.tempoStretchRatio, 1);
  assert.equal(ai.beatAlign, true);
  assert.equal(ai.curve, "smooth");
  assert.equal(parseAiPlanJson("no json"), null);
});

test("measured BPM/energy catalogue: sanitize, merge, aliases, no invented key", () => {
  const catalogue = sanitizeTrackAudioFeaturesCatalogue({
    a: { bpm: 99, energy: 0.8, updatedAt: 2 },
    b: { bpm: 9999, energy: 4, musicalKey: "not a key", updatedAt: 3 },
    c: { musicalKey: "A minor", updatedAt: 1 },
    d: "junk"
  });
  assert.deepEqual(catalogue.a, { bpm: 99, energy: 0.8, updatedAt: 2 });
  assert.equal(catalogue.b.bpm, undefined);
  assert.equal(catalogue.b.energy, 1);
  assert.equal(catalogue.b.musicalKey, undefined);
  assert.equal(catalogue.c.musicalKey, "A minor");
  assert.equal(catalogue.d, undefined);

  // First measurement populates; a near-identical re-measurement is a
  // no-op so native state ticks do not rewrite storage.
  const first = mergeMeasuredTrackAudioFeatures(null, { bpm: 104, energy: 0.7 }, 100);
  assert.deepEqual(first, { bpm: 104, energy: 0.7, updatedAt: 100 });
  assert.equal(mergeMeasuredTrackAudioFeatures(first, { bpm: 104.4, energy: 0.71 }, 200), null);
  const updated = mergeMeasuredTrackAudioFeatures(first, { bpm: 106 }, 300);
  assert.equal(updated?.bpm, 106);
  assert.equal(updated?.energy, 0.7);
  assert.equal(mergeMeasuredTrackAudioFeatures(null, { bpm: null, energy: null }, 1), null);

  assert.deepEqual(
    trackAudioFeatureKeys({ id: "youtube:abc", youtubeVideoId: "abc", sourceTrackId: "youtube:abc" }),
    ["youtube:abc", "abc"]
  );

  // A catalogued incoming BPM is enough for the planner to beatmatch.
  const plan = planTransitionWithRules({
    outgoing: { bpm: 100, energy: 0.8, durationSeconds: 200 },
    incoming: { bpm: catalogue.a.bpm, energy: catalogue.a.energy, durationSeconds: 200 }
  });
  assert.ok(Math.abs(plan.tempoStretchRatio - 100 / 99) < 0.001);
  assert.notEqual(plan.tempoStretchRatio, 1);
});

test("trigger uses plan duration plus beat allowance, not the preference", () => {
  const plan = planTransitionWithRules({
    outgoing: { bpm: 100, musicalKey: "A minor", energy: 0.8, durationSeconds: 200 },
    incoming: { bpm: 104, musicalKey: "C major", energy: 0.75, durationSeconds: 210 },
    preferredDurationSeconds: 8
  });
  assert.equal(plan.durationSeconds, 10); // compatible blend earns +2s
  const trigger = automixTriggerDurationSeconds(plan, 100);
  assert.ok(Math.abs(trigger - 10.6) < 0.001);
  const base = {
    enabled: true, intentPlaying: true, isPlaying: true,
    sleepTimerMinutes: null, repeatMode: "off" as const,
    durationSeconds: 200, preparedTrackId: "next", nextTrackId: "next",
    nextStillInQueue: true
  };
  // At 10.6s remaining the fade starts; at the old 8s preference it
  // would have started 2.6s late and been truncated by the track ending.
  assert.equal(shouldStartCrossfade({ ...base, positionSeconds: 189.4, crossfadeDurationSeconds: trigger }), true);
  assert.equal(shouldStartCrossfade({ ...base, positionSeconds: 189.4, crossfadeDurationSeconds: 8 }), false);
  // No tempo = no beat allowance.
  assert.equal(automixTriggerDurationSeconds({ durationSeconds: 8, beatAlign: false }, null), 8);
});

test("autoplay similarity ranks same artist/genre/language/BPM highest", () => {
  const seed = { track: track("s", "Pull Up", "Cheema Y", { genre: "Punjabi hip-hop" }), bpm: 99 };
  const similar = track("a", "Ranjha", "Cheema Y", { genre: "Punjabi hip-hop", bpm: 100 });
  const different = track("b", "Slow Ballad", "Other Artist", { genre: "Country", bpm: 70 });
  assert.ok(
    autoplaySimilarity({ seed, candidate: similar }) >
    autoplaySimilarity({ seed, candidate: different })
  );
  assert.equal(detectLanguageHint(track("x", "ਪੰਜਾਬੀ ਗਾਣਾ", "Artist")), "punjabi");
});

test("autoplay ranking dedupes queue/recent/same-song and mixes discovery", () => {
  const seed = { track: track("s", "Seed", "Cheema Y", { genre: "Punjabi" }) };
  const candidates = [
    track("1", "One", "Cheema Y", { genre: "Punjabi" }),
    track("2", "Two", "Cheema Y", { genre: "Punjabi" }),
    track("3", "Three", "Gur Sidhu", { genre: "Punjabi" }),
    track("4", "Four", "New Artist", { genre: "Punjabi" }),
    track("5", "One", "Cheema Y", { genre: "Punjabi" }), // same song, other upload
    track("6", "Queued", "Cheema Y", { genre: "Punjabi" }),
    track("7", "Recent", "Cheema Y", { genre: "Punjabi" })
  ];
  const ranked = rankAutoplayCandidates({
    seed, candidates, queueIds: ["6"], recentIds: ["7"], limit: 10
  });
  const ids = ranked.map((item) => item.id);
  assert.ok(!ids.includes("5") && !ids.includes("6") && !ids.includes("7"));
  assert.ok(ids.includes("3") || ids.includes("4"), "discovery artist included");
  assert.equal(new Set(ids).size, ids.length);
});

test("autoplay refill decision respects toggle/repeat/fetching", () => {
  const base = { enabled: true, intentPlaying: true, repeatMode: "off" as const, queueLength: 5, currentIndex: 3, fetching: false };
  assert.equal(shouldRefillAutoplay(base), true);
  assert.equal(shouldRefillAutoplay({ ...base, enabled: false }), false);
  assert.equal(shouldRefillAutoplay({ ...base, repeatMode: "all" }), false);
  assert.equal(shouldRefillAutoplay({ ...base, fetching: true }), false);
  assert.equal(shouldRefillAutoplay({ ...base, currentIndex: 0 }), false);
});

test("prefetch queue bounds concurrency, dedupes, skips local", async () => {
  clearPrefetchQueue();
  let release: (() => void) | undefined;
  const started: string[] = [];
  setPrefetchResolverForTests((item) => {
    started.push(item.id);
    return new Promise((resolve) => { release = () => resolve(null); });
  });
  try {
    assert.equal(prefetchTrackStream(track("l", "Local", "A", { source: "local" })), false);
    assert.equal(prefetchTrackStream(track("a", "A", "A")), true);
    assert.equal(prefetchTrackStream(track("a", "A", "A")), false);
    prefetchTrackStream(track("b", "B", "B"));
    prefetchTrackStream(track("c", "C", "C"));
    assert.equal(prefetchQueueState().running, 2);
    assert.equal(prefetchQueueState().queued, 1);
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(started.length >= 2);
  } finally {
    setPrefetchResolverForTests(null);
    clearPrefetchQueue();
  }
});
