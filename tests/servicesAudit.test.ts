import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedText, utf8ByteLength } from "../services/boundedResponse";
import { validateLumaExtensionManifest } from "../services/extensions/types";
import { registerBuiltInExtension } from "../services/extensions/registry";
import { buildListeningRecap } from "../services/listeningRecap";
import {
  getLyrics,
  parseLrc,
  scoreLrclibRecord,
  selectLrclibRecord
} from "../services/lyrics";
import { splitLineByBytes, translateLyricLines } from "../services/lyricsTranslation";
import { validateModuleManifest } from "../services/moduleManifest";
import { resolveModuleRuntime } from "../services/moduleRuntime";
import {
  createSerialQueue,
  isExpoPushToken,
  sanitizeNotificationPreferences
} from "../services/notificationHelpers";
import { parsePlaylistExport, parsePlaylistExportDetailed } from "../services/playlistImport";
import { rankTracksForQuery } from "../services/searchRanking";
import { collectSearchPages } from "../services/searchPagination";
import { racePreferredAttempts } from "../services/streamAttemptRace";
import {
  artistHandle,
  continuationTokens,
  extractVideoIdFromUrl,
  extractYouTubeVideoId,
  safeLimit,
  selectTracklistSection,
  youtubeMusicWatchUrl
} from "../services/youtubeMusicParsing";
import {
  candidateFrom,
  clearMusicVideoMatchCache,
  findMatchingYouTubeMusicVideo,
  selectMusicVideoMatch
} from "../services/youtubeMusicVideoMatch";
import type { MusicTrack } from "../types/music";

const track = (overrides: Partial<MusicTrack> = {}): MusicTrack => ({
  id: "youtube:audio123456",
  title: "Brownie",
  artist: "Cheema Y",
  artwork: "",
  durationMs: 161_000,
  source: "youtube_music",
  youtubeVideoId: "audio123456",
  sourceTrackId: "audio123456",
  ...overrides
});

// --- search ranking: Unicode ---

test("Punjabi tracks are retained as distinct results, not deduped away", () => {
  const ranked = rankTracksForQuery([
    track({ id: "1", title: "ਪੰਜਾਬੀ ਗੀਤ", artist: "ਗਾਇਕ ਇੱਕ" }),
    track({ id: "2", title: "ਹੋਰ ਗੀਤ", artist: "ਗਾਇਕ ਦੋ" }),
    track({ id: "3", title: "ਪੰਜਾਬੀ ਗੀਤ", artist: "ਗਾਇਕ ਇੱਕ" })
  ], "ਪੰਜਾਬੀ");
  assert.deepEqual(ranked.map((item) => item.id).sort(), ["1", "2"]);
  assert.equal(ranked[0].id, "1");
});

test("Hindi tracks with different vowel signs stay distinct", () => {
  const ranked = rankTracksForQuery([
    track({ id: "1", title: "किताब", artist: "गायक" }),
    track({ id: "2", title: "कताब", artist: "गायक" })
  ], "किताब");
  assert.equal(ranked.length, 2);
});

test("noise-word penalty is whole-word: Alive is not penalised for 'live'", () => {
  const ranked = rankTracksForQuery([
    track({ id: "live", title: "Alive (Live)", artist: "Artist" }),
    track({ id: "studio", title: "Alive", artist: "Artist" })
  ], "Alive");
  assert.equal(ranked[0].id, "studio");
  const onlyAlive = rankTracksForQuery([track({ id: "a", title: "Alive", artist: "Artist" })], "Alive");
  assert.equal(onlyAlive.length, 1);
});

// --- InnerTube parsing helpers ---

test("artist handle is Unicode-aware and never a bare @", () => {
  assert.equal(artistHandle("Cheema Y"), "@cheemay");
  assert.equal(artistHandle("ਦਿਲਜੀਤ ਦੋਸਾਂਝ"), "@ਦਿਲਜੀਤਦੋਸਾਂਝ");
  assert.equal(artistHandle("!!!"), "");
  assert.equal(artistHandle(""), "");
});

test("safeLimit sanitises NaN, Infinity and negatives", () => {
  assert.equal(safeLimit(Number.NaN, 25, 100), 25);
  assert.equal(safeLimit(Number.POSITIVE_INFINITY, 25, 100), 25);
  assert.equal(safeLimit(-5, 25, 100), 0);
  assert.equal(safeLimit(10_000, 25, 100), 100);
  assert.equal(safeLimit(3.9, 25, 100), 3);
});

test("continuation tokens only come from continuation structures", () => {
  const payload = {
    menu: { continuation: "evil-menu-token" },
    other: { nextContinuationData: { continuation: "shelf-token" } },
    contents: [
      { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "item-token" } } } },
      { musicShelfRenderer: { continuations: [{ nextContinuationData: { continuation: "list-token" } }] } }
    ]
  };
  const tokens = continuationTokens(payload);
  assert.ok(!tokens.includes("evil-menu-token"));
  assert.ok(tokens.includes("item-token"));
  assert.ok(tokens.includes("list-token"));
});

function shelf(title: string | null, rowCount: number) {
  return {
    musicShelfRenderer: {
      ...(title === null ? {} : { title: { runs: [{ text: title }] } }),
      contents: Array.from({ length: rowCount }, () => ({
        musicResponsiveListItemRenderer: { title: { runs: [{ text: "x" }] } }
      }))
    }
  };
}

test("tracklist shelf is chosen by title, not by largest size", () => {
  const payload = { contents: [shelf("You might also like", 20), shelf("Songs", 3)] };
  const section = selectTracklistSection(payload);
  assert.equal(section?.contents.length, 3);
});

test("recommendation-only pages yield no tracklist instead of relabelling", () => {
  const payload = { contents: [shelf("Fans also like", 10), shelf("Videos", 8)] };
  assert.equal(selectTracklistSection(payload), null);
});

test("untitled shelf beats a titled recommendation shelf", () => {
  const payload = { contents: [shelf("More from Artist", 12), shelf(null, 5)] };
  assert.equal(selectTracklistSection(payload)?.contents.length, 5);
});

test("video ID extraction handles youtu.be, shorts, embed and live URLs", () => {
  assert.equal(extractVideoIdFromUrl("https://youtu.be/dQw4w9WgXcQ?t=3"), "dQw4w9WgXcQ");
  assert.equal(extractVideoIdFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(extractVideoIdFromUrl("https://www.youtube.com/embed/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(extractVideoIdFromUrl("https://music.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(extractVideoIdFromUrl("https://evil.example/watch?v=dQw4w9WgXcQ"), "");
  assert.equal(extractVideoIdFromUrl("javascript:alert(1)"), "");
});

test("invalid stored video ID does not shadow a valid URL", () => {
  assert.equal(
    extractYouTubeVideoId({
      youtubeVideoId: "not-valid!!",
      youtubeUrl: "https://youtu.be/dQw4w9WgXcQ"
    }),
    "dQw4w9WgXcQ"
  );
});

test("open-in-YouTube URL is allowlisted and rebuilt from the ID", () => {
  assert.equal(
    youtubeMusicWatchUrl({ youtubeUrl: "https://evil.example/watch?v=dQw4w9WgXcQ" }),
    null
  );
  assert.equal(
    youtubeMusicWatchUrl({ youtubeVideoId: "dQw4w9WgXcQ", youtubeUrl: "intent://evil" }),
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ"
  );
});

test("search pagination follows continuations and sanitises limits", async () => {
  const pages: Record<string, { items: { id: string }[]; continuationTokens: string[] }> = {
    t1: { items: [{ id: "c" }, { id: "d" }], continuationTokens: [] }
  };
  const collected = await collectSearchPages(
    { items: [{ id: "a" }, { id: "b" }], continuationTokens: ["t1"] },
    3,
    async (token) => pages[token]
  );
  assert.deepEqual(collected.map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(
    await collectSearchPages({ items: [{ id: "a" }], continuationTokens: [] }, Number.NaN, async () => pages.t1),
    []
  );
});

// --- bounded responses ---

test("bounded reader cancels an oversized streaming body", async () => {
  let cancelled = false;
  const chunks = [new Uint8Array(600), new Uint8Array(600), new Uint8Array(600)];
  let index = 0;
  const response = {
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => index < chunks.length
          ? { done: false, value: chunks[index++] }
          : { done: true, value: undefined },
        cancel: async () => { cancelled = true; }
      })
    },
    text: async () => ""
  } as unknown as Response;
  await assert.rejects(() => readBoundedText(response, 1024, "Test"), /unusually large/);
  assert.equal(cancelled, true);
});

test("bounded reader rejects by content-length before reading", async () => {
  const response = {
    headers: { get: (name: string) => name === "content-length" ? "999999" : null },
    body: { cancel: async () => undefined },
    text: async () => "x"
  } as unknown as Response;
  await assert.rejects(() => readBoundedText(response, 1024, "Test"), /unusually large/);
});

// --- lyrics matching / LRC ---

test("lyrics matching is token-based: Love does not match Lovely", () => {
  const wanted = { title: "Love", artist: "Artist", durationMs: 180_000 };
  assert.equal(scoreLrclibRecord(
    { trackName: "Lovely", artistName: "Artist", duration: 180, syncedLyrics: "[00:01]hi" },
    wanted
  ), -1);
  assert.ok(scoreLrclibRecord(
    { trackName: "Love", artistName: "Artist", duration: 181, syncedLyrics: "[00:01]hi" },
    wanted
  ) >= 0);
});

test("lyrics matching rejects unknown record duration when track duration is known", () => {
  const wanted = { title: "Song", artist: "Artist", durationMs: 180_000 };
  assert.equal(scoreLrclibRecord(
    { trackName: "Song", artistName: "Artist", duration: null, syncedLyrics: "[00:01]hi" },
    wanted
  ), -1);
  assert.equal(scoreLrclibRecord(
    { trackName: "Song", artistName: "Artist", duration: 240, syncedLyrics: "[00:01]hi" },
    wanted
  ), -1);
});

test("lyrics selection skips instrumental first match and prefers synced", () => {
  const wanted = { title: "Song", artist: "Artist", durationMs: 180_000 };
  const selected = selectLrclibRecord([
    { id: 1, trackName: "Song", artistName: "Artist", duration: 180, instrumental: true },
    { id: 2, trackName: "Song", artistName: "Artist", duration: 180, plainLyrics: "plain" },
    { id: 3, trackName: "Song", artistName: "Artist", duration: 179, syncedLyrics: "[00:01]synced" },
    null,
    { trackName: null, artistName: null }
  ], wanted);
  assert.equal(selected?.id, 3);
});

test("LRC offset applies to lines before the offset tag too", () => {
  const lines = parseLrc("[00:01.00]First\n[offset:+500]\n[00:02.00]Second");
  assert.deepEqual(lines.map((line) => line.time), [1.5, 2.5]);
});

test("untimed LRC lines keep their position instead of sorting to the front", () => {
  const lines = parseLrc("[00:01.00]First\nUntimed middle\n[00:05.00]Last");
  assert.deepEqual(lines.map((line) => line.text), ["First", "Untimed middle", "Last"]);
  assert.equal(lines[1].time, null);
});

test("lyrics providers run in preference order and metadata goes to one provider", async () => {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("lrclib.net/api/get")) {
      return new Response(JSON.stringify({
        id: 9, trackName: "Order Song", artistName: "Order Artist", duration: 180,
        syncedLyrics: "[00:01.00]Synced line"
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ lyrics: "plain line" }), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await getLyrics(
      track({ id: "youtube:order123456", title: "Order Song", artist: "Order Artist", durationMs: 180_000 }),
      "auto"
    );
    assert.equal(result.status, "available");
    if (result.status === "available") assert.equal(result.provider, "LRCLIB");
    assert.ok(calls.every((url) => url.includes("lrclib.net")), `unexpected calls: ${calls.join(", ")}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("lyrics timeout does not cache the error", async () => {
  let attempt = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    attempt += 1;
    if (attempt === 1) {
      // Hang until aborted by the lyrics timeout.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    if (String(url).includes("lrclib.net/api/get")) {
      return new Response(JSON.stringify({
        id: 10, trackName: "Timeout Song", artistName: "Timeout Artist", duration: 180,
        syncedLyrics: "[00:01.00]Back again"
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    const wanted = track({
      id: "youtube:timeout1234", title: "Timeout Song", artist: "Timeout Artist", durationMs: 180_000
    });
    const first = await getLyrics(wanted, "auto", { timeoutMs: 150 });
    assert.equal(first.status, "error");
    const second = await getLyrics(wanted, "auto", { timeoutMs: 5000 });
    assert.equal(second.status, "available");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- translation ---

test("translation batches are byte-bounded for Punjabi text", () => {
  const line = "ਪੰਜਾਬੀ ".repeat(60).trim();
  const chunks = splitLineByBytes(line, 400);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(utf8ByteLength(chunk) <= 400, chunk);
});

test("translation missing result lines fall back per line, not to the whole batch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    responseStatus: 200,
    responseData: { translatedText: "Only one line returned" }
  }), { status: 200 })) as typeof fetch;
  try {
    const result = await translateLyricLines(
      [{ time: 0, text: "First unique line xyz" }, { time: 1, text: "Second unique line xyz" }],
      "pa"
    );
    assert.equal(result[0], "Only one line returned");
    assert.equal(result[1], "Second unique line xyz");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- playlist import ---

test("M3U EXTINF keeps the full title and path lines do not duplicate", () => {
  const m3u = [
    "#EXTM3U",
    '#EXTINF:180 tvg-id="a,b",Cheema Y - Brownie - Remix',
    "/storage/emulated/0/Music/Cheema Y - Brownie.mp3",
    "#EXTINF:200,Artist Two - Song Two",
    "https://example.com/song-two.mp3"
  ].join("\n");
  assert.deepEqual(parsePlaylistExport(m3u), [
    { artist: "Cheema Y", title: "Brownie - Remix" },
    { artist: "Artist Two", title: "Song Two" }
  ]);
});

test("M3U without EXTINF derives entries from file names, not raw paths", () => {
  const m3u = "#EXTM3U\n/music/01 - Cheema Y - Brownie.mp3\n/music/Pull_Up.mp3";
  const entries = parsePlaylistExport(m3u);
  assert.deepEqual(entries[0], { artist: "Cheema Y", title: "Brownie" });
  assert.ok(entries.every((entry) => !entry.title.includes("/")));
});

test("headerless CSV is parsed as title/artist columns", () => {
  assert.deepEqual(parsePlaylistExport("Song One,Artist One\nSong Two,Artist Two"), [
    { title: "Song One", artist: "Artist One" },
    { title: "Song Two", artist: "Artist Two" }
  ]);
});

test("garbage JSON fails loudly and valid empty JSON imports nothing", () => {
  assert.throws(() => parsePlaylistExport('{"tracks": [broken'), /could not be parsed/);
  assert.deepEqual(parsePlaylistExport('{"name":"not a playlist"}'), []);
  assert.deepEqual(parsePlaylistExportDetailed("[]"), { entries: [], totalFound: 0, truncated: false });
});

// --- video match ---

test("video candidate duration falls through an empty fixed column", () => {
  const candidate = candidateFrom({
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Brownie (Official Video)" }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Video • Cheema Y • 2:45" }] } } }
    ],
    fixedColumns: [
      { musicResponsiveListItemFixedColumnRenderer: { text: { runs: [] } } }
    ],
    playlistItemData: { videoId: "video123456" }
  });
  assert.equal(candidate?.durationSeconds, 165);
  assert.equal(candidate?.artist, "Cheema Y");
});

test("songs with Live/Cover in their own title can still match a video", () => {
  const liveTrack = track({ title: "Live Forever", artist: "Artist", durationMs: 180_000 });
  assert.equal(selectMusicVideoMatch(liveTrack, [{
    videoId: "video123456",
    title: "Live Forever (Official Video)",
    artist: "Artist",
    durationSeconds: 182,
    channel: "Artist"
  }]), "video123456");
  // But a live upload of a studio track is still rejected.
  assert.equal(selectMusicVideoMatch(track(), [{
    videoId: "video123456",
    title: "Brownie (Live) (Official Video)",
    artist: "Cheema Y",
    durationSeconds: 165,
    channel: "Cheema Y"
  }]), null);
});

test("video match distinguishes errors from no-video and caches results", async () => {
  clearMusicVideoMatchCache();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("nope", { status: 500 });
  }) as typeof fetch;
  try {
    await assert.rejects(() => findMatchingYouTubeMusicVideo(track()), /failed \(500\)/);
    // Errors are not cached: the next call retries.
    await assert.rejects(() => findMatchingYouTubeMusicVideo(track()), /failed \(500\)/);
    assert.equal(calls, 2);

    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ contents: [] }), { status: 200 });
    }) as typeof fetch;
    assert.equal(await findMatchingYouTubeMusicVideo(track()), null);
    const callsAfterMiss = calls;
    // Confirmed no-video is cached.
    assert.equal(await findMatchingYouTubeMusicVideo(track()), null);
    assert.equal(calls, callsAfterMiss);
  } finally {
    globalThis.fetch = originalFetch;
    clearMusicVideoMatchCache();
  }
});

// --- modules / extensions ---

test("module manifest rejects permission requests honestly", () => {
  assert.throws(() => validateModuleManifest({
    id: "test-module", name: "Test", version: "1.0.0", description: "x",
    kind: "declarative", permissions: ["network_access"],
    appearance: { accent: "red" }
  }), /cannot request permissions/);
  const manifest = validateModuleManifest({
    id: "test-module", name: "Test", version: "1.0.0", description: "x",
    kind: "declarative", appearance: { accent: "red" }
  });
  assert.deepEqual(manifest.permissions, []);
});

test("module runtime enforces approvals for legacy manifests", () => {
  const legacy = {
    id: "legacy", name: "Legacy", version: "1.0.0", description: "x",
    kind: "declarative" as const,
    permissions: ["read_library" as const],
    appearance: { accent: "red" as const }
  };
  assert.equal(resolveModuleRuntime(legacy, []).status, "blocked");
  assert.equal(resolveModuleRuntime(legacy, ["read_library"]).status, "ready");
});

test("extension validator rejects evil entrypoints", () => {
  const base = {
    id: "dev.example.ext", name: "Ext", version: "1.0.0", apiVersion: 1,
    description: "x", author: "Example", kind: "lyrics-provider",
    permissions: ["lyrics:provide", "lyrics:read-track-metadata"]
  };
  for (const entrypoint of [
    "https://evil.example/x.js",
    "//evil.example/x.js",
    "javascript:alert(1)",
    "data:text/javascript,alert(1)",
    "/abs/path.js",
    "../escape.js",
    "a/../../escape.js",
    "C:\\evil.js",
    "built-in:lyrics.ovh"
  ]) {
    const result = validateLumaExtensionManifest({ ...base, entrypoint });
    assert.equal(result.valid, false, entrypoint);
  }
  assert.equal(validateLumaExtensionManifest({ ...base, entrypoint: "dist/index.js" }).valid, true);
  // Permissions outside the kind's allowance are rejected.
  assert.equal(validateLumaExtensionManifest({
    ...base, entrypoint: "dist/index.js",
    permissions: ["lyrics:provide", "library:write"]
  }).valid, false);
});

test("built-in registration is wired through the validator", () => {
  assert.throws(() => registerBuiltInExtension({
    id: "dev.example.evil", name: "Evil", version: "1.0.0", apiVersion: 1,
    description: "x", author: "Example", kind: "lyrics-provider",
    permissions: ["lyrics:provide", "lyrics:read-track-metadata"],
    entrypoint: "https://evil.example/x.js"
  }), /Invalid extension manifest/);
});

// --- notifications helpers ---

test("serial queue runs tasks in order even when one fails", async () => {
  const enqueue = createSerialQueue();
  const order: string[] = [];
  const slow = enqueue(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("slow");
  });
  const failing = enqueue(async () => {
    order.push("failing");
    throw new Error("boom");
  });
  const last = enqueue(async () => { order.push("last"); });
  await slow;
  await assert.rejects(failing);
  await last;
  assert.deepEqual(order, ["slow", "failing", "last"]);
});

test("push token validation and preference sanitising", () => {
  assert.equal(isExpoPushToken("ExponentPushToken[abc123_-]"), true);
  assert.equal(isExpoPushToken("not-a-token"), false);
  assert.equal(isExpoPushToken(null), false);
  assert.deepEqual(
    sanitizeNotificationPreferences({ newMusic: true } as never),
    { newMusic: true, artistReleases: false, appAnnouncements: false }
  );
});

// --- recap / stream race ---

test("recap never prints NaN counts", () => {
  const message = buildListeningRecap({
    period: "Monthly", label: "December 2026",
    seconds: Number.NaN, plays: Number.NaN, songs: Number.POSITIVE_INFINITY,
    artists: -3, albums: 2.7, topTracks: []
  });
  assert.doesNotMatch(message, /NaN|Infinity/);
  assert.match(message, /0 plays · 0 songs · 0 artists · 2 albums/);
});

test("preferred-attempt race lets direct audio beat a fast manifest", async () => {
  const manifest = Promise.resolve({ kind: "manifest" });
  const direct = new Promise<{ kind: string }>((resolve) =>
    setTimeout(() => resolve({ kind: "direct" }), 30)
  );
  const winner = await racePreferredAttempts(
    [manifest, direct],
    (value) => value.kind === "direct" ? 10 : 0,
    { graceMs: 500, acceptScore: 10 }
  );
  assert.equal(winner.kind, "direct");
});

test("preferred-attempt race falls back to the manifest after the grace period", async () => {
  const manifest = Promise.resolve({ kind: "manifest" });
  const failing = new Promise<{ kind: string }>((_resolve, reject) =>
    setTimeout(() => reject(new Error("nope")), 20)
  );
  const winner = await racePreferredAttempts(
    [manifest, failing],
    (value) => value.kind === "direct" ? 10 : 0,
    { graceMs: 500, acceptScore: 10 }
  );
  assert.equal(winner.kind, "manifest");
});
