import test from "node:test";
import assert from "node:assert/strict";
import { rankTracksForQuery } from "../services/searchRanking";
import type { MusicTrack } from "../types/music";

const track = (id: string, title: string, artist: string, durationMs = 200_000): MusicTrack => ({
  id, title, artist, artwork: "", durationMs, source: "youtube_music", isStreamable: true
});

test("exact title match ranks first, ahead of video and remix noise", () => {
  const ranked = rankTracksForQuery([
    track("1", "Blinding Lights (Official Video)", "The Weeknd"),
    track("2", "Blinding Lights - Remix", "Someone Else"),
    track("3", "Blinding Lights", "The Weeknd")
  ], "Blinding Lights");
  assert.equal(ranked[0].id, "3");
});

test("duplicate title and artist pairs are removed", () => {
  const ranked = rankTracksForQuery([
    track("1", "Kesariya", "Arijit Singh"),
    track("2", "Kesariya", "Arijit Singh")
  ], "Kesariya");
  assert.equal(ranked.length, 1);
});

test("noise words are kept when the listener asked for them", () => {
  const ranked = rankTracksForQuery([
    track("1", "Tum Hi Ho", "Arijit Singh"),
    track("2", "Tum Hi Ho (Live)", "Arijit Singh")
  ], "Tum Hi Ho live");
  assert.equal(ranked[0].id, "2");
});
