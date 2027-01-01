import test from "node:test";
import assert from "node:assert/strict";
import { dedupeSameSongs, isNonSongRow, normalizeSongTitle } from "../services/youtubeMusicParsing";
import { isRetryableCrossfadeStartError } from "../services/playbackLogic";

const row = (title: string, artist: string, durationMs = 190_000) => ({
  title, artist, artwork: "a.jpg", durationMs
});

test("screenshot duplicates collapse and Unknown Artist fills from the credited row", () => {
  const deduped = dedupeSameSongs([
    row("G-Star", "Cheema Y"),
    row("Baba Marley", "Cheema Y, Gur Sidhu"),
    row("G-Star", "Cheema Y, Gur Sidhu"),
    row("Luxury", "Cheema Y, Gur Sidhu"),
    row("Louie V", "Cheema Y, Gur Sidhu, Gurlez Akhtar"),
    row("Luxury", "Unknown Artist"),
    row("Louie V (feat. Gurlez Akhtar)", "Unknown Artist"),
    row("Brownie", "Unknown Artist")
  ]);
  assert.deepEqual(deduped.map((t) => t.title), ["G-Star", "Baba Marley", "Luxury", "Louie V", "Brownie"]);
  assert.equal(deduped[0].artist, "Cheema Y, Gur Sidhu");
  assert.equal(deduped[2].artist, "Cheema Y, Gur Sidhu");
  assert.equal(deduped[3].artist, "Cheema Y, Gur Sidhu, Gurlez Akhtar");
});

test("same title by different artists stays separate", () => {
  const deduped = dedupeSameSongs([
    row("505", "Arctic Monkeys", 253_000),
    row("505", "Someone Else", 180_000)
  ]);
  assert.equal(deduped.length, 2);
});

test("normalizeSongTitle strips feat and official-video noise", () => {
  assert.equal(normalizeSongTitle("Louie V (feat. Gurlez Akhtar)"), "louie v");
  assert.equal(normalizeSongTitle("Luxury (Official Video)"), "luxury");
});

test("episode rows are non-song, song rows are not", () => {
  const episode = {
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Frequency Favorites 2026" }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Episode • Frequency • 1 Jan 2027" }] } } }
    ]
  };
  const song = {
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Luxury" }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Song • Cheema Y • Area 51 • 3:13" }] } } }
    ]
  };
  assert.equal(isNonSongRow(episode), true);
  assert.equal(isNonSongRow(song), false);
  assert.equal(isNonSongRow({ navigationEndpoint: { browseEndpoint: { browseId: "MPSP123" } } }), true);
});

test("automix start rejection: buffering is retryable, other failures are final", () => {
  assert.equal(isRetryableCrossfadeStartError("The next stream is not ready; normal queue playback will be used."), true);
  assert.equal(isRetryableCrossfadeStartError("The current track is not playing."), true);
  assert.equal(isRetryableCrossfadeStartError("No prepared next track is available."), false);
  assert.equal(isRetryableCrossfadeStartError("A crossfade is already in progress."), false);
  assert.equal(isRetryableCrossfadeStartError(undefined), false);
});
