import test from "node:test";
import assert from "node:assert/strict";
import {
  findOrphanedManagedFiles,
  isManagedLocalAudioUri,
  resolveManagedUri,
  safeFileExtension,
  toRelativeManagedPath
} from "../services/localStorage";
import {
  LIMITS,
  sanitizeCustomization,
  sanitizeLibrary,
  sanitizeNotificationPreferences,
  sanitizePreferences,
  sanitizeStatsDays,
  sanitizeTrack
} from "../store/validation";
import { createDebouncedStateStorage, type StorageBackend } from "../store/persistedStorage";
import { sanitizeSleepTimerMinutes, usePlayerStore } from "../store/player";
import { playCountThresholdSeconds, useListeningStatsStore } from "../store/listeningStats";
import type { MusicTrack } from "../types/music";

const track = (overrides: Partial<MusicTrack> = {}): MusicTrack => ({
  id: "t1",
  title: "Song",
  artist: "Artist",
  artwork: "https://example.com/a.jpg",
  durationMs: 180_000,
  source: "youtube_music",
  youtubeVideoId: "abc123XYZ_-",
  ...overrides
});

// --- local import paths -----------------------------------------------------

test("picker filenames cannot traverse out of the managed folder", () => {
  assert.equal(safeFileExtension("song.mp3", "audio"), ".mp3");
  assert.equal(safeFileExtension("song./../../evil", "audio"), "");
  assert.equal(safeFileExtension("song.mp3/../../evil.sh", "audio"), "");
  assert.equal(safeFileExtension("cover.PNG", "image"), ".png");
  assert.equal(safeFileExtension("cover.svg", "image"), "");
  assert.equal(safeFileExtension(undefined, "audio"), "");
});

test("absolute container URIs normalize to relative managed paths", () => {
  assert.equal(
    toRelativeManagedPath("file:///data/user/0/dev.pauze.lumamusic/files/music/abc.mp3"),
    "music/abc.mp3"
  );
  assert.equal(toRelativeManagedPath("music/abc.mp3"), "music/abc.mp3");
  assert.equal(toRelativeManagedPath("file:///data/files/music/../prefs.json"), null);
  assert.equal(toRelativeManagedPath("file:///data/files/music/sub/song.mp3"), null);
  assert.equal(toRelativeManagedPath("file:///etc/passwd"), null);
  assert.equal(toRelativeManagedPath("https://example.com/music/song.mp3"), null);
  assert.equal(
    resolveManagedUri("music/abc.mp3", "file:///new/container/"),
    "file:///new/container/music/abc.mp3"
  );
  assert.equal(isManagedLocalAudioUri("music/abc.mp3", "file:///data/files/"), true);
  assert.equal(isManagedLocalAudioUri("playlist-covers/a.jpg", "file:///data/files/"), false);
});

test("orphan detection only flags unreferenced safe files", () => {
  assert.deepEqual(
    findOrphanedManagedFiles(
      ["used.mp3", "orphan.mp3", "../evil", ".hidden"],
      ["music/used.mp3"],
      "music"
    ),
    ["orphan.mp3"]
  );
});

// --- shape validation -------------------------------------------------------

test("corrupt persisted preferences degrade to clamped defaults", () => {
  const clean = sanitizePreferences({
    appearanceMode: "neon",
    accentTheme: 42,
    spatialBalance: Number.NaN,
    animationIntensity: 10_000,
    equalizerBands: [99, "loud", null],
    lyricsSyncOffsetMs: 123_456,
    compactRows: "yes"
  });
  assert.equal(clean.appearanceMode, "dark");
  assert.equal(clean.accentTheme, "red");
  assert.equal(clean.spatialBalance, 0);
  assert.equal(clean.animationIntensity, 100);
  assert.deepEqual(clean.equalizerBands, [12, 0, 0, 0, 0]);
  assert.equal(clean.lyricsSyncOffsetMs, 10_000);
  assert.equal(clean.compactRows, false);
  assert.deepEqual(sanitizePreferences("garbage"), sanitizePreferences(null));
});

test("notification preferences never re-opt-in from corrupt data", () => {
  assert.deepEqual(sanitizeNotificationPreferences(null), {
    newMusic: false,
    artistReleases: false,
    appAnnouncements: false
  });
  // Followed-artist alerts do not exist yet, so even a stored opt-in is
  // forced off rather than synced to the server as a live category.
  assert.deepEqual(
    sanitizeNotificationPreferences({ newMusic: false, artistReleases: true }),
    { newMusic: false, artistReleases: false, appAnnouncements: false }
  );
});

test("library sanitization drops junk, dedupes sets and caps", () => {
  const many = Array.from({ length: LIMITS.likedTracks + 50 }, (_, i) => track({ id: "t" + i }));
  const clean = sanitizeLibrary({
    likedTracks: [track(), track(), { id: "" }, null, "x", ...many],
    recentTracks: "nope",
    localTracks: [
      track({ id: "l1", source: "local", localUri: "file:///old/container/music/a.mp3" }),
      track({ id: "l2", source: "local", localUri: "file:///etc/passwd" }),
      track({ id: "l3", source: "youtube_music" })
    ],
    playlists: [
      { id: "p1", name: "  Mix  ", tracks: [track(), track()], createdAt: "yesterday", coverUri: "file:///x/playlist-covers/c.jpg" },
      { id: "p1", name: "Duplicate id", tracks: [] },
      { id: "", name: "No id", tracks: [] }
    ]
  });
  assert.equal(clean.likedTracks.length, LIMITS.likedTracks);
  assert.deepEqual(clean.recentTracks, []);
  assert.deepEqual(clean.localTracks.map((t) => t.id), ["l1"]);
  assert.equal(clean.localTracks[0].localUri, "music/a.mp3");
  assert.equal(clean.playlists.length, 1);
  assert.equal(clean.playlists[0].name, "Mix");
  // Playlist tracks may intentionally repeat; sanitization keeps both copies.
  assert.equal(clean.playlists[0].tracks.length, 2);
  assert.equal(clean.playlists[0].coverUri, "playlist-covers/c.jpg");
});

test("track sanitization rejects unsafe fields", () => {
  const clean = sanitizeTrack(track({
    durationMs: Number.NaN,
    artwork: "javascript:alert(1)",
    youtubeUrl: "https://evil.example/watch",
    title: "x".repeat(1000)
  }));
  assert.equal(clean?.durationMs, 0);
  assert.equal(clean?.artwork, "");
  assert.equal(clean?.youtubeUrl, undefined);
  assert.equal(clean?.title.length, 300);
  assert.equal(sanitizeTrack(null), null);
  assert.equal(sanitizeTrack({ id: "x", source: "local", localUri: "/etc/passwd" }), null);
  // Dead legacy sources have no playback route and are dropped, not
  // relabelled as playable YouTube Music tracks.
  assert.equal(sanitizeTrack({ id: "x", source: "audius" }), null);
  assert.equal(sanitizeTrack({ id: "x", source: "mock" }), null);
});

test("customization sanitization revalidates extension manifests", () => {
  const clean = sanitizeCustomization({
    installedModules: ["a", "a", 42, ""],
    extensions: [
      {
        manifest: { id: "ok-mod", name: "OK", version: "1.0.0", description: "d", permissions: ["read_library"], kind: "declarative" },
        approvedPermissions: ["read_library", "network_access"],
        installedAt: 1
      },
      {
        manifest: { id: "evil", name: "Evil", version: "1.0.0", description: "d", permissions: [], kind: "executable" },
        approvedPermissions: [],
        installedAt: 1
      }
    ]
  });
  assert.deepEqual(clean.installedModules, ["a"]);
  assert.equal(clean.extensions.length, 1);
  // Declarative modules can no longer request library/queue/network
  // permissions: a legacy install survives rehydration with them stripped,
  // so nothing remains approved either.
  assert.deepEqual(clean.extensions[0].manifest.permissions, []);
  assert.deepEqual(clean.extensions[0].approvedPermissions, []);
});

test("stats sanitization prunes invalid days and recomputes totals", () => {
  const now = new Date(2026, 11, 30);
  const clean = sanitizeStatsDays({
    "2026-12-30": {
      seconds: 999_999,
      plays: 999,
      tracks: {
        t1: { id: "t1", title: "A", artist: "B", artwork: "", genre: "", album: "", seconds: 60, plays: 2 },
        t2: { id: "t2", title: "C", artist: "D", artwork: "", genre: "", album: "", seconds: Number.NaN, plays: -5 }
      }
    },
    "2026-02-30": { seconds: 1, plays: 1, tracks: { t1: { id: "t1", seconds: 1, plays: 1 } } },
    "2027-01-01": { seconds: 1, plays: 1, tracks: { t1: { id: "t1", seconds: 1, plays: 1 } } },
    "not-a-date": { seconds: 1, plays: 1, tracks: {} }
  }, now);
  assert.deepEqual(Object.keys(clean), ["2026-12-30"]);
  assert.equal(clean["2026-12-30"].seconds, 60);
  assert.equal(clean["2026-12-30"].plays, 2);
});

// --- debounced / capped / corrupt-safe storage ------------------------------

function memoryBackend(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  const backend: StorageBackend = {
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => { writes.push(key); data.set(key, value); },
    removeItem: async (key) => { data.delete(key); }
  };
  return { data, writes, backend };
}

test("slider-style write bursts coalesce into one write of the latest value", async () => {
  const { data, writes, backend } = memoryBackend();
  const storage = createDebouncedStateStorage({ name: "test", maxBytes: 10_000, debounceMs: 5, backend });
  for (let i = 0; i < 50; i++) {
    void storage.setItem("k", JSON.stringify({ state: { value: i }, version: 1 }));
  }
  await storage.flush();
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(data.get("k")!).state.value, 49);
});

test("oversized payloads are refused, keeping the last good copy", async () => {
  const { data, backend } = memoryBackend({ k: JSON.stringify({ state: { ok: true }, version: 1 }) });
  const storage = createDebouncedStateStorage({ name: "test-big", maxBytes: 100, debounceMs: 1, backend });
  await storage.setItem("k", "x".repeat(500));
  await storage.flush();
  assert.equal(JSON.parse(data.get("k")!).state.ok, true);
});

test("corrupt payloads are backed up and reset instead of crashing", async () => {
  const { data, backend } = memoryBackend({ k: "{not json" });
  const storage = createDebouncedStateStorage({ name: "test-corrupt", maxBytes: 10_000, backend });
  assert.equal(await storage.getItem("k"), null);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(data.get("k.corrupt-backup"), "{not json");
  assert.equal(data.has("k"), false);
});

test("wrong-shape payloads are treated as corrupt", async () => {
  const { backend } = memoryBackend({ k: JSON.stringify([1, 2, 3]) });
  const storage = createDebouncedStateStorage({ name: "test-shape", maxBytes: 10_000, backend });
  assert.equal(await storage.getItem("k"), null);
});

// --- player invariants ------------------------------------------------------

test("sleep timer rejects 0, NaN and setTimeout-overflowing values", () => {
  assert.equal(sanitizeSleepTimerMinutes(null), null);
  assert.equal(sanitizeSleepTimerMinutes(-1), -1);
  assert.equal(sanitizeSleepTimerMinutes(30), 30);
  assert.equal(sanitizeSleepTimerMinutes(0), undefined);
  assert.equal(sanitizeSleepTimerMinutes(Number.NaN), undefined);
  assert.equal(sanitizeSleepTimerMinutes(100_000), undefined);
});

test("playback status cannot store NaN or position past duration", () => {
  const store = usePlayerStore.getState();
  store.setPlaybackStatus({ isPlaying: true, isBuffering: false, playbackPosition: Number.NaN, playbackDuration: Number.NaN, playbackError: null });
  assert.equal(usePlayerStore.getState().playbackPosition, 0);
  store.setPlaybackStatus({ isPlaying: true, isBuffering: false, playbackPosition: 999, playbackDuration: 180, playbackError: null });
  assert.equal(usePlayerStore.getState().playbackPosition, 180);
  assert.equal(usePlayerStore.getState().playbackDuration, 180);
});

// --- listening stats --------------------------------------------------------

test("play threshold requires real listening, short tracks use half", () => {
  assert.equal(playCountThresholdSeconds(180_000), 30);
  assert.equal(playCountThresholdSeconds(40_000), 20);
  assert.equal(playCountThresholdSeconds(0), 30);
});

test("instant skips do not count as plays; sustained listening does, once", () => {
  const store = useListeningStatsStore.getState();
  store.clearStats();
  store.beginTrack();
  const song = track({ id: "stats-song", durationMs: 180_000 });
  // Listening time is wall-clock based, so simulate a clock advancing
  // 1s per position step.
  let now = 1_000_000;
  const tick = (position: number, playing: boolean) => { now += 1000; store.recordProgress(song, position, playing, now); };
  // 3 seconds then skip: no play.
  for (let position = 0; position <= 3; position += 1) tick(position, true);
  tick(3, false);
  let days = Object.values(useListeningStatsStore.getState().days);
  assert.equal(days.reduce((sum, day) => sum + day.plays, 0), 0);
  // Resume same session and listen past 30s total: exactly one play, and
  // pause/resume does not recount.
  for (let position = 3; position <= 40; position += 1) tick(position, true);
  tick(40, false);
  for (let position = 40; position <= 60; position += 1) tick(position, true);
  tick(60, false);
  days = Object.values(useListeningStatsStore.getState().days);
  assert.equal(days.reduce((sum, day) => sum + day.plays, 0), 1);
  assert.ok(days.reduce((sum, day) => sum + day.seconds, 0) >= 55);
  store.clearStats();
});

test("clear-local-data key list includes favourite artists", async () => {
  const { FAVOURITE_ARTISTS_KEY, PERSISTED_STORE_KEYS } = await import("../store/persistedStorage");
  assert.equal(FAVOURITE_ARTISTS_KEY, "luma:favouriteArtists:v1");
  assert.ok((PERSISTED_STORE_KEYS as readonly string[]).includes(FAVOURITE_ARTISTS_KEY));
});
