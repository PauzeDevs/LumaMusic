import test from "node:test";
import assert from "node:assert/strict";
import { hasMusicVideo, selectMusicVideoMatch, type VideoCandidate } from "../services/youtubeMusicVideoMatch";
import type { MusicTrack } from "../types/music";

const track: MusicTrack = {
  id: "youtube:audio123456",
  title: "Brownie",
  artist: "Cheema Y",
  artwork: "",
  durationMs: 161_000,
  source: "youtube_music",
  isStreamable: true,
  youtubeVideoId: "audio123456",
  sourceTrackId: "audio123456"
};

const candidate = (overrides: Partial<VideoCandidate>): VideoCandidate => ({
  videoId: "video123456",
  title: "Brownie (Official Video) Cheema Y",
  artist: "Cheema Y",
  durationSeconds: 165,
  ...overrides
});

test("accepts a verified official music video close to the song length", () => {
  assert.equal(selectMusicVideoMatch(track, [candidate({})]), "video123456");
});

test("rejects the song's own audio upload so the button stays hidden", () => {
  assert.equal(selectMusicVideoMatch(track, [candidate({ videoId: "audio123456" })]), null);
});

test("rejects lyric, visualizer and audio-only uploads", () => {
  for (const title of [
    "Brownie (Official Lyric Video) Cheema Y",
    "Brownie (Official Visualizer) Cheema Y",
    "Brownie (Official Audio) Cheema Y",
    "Brownie - Cheema Y"
  ]) {
    assert.equal(selectMusicVideoMatch(track, [candidate({ title })]), null, title);
  }
});

test("rejects unknown or far-off durations that cannot sync to the audio", () => {
  assert.equal(selectMusicVideoMatch(track, [candidate({ durationSeconds: 0 })]), null);
  assert.equal(selectMusicVideoMatch(track, [candidate({ durationSeconds: 240 })]), null);
});

test("rejects a different song or artist", () => {
  assert.equal(selectMusicVideoMatch(track, [candidate({ title: "Pull Up (Official Video) Cheema Y" })]), null);
  assert.equal(
    selectMusicVideoMatch(track, [candidate({ title: "Brownie (Official Video)", artist: "Someone Else" })]),
    null
  );
});

const luxury: MusicTrack = {
  ...track,
  id: "youtube:luxuryAudio",
  title: "Luxury",
  artist: "Cheema Y, Gur Sidhu",
  durationMs: 193_000,
  youtubeVideoId: "luxuryAudio",
  sourceTrackId: "luxuryAudio"
};

test("Luxury does not match the Jackpot video (reported on device)", () => {
  for (const title of [
    "Jackpot (Official Video) Cheema Y | Gur Sidhu",
    // The word "Luxury" in a later album/label segment must not pass:
    // subset matching accepted this and played Jackpot's video.
    "Jackpot (Official Video) Cheema Y | Gur Sidhu | Luxury",
    "Jackpot - Luxury (Official Video) Cheema Y, Gur Sidhu",
    "Luxury Jackpot (Official Video) Cheema Y, Gur Sidhu"
  ]) {
    assert.equal(
      selectMusicVideoMatch(luxury, [candidate({ title, artist: "Cheema Y, Gur Sidhu", durationSeconds: 195 })]),
      null,
      title
    );
  }
});

test("Luxury matches its own official video, artist credited either way", () => {
  for (const [title, artist] of [
    ["Luxury (Official Video) Cheema Y, Gur Sidhu", "Cheema Y, Gur Sidhu"],
    ["Luxury (Official Music Video) | Cheema Y | Gur Sidhu | New Punjabi Song 2026", "Cheema Y"],
    ["Cheema Y - Luxury (Official Video)", "Cheema Y"]
  ] as const) {
    assert.equal(
      selectMusicVideoMatch(luxury, [candidate({ title, artist, durationSeconds: 195 })]),
      "video123456",
      title
    );
  }
});

test("exact title still requires the primary artist and close duration", () => {
  assert.equal(
    selectMusicVideoMatch(luxury, [candidate({
      title: "Luxury (Official Video) Someone Else",
      artist: "Someone Else",
      durationSeconds: 195
    })]),
    null
  );
  assert.equal(
    selectMusicVideoMatch(luxury, [candidate({
      title: "Luxury (Official Video) Cheema Y, Gur Sidhu",
      artist: "Cheema Y, Gur Sidhu",
      durationSeconds: 260
    })]),
    null
  );
});

test("hasMusicVideo requires a valid id matched to the current track", () => {
  assert.equal(hasMusicVideo("video123456", track.id, track), true);
  assert.equal(hasMusicVideo(null, track.id, track), false);
  assert.equal(hasMusicVideo("", track.id, track), false);
  assert.equal(hasMusicVideo("video123456", "youtube:other", track), false);
  assert.equal(hasMusicVideo("video123456", track.id, null), false);
});
