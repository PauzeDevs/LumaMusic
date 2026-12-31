import assert from "node:assert/strict";
import test from "node:test";
import { shouldPreloadNextTrack, shouldStartCrossfade } from "../services/playbackLogic";
import { splitLineByBytes } from "../services/lyricsTranslation";
import { editorialDayKey } from "../services/editorialTracks";
import { pickBecauseYouListenArtist } from "../services/homeHero";
import { parsePlaylistExport } from "../services/playlistImport";
import { isAllowedArtworkUrl, safeArtworkParam } from "../services/artworkUrl";
import { selectTracklistSection } from "../services/youtubeMusicParsing";
import { scoreLrclibRecord } from "../services/lyrics";
import { isVerifiedVideoChannel } from "../services/youtubeMusicVideoMatch";
import { muzoCacheTtlMs } from "../services/muzoLossless";
import { createDebouncedStateStorage, type StorageBackend } from "../store/persistedStorage";
import { sleepTimerRemainingMinutes } from "../store/player";
import { buildListeningRecap } from "../services/listeningRecap";

const preloadArgs = {
  enabled: true, intentPlaying: true, isPlaying: true, sleepTimerMinutes: null,
  repeatMode: "off" as const, durationSeconds: 200, positionSeconds: 190,
  crossfadeDurationSeconds: 5, dataSaverEnabled: false, hasNextTrack: true
};

test("data saver disables crossfade preload entirely", () => {
  assert.equal(shouldPreloadNextTrack(preloadArgs), true);
  assert.equal(shouldPreloadNextTrack({ ...preloadArgs, dataSaverEnabled: true }), false);
});

test("short tracks do not start a crossfade that eats the whole track", () => {
  const args = {
    enabled: true, intentPlaying: true, isPlaying: true, sleepTimerMinutes: null,
    repeatMode: "off" as const, crossfadeDurationSeconds: 8,
    preparedTrackId: "next", nextTrackId: "next", nextStillInQueue: true
  };
  assert.equal(shouldStartCrossfade({ ...args, durationSeconds: 12, positionSeconds: 5 }), false);
  assert.equal(shouldStartCrossfade({ ...args, durationSeconds: 200, positionSeconds: 195 }), true);
  assert.equal(shouldStartCrossfade({ ...args, durationSeconds: 200, positionSeconds: 200 }), false);
});

test("translation splitter hard-splits a single word over the byte budget", () => {
  const chunks = splitLineByBytes("x".repeat(1000));
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) assert.ok(Buffer.byteLength(chunk, "utf8") <= 400);
  assert.equal(chunks.join(""), "x".repeat(1000));
  const punjabi = splitLineByBytes("ਪੰਜਾਬੀ".repeat(100));
  for (const chunk of punjabi) assert.ok(Buffer.byteLength(chunk, "utf8") <= 400);
});

test("editorial day key uses the local calendar day", () => {
  // 2026-12-31 20:00 UTC is already 2027-01-01 in IST; local getters decide.
  const date = new Date(2026, 11, 31, 23, 30);
  assert.equal(editorialDayKey(date), "2026-12-31");
});

test("home hero merges artist case variants and aggregates top track", () => {
  const hero = pickBecauseYouListenArtist({
    "2026-12-30": { tracks: {
      a: { artist: "Cheema Y", title: "Pull Up", artwork: "art-a", seconds: 100, plays: 1 },
      b: { artist: "Other", title: "Song", artwork: "", seconds: 150, plays: 1 }
    } },
    "2026-12-31": { tracks: {
      c: { artist: "cheema y", title: "Pull Up", artwork: "", seconds: 100, plays: 1 }
    } }
  });
  assert.equal(hero?.artist, "Cheema Y");
  assert.equal(hero?.topTrackTitle, "Pull Up");
  assert.equal(hero?.artwork, "art-a");
});

test("JSON import preserves sibling order and does not invent album entries", () => {
  const entries = parsePlaylistExport(JSON.stringify({
    items: [
      { track: { name: "First", artists: [{ name: "Artist A" }], album: { name: "Album One", artists: [{ name: "Artist A" }], album_type: "album" } } },
      { track: { name: "Second", artists: [{ name: "Artist B" }] } },
      { name: "Standalone Album", artists: [{ name: "Artist C" }], album_type: "album", total_tracks: 10 }
    ]
  }));
  assert.deepEqual(entries, [
    { title: "First", artist: "Artist A" },
    { title: "Second", artist: "Artist B" }
  ]);
});

test("artwork allowlist rejects arbitrary and http hosts", () => {
  assert.equal(isAllowedArtworkUrl("https://i.ytimg.com/vi/abc/maxresdefault.jpg"), true);
  assert.equal(isAllowedArtworkUrl("https://lh3.googleusercontent.com/x=w1000"), true);
  assert.equal(isAllowedArtworkUrl("https://evil.example.com/pixel.gif"), false);
  assert.equal(isAllowedArtworkUrl("http://i.ytimg.com/vi/abc/x.jpg"), false);
  assert.equal(isAllowedArtworkUrl("https://i.ytimg.com.evil.example.com/x.jpg"), false);
  assert.equal(safeArtworkParam("https://evil.example.com/x.jpg"), "");
  assert.equal(safeArtworkParam("playlist-covers/cover-1.jpg"), "playlist-covers/cover-1.jpg");
  assert.equal(safeArtworkParam("../secret"), "");
});

test("untitled shelf no longer beats a songs-titled shelf", () => {
  const untitled = { contents: [{ musicResponsiveListItemRenderer: { id: "u" } }] };
  const songs = { title: { runs: [{ text: "Punjabi Songs" }] }, contents: [{ musicResponsiveListItemRenderer: { id: "s" } }] };
  const payload = { a: { musicShelfRenderer: untitled }, b: { musicShelfRenderer: songs } };
  assert.equal(selectTracklistSection(payload), songs);
});

test("LRCLIB exact match survives a >8s duration difference, inexact does not", () => {
  const track = { title: "Pull Up", artist: "Cheema Y", durationMs: 180_000 };
  const exact = { trackName: "Pull Up", artistName: "Cheema Y", duration: 192, syncedLyrics: "[00:01.00] hi" };
  assert.ok(scoreLrclibRecord(exact, track) >= 0);
  const inexact = { trackName: "Pull Up Remix", artistName: "Cheema Y", duration: 192, syncedLyrics: "[00:01.00] hi" };
  assert.equal(scoreLrclibRecord(inexact, track), -1);
  const farOff = { ...exact, duration: 240 };
  assert.equal(scoreLrclibRecord(farOff, track), -1);
});

test("video channel gate checks byline names separately, not joined", () => {
  const track = { artist: "Cheema Y" } as never;
  const candidate = {
    videoId: "abcdefghijk", title: "Pull Up (Official Video)", artist: "Cheema Y",
    durationSeconds: 180, channel: "Cheema Y", channels: ["Cheema Y", "Speed Records"]
  };
  assert.equal(isVerifiedVideoChannel(track, candidate), true);
  const labelOnly = { ...candidate, channel: "Speed Records", channels: ["Some Fan", "Speed Records"] };
  assert.equal(isVerifiedVideoChannel(track, labelOnly), true);
  const fan = { ...candidate, channel: "Cheema Y Fan Club", channels: ["Cheema Y Fan Club"] };
  assert.equal(isVerifiedVideoChannel(track, fan), false);
});

test("muzo cache TTL honours URL expiry and caps at 12h", () => {
  const now = 1_700_000_000_000;
  assert.equal(muzoCacheTtlMs("https://cdn.example.com/a.flac", now), 12 * 60 * 60 * 1000);
  const expires = Math.floor(now / 1000) + 3600;
  const ttl = muzoCacheTtlMs(`https://cdn.example.com/a.flac?expire=${expires}`, now);
  assert.ok(ttl <= 3600_000 && ttl > 3500_000);
  assert.equal(muzoCacheTtlMs(`https://cdn.example.com/a.flac?expire=${Math.floor(now / 1000) - 10}`, now), 0);
});

test("persisted writes are held until the hydration read settles", async () => {
  let resolveGet: (value: string | null) => void = () => undefined;
  const writes: string[] = [];
  const backend: StorageBackend = {
    getItem: () => new Promise((resolve) => { resolveGet = resolve; }),
    setItem: async (_key, value) => { writes.push(value); },
    removeItem: async () => undefined
  };
  const storage = createDebouncedStateStorage({ name: "test", maxBytes: 100_000, debounceMs: 1, backend });
  const read = storage.getItem("k");
  void storage.setItem("k", JSON.stringify({ state: { defaults: true } }));
  await storage.flush();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(writes, []);
  resolveGet(JSON.stringify({ state: { real: true } }));
  await read;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(writes.length, 1);
});

test("sleep timer remaining minutes", () => {
  const now = 1_000_000;
  assert.equal(sleepTimerRemainingMinutes(now + 14 * 60_000 + 30_000, now), 15);
  assert.equal(sleepTimerRemainingMinutes(now - 1, now), 0);
  assert.equal(sleepTimerRemainingMinutes(null, now), null);
});

test("recap duration under a minute is seconds, not 0m", () => {
  const recap = buildListeningRecap({
    period: "Monthly", label: "December", seconds: 42, plays: 1, songs: 1, artists: 1, albums: 1, topTracks: []
  });
  assert.match(recap, /42s listened/);
});
