import test from "node:test";
import assert from "node:assert/strict";
import { getLyricSeekPosition, parseLrc } from "../services/lyrics";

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


test("parses enhanced LRC word timestamps for karaoke highlighting", () => {
  const [line] = parseLrc("[00:01.00]<00:01.00>Hello <00:01.50>world");
  assert.equal(line.time, 1);
  assert.equal(line.text, "Hello world");
  assert.deepEqual(line.words, [
    { time: 1, text: "Hello " },
    { time: 1.5, text: "world" }
  ]);
});

test("applies LRC offset metadata to line and word timestamps", () => {
  const [line] = parseLrc("[offset:+500]\n[00:02.00]<00:02.00>Timed <00:02.50>words");
  assert.equal(line.time, 2.5);
  assert.deepEqual(line.words, [
    { time: 2.5, text: "Timed " },
    { time: 3, text: "words" }
  ]);
});

test("expands multi-timestamp LRC rows into separately seekable lines", () => {
  const lines = parseLrc("[00:01.00][00:03.25]Repeated chorus");
  assert.deepEqual(lines, [
    { time: 1, text: "Repeated chorus" },
    { time: 3.25, text: "Repeated chorus" }
  ]);
});
