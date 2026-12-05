import test from "node:test";
import assert from "node:assert/strict";
import { getLyricSeekPosition } from "../services/lyrics";

test("lyric seeking applies the saved positive sync offset", () => {
  assert.equal(getLyricSeekPosition(42.5, 750), 43.25);
});

test("lyric seeking applies the saved negative sync offset", () => {
  assert.equal(getLyricSeekPosition(42.5, -500), 42);
});

test("lyric seeking clamps positions before the start of a track", () => {
  assert.equal(getLyricSeekPosition(0.1, -500), 0);
});

test("untimed or invalid lyric lines are not seekable", () => {
  assert.equal(getLyricSeekPosition(null, 0), null);
  assert.equal(getLyricSeekPosition(Number.NaN, 0), null);
});

test("invalid offsets safely fall back to zero", () => {
  assert.equal(getLyricSeekPosition(12, Number.NaN), 12);
});
