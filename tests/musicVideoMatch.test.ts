import test from "node:test";
import assert from "node:assert/strict";
import { candidateFrom, hasMusicVideo, isVerifiedVideoChannel, selectMusicVideoMatch, type VideoCandidate } from "../services/youtubeMusicVideoMatch";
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
  channel: "Cheema Y",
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

test("channel gate: random re-upload channel is rejected even with exact title/artist", () => {
  // Luxury on device: exact title + credited artist, wrong uploading channel.
  for (const channel of ["Punjabi Vibes 4K", "Cheema Y Fan Club", "Lyrics Status Hub", ""]) {
    assert.equal(
      selectMusicVideoMatch(luxury, [candidate({
        title: "Luxury (Official Video) Cheema Y, Gur Sidhu",
        artist: "Cheema Y, Gur Sidhu",
        durationSeconds: 195,
        channel
      })]),
      null,
      channel || "(no channel)"
    );
  }
  // No channel at all = unverified = no video offered.
  const { channel: _dropped, ...withoutChannel } = candidate({
    title: "Luxury (Official Video) Cheema Y, Gur Sidhu",
    artist: "Cheema Y, Gur Sidhu",
    durationSeconds: 195
  });
  assert.equal(selectMusicVideoMatch(luxury, [withoutChannel]), null);
});

test("channel gate: artist variants and label channels are accepted", () => {
  for (const channel of [
    "Cheema Y", "CheemaYVEVO", "Cheema Y - Topic", "Cheema Y Official",
    "Gur Sidhu", "GurSidhuVEVO", "Speed Records", "T-Series"
  ]) {
    assert.equal(
      selectMusicVideoMatch(luxury, [candidate({
        title: "Luxury (Official Video) Cheema Y, Gur Sidhu",
        artist: "Cheema Y, Gur Sidhu",
        durationSeconds: 195,
        channel
      })]),
      "video123456",
      channel
    );
  }
});

test("channel gate: impostor label channels and title-credited labels", () => {
  const base = {
    title: "Luxury (Official Video) Cheema Y, Gur Sidhu",
    artist: "Cheema Y, Gur Sidhu",
    durationSeconds: 195
  };
  for (const channel of ["Speed Records Fan Club", "TSeriesFan", "Sony Music Fan"]) {
    assert.equal(selectMusicVideoMatch(luxury, [candidate({ ...base, channel })]), null, channel);
  }
  // Unknown label credited in the title tail + uploading under that name.
  assert.equal(
    selectMusicVideoMatch(luxury, [candidate({
      ...base,
      title: "Luxury (Official Video) Cheema Y, Gur Sidhu | Brown Town Records",
      channel: "Brown Town Records"
    })]),
    "video123456"
  );
  assert.equal(isVerifiedVideoChannel(luxury, candidate({ ...base, channel: "Random Uploader" })), false);
});

test("candidateFrom extracts the uploading channel, not just credited artist", () => {
  const fromVideoRenderer = candidateFrom({
    title: { runs: [{ text: "Luxury (Official Video) Cheema Y, Gur Sidhu" }] },
    ownerText: { runs: [{ text: "Speed Records", navigationEndpoint: { browseEndpoint: { browseId: "UCspeedrecords123" } } }] },
    lengthText: { simpleText: "3:15" },
    videoId: "video123456"
  });
  assert.equal(fromVideoRenderer?.channel, "Speed Records");

  const fromListItem = candidateFrom({
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Luxury (Official Video)" }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
        { text: "Video" }, { text: " • " },
        { text: "Punjabi Vibes 4K", navigationEndpoint: { browseEndpoint: { browseId: "UCrandomchannel12" } } },
        { text: " • 3:15" }
      ] } } }
    ],
    playlistItemData: { videoId: "video123456" }
  });
  assert.equal(fromListItem?.channel, "Punjabi Vibes 4K");
  assert.equal(selectMusicVideoMatch(luxury, fromListItem ? [fromListItem] : []), null);
});

test("Luxury official video on Brown Town Music label channel is accepted and preferred", () => {
  const official = candidate({
    videoId: "214_iL5BQrI",
    title: "Luxury (Official Video) Cheema Y, Gur Sidhu",
    artist: "Cheema Y, Gur Sidhu",
    durationSeconds: 195,
    channel: "Brown Town Music",
    channels: ["Brown Town Music"]
  });
  assert.equal(isVerifiedVideoChannel(luxury, official), true);
  assert.equal(selectMusicVideoMatch(luxury, [official]), "214_iL5BQrI");
  // A random artist-named upload of a different song still loses/rejects.
  const random = candidate({
    videoId: "random12345",
    title: "Jackpot (Official Video) Cheema Y, Gur Sidhu",
    artist: "Cheema Y, Gur Sidhu",
    durationSeconds: 195,
    channel: "Cheema Y"
  });
  assert.equal(selectMusicVideoMatch(luxury, [random, official]), "214_iL5BQrI");
});
