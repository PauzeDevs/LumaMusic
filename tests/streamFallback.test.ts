import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { friendlyStreamError } from "../services/streamError";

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
