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

import { preferSyncedLyrics, stableActiveLyricIndex, type LyricsState } from "../services/lyrics";

test("active lyric line does not flicker on position jitter", () => {
  const lines = [{ time: 10, text: "Heaven" }, { time: 12, text: "Chaa" }];
  assert.equal(stableActiveLyricIndex(lines, 12.05, 0), 1);
  assert.equal(stableActiveLyricIndex(lines, 11.9, 1), 1);
  assert.equal(stableActiveLyricIndex(lines, 11.5, 1), 0);
});

test("synced lyrics are never downgraded to plain on refetch", () => {
  const synced = { status: "available", lines: [{ time: 1, text: "a" }], provider: "LRCLIB" } as LyricsState;
  const plain = { status: "available", lines: [{ time: null, text: "a" }], provider: "Lyrics.ovh" } as LyricsState;
  assert.equal(preferSyncedLyrics(synced, plain), synced);
  assert.equal(preferSyncedLyrics(plain, synced), synced);
});

test("parseLrc drops adjacent exact duplicates", () => {
  const lines = parseLrc("[00:10.00]Heaven\n[00:10.00]Heaven\n[00:12.00]Chaa");
  assert.deepEqual(lines.map((l) => l.text), ["Heaven", "Chaa"]);
});
