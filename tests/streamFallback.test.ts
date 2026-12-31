import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { classifyStreamFailure, friendlyStreamError } from "../services/streamError";
import {
  clearFailedStreamSources,
  isStreamSourceFailed,
  isVerifiedAlternateCandidate,
  markStreamSourceFailed
} from "../services/streamRecovery";
import type { MusicTrack } from "../types/music";

test("bot-check failures become a friendly message, not raw client errors", () => {
  const message = friendlyStreamError("Thinking out Loud", [
    "ANDROID_VR: Sign in to confirm you're not a bot",
    "IOS: HTTP 400",
    "VISIONOS: Sign in to confirm you're not a bot",
    "ANDROID_TESTSUITE: This video is not available"
  ]);
  assert.match(message, /bot check/);
  assert.doesNotMatch(message, /ANDROID_VR|VISIONOS|TESTSUITE|HTTP 400/);
});

test("unavailable and network failures map to their own messages", () => {
  assert.match(friendlyStreamError("X", ["ANDROID_TESTSUITE: This video is not available"]), /isn't available/);
  assert.match(friendlyStreamError("X", ["IOS: HTTP 503"]), /connection/);
  assert.match(friendlyStreamError("X", []), /Could not stream/);
});

test("fallback clients include no-POT embedded routes, testsuite last", () => {
  const source = readFileSync(new URL("../services/youtubePlayback.ts", import.meta.url), "utf8");
  const names = [...source.matchAll(/name: "([A-Z_]+)",/g)].map((m) => m[1]);
  assert.ok(names.includes("WEB_EMBEDDED"));
  assert.ok(names.includes("TV_EMBEDDED"));
  assert.ok(names.includes("MWEB"));
  assert.equal(names[names.length - 1], "ANDROID_TESTSUITE");
});

test("age-restricted (18+) failures classify separately from bot checks", () => {
  assert.equal(classifyStreamFailure(["IOS: LOGIN_REQUIRED: Sign in to confirm your age"]), "age-restricted");
  assert.equal(classifyStreamFailure(["NewPipe: AgeRestrictedException: This video is age restricted"]), "age-restricted");
  assert.equal(classifyStreamFailure(["VISIONOS: Sign in to confirm you're not a bot"]), "bot-check");
  assert.match(
    friendlyStreamError("505", ["ANDROID_VR: LOGIN_REQUIRED: Sign in to confirm your age"]),
    /age-restricted \(18\+\)/
  );
});

const track505: MusicTrack = {
  id: "youtube:505original",
  title: "505",
  artist: "Arctic Monkeys",
  artwork: "",
  durationMs: 253_000,
  source: "youtube_music",
  youtubeVideoId: "505original",
  sourceTrackId: "505original"
};

test("alternate uploads must verifiably be the same song", () => {
  const ok = { title: "505", artist: "Arctic Monkeys", durationMs: 254_000 };
  assert.equal(isVerifiedAlternateCandidate(track505, ok), true);
  assert.equal(isVerifiedAlternateCandidate(track505, { ...ok, title: "505 (Official Audio)" }), true);
  assert.equal(isVerifiedAlternateCandidate(track505, { ...ok, title: "505 (Live)" }), false);
  assert.equal(isVerifiedAlternateCandidate(track505, { ...ok, title: "505 Cover" }), false);
  assert.equal(isVerifiedAlternateCandidate(track505, { ...ok, title: "Do I Wanna Know?" }), false);
  assert.equal(isVerifiedAlternateCandidate(track505, { ...ok, artist: "Someone Else" }), false);
  assert.equal(isVerifiedAlternateCandidate(track505, { ...ok, durationMs: 400_000 }), false);
});

test("failed sources are remembered so recovery skips the same blocked upload", () => {
  clearFailedStreamSources();
  assert.equal(isStreamSourceFailed("505original"), false);
  markStreamSourceFailed("505original");
  assert.equal(isStreamSourceFailed("505original"), true);
  markStreamSourceFailed("not-valid");
  assert.equal(isStreamSourceFailed("not-valid"), false);
  clearFailedStreamSources();
  assert.equal(isStreamSourceFailed("505original"), false);
});

test("extraction latency constants stay bounded (no 7s/800ms fixed taxes)", () => {
  const source = readFileSync(new URL("../services/youtubePlayback.ts", import.meta.url), "utf8");
  assert.match(source, /INNERTUBE_PROFILE_TIMEOUT_MS = 5_000/);
  assert.match(source, /NEWPIPE_GRACE_MS = 300/);
  assert.match(source, /MANIFEST_GRACE_MS = 300/);
  assert.doesNotMatch(source, /setTimeout\(\(\) => resolve\(null\), 800\)/);
});
