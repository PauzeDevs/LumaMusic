import test from "node:test";
import assert from "node:assert/strict";
import { buildListeningRecap } from "../services/listeningRecap";

test("builds a shareable monthly recap from local listening totals", () => {
  const message = buildListeningRecap({
    period: "Monthly",
    label: "December 2026",
    seconds: 3725,
    plays: 48,
    songs: 32,
    artists: 14,
    albums: 9,
    topGenre: "Punjabi",
    topTracks: [{ title: "Song One", artist: "Artist One" }, { title: "Song Two", artist: "Artist Two" }]
  });
  assert.match(message, /December 2026/);
  assert.match(message, /1h 2m listened/);
  assert.match(message, /48 plays · 32 songs · 14 artists · 9 albums/);
  assert.match(message, /Top genre: Punjabi/);
  assert.match(message, /1\. Song One — Artist One/);
});

test("limits recap track list to three and handles missing metadata", () => {
  const message = buildListeningRecap({
    period: "Yearly", label: "2026", seconds: -5, plays: 0, songs: 0, artists: 0, albums: 0,
    topTracks: Array.from({ length: 5 }, (_, index) => ({ title: `Song ${index + 1}`, artist: "Artist" }))
  });
  assert.match(message, /0m listened/);
  assert.match(message, /3\. Song 3/);
  assert.doesNotMatch(message, /4\. Song 4/);
  assert.doesNotMatch(message, /Top genre/);
});
