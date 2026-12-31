import test from "node:test";
import assert from "node:assert/strict";
import { editorialTracklist, isIndividualSong } from "../services/editorialTracks";
import type { MusicTrack } from "../types/music";

const track = (id: string, title: string, durationMs: number): MusicTrack => ({
  id, title, durationMs, source: "youtube_music", artist: "Artist", artwork: "", isStreamable: true
} as MusicTrack);

test("rejects hour-long compilations and long mixes", () => {
  assert.equal(isIndividualSong(track("a", "Top 50 Global 2026 | 60 Minutes Non-Stop Mix", 3600_000)), false);
  assert.equal(isIndividualSong(track("b", "Punjabi Hits Jukebox", 240_000)), false);
  assert.equal(isIndividualSong(track("c", "Some Song (Official Video)", 210_000)), true);
  assert.equal(isIndividualSong(track("d", "Long Song", 11 * 60_000)), false);
  assert.equal(isIndividualSong(track("e", "Unknown Duration Song", 0)), true);
});

test("tracklist dedupes, filters and caps at 50", () => {
  const list = editorialTracklist([
    track("a", "Top 50 Global Compilation", 3600_000),
    track("b", "Song One", 200_000),
    track("b", "Song One", 200_000),
    track("c", "Song Two", 190_000)
  ]);
  assert.deepEqual(list.map((t) => t.id), ["b", "c"]);
});
