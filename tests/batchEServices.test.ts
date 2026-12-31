import test from "node:test";
import assert from "node:assert/strict";
import { extractApplePlaylist, parsePlaylistLink, readPlaylistPageText } from "../services/playlistLink";
import { rankTracksForQuery } from "../services/searchRanking";
import { translateLyricLines } from "../services/lyricsTranslation";
import { useListeningStatsStore } from "../store/listeningStats";
import type { MusicTrack } from "../types/music";

const track = (id: string, title: string, artist: string, durationMs = 200_000): MusicTrack => ({
  id, title, artist, artwork: "", durationMs, source: "youtube_music", isStreamable: true
});

test("apple user playlist links (pl.u-) parse and rebuild a clean https URL", () => {
  assert.deepEqual(
    parsePlaylistLink("https://music.apple.com/in/playlist/my-mix/pl.u-AbC_123-xYz?l=en&token=secret"),
    { provider: "apple", id: "pl.u-AbC_123-xYz", fetchUrl: "https://music.apple.com/in/playlist/pl.u-AbC_123-xYz" }
  );
  // Credentials and query strings never ride along; http input is upgraded.
  assert.deepEqual(
    parsePlaylistLink("http://user:pass@music.apple.com/playlist/pl.123abc?x=1"),
    { provider: "apple", id: "pl.123abc", fetchUrl: "https://music.apple.com/us/playlist/pl.123abc" }
  );
});

test("playlist page read is bounded and cancels instead of buffering everything", async () => {
  let cancelled = false;
  const chunk = new Uint8Array(600_000).fill(97);
  const response = {
    body: {
      getReader: () => ({
        read: async () => ({ done: false, value: chunk }),
        cancel: async () => { cancelled = true; }
      })
    },
    text: async () => { throw new Error("must not buffer whole body"); }
  } as unknown as Response;
  const text = await readPlaylistPageText(response, 1_000_000);
  assert.equal(text.length, 1_000_000);
  assert.equal(cancelled, true);
});

test("apple extraction survives a huge serialized array (no spread RangeError)", () => {
  const songs = Array.from({ length: 200_000 }, (_, i) => ({ kind: "song", name: "Song " + i, artistName: "Artist" }));
  const html = `<script id="serialized-server-data" type="application/json">${JSON.stringify([{ items: songs }])}</script>`;
  const result = extractApplePlaylist(html);
  assert.ok(result.entries.length > 0);
});

test("search dedupe keeps distinct versions, drops true duplicates", () => {
  const ranked = rankTracksForQuery([
    track("radio", "Kesariya", "Arijit Singh", 210_000),
    track("extended", "Kesariya", "Arijit Singh", 320_000),
    track("dupe", "Kesariya", "Arijit Singh", 211_000)
  ], "Kesariya");
  assert.deepEqual(ranked.map((item) => item.id).sort(), ["extended", "radio"]);
});

test("translation keeps lines aligned via delimiter and survives partial failure", async () => {
  const originalFetch = globalThis.fetch;
  let call = 0;
  globalThis.fetch = (async (url: string) => {
    call += 1;
    const q = new URL(url).searchParams.get("q") ?? "";
    if (q.includes("Boom line")) throw new Error("network down");
    // Translated first line contains a newline; delimiter keeps alignment.
    const translated = q.split("\n␞\n").map((line) => "T:" + line.replace(" ", "\n")).join("\n␞\n");
    return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: translated } }), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await translateLyricLines(
      [
        { time: 0, text: "Alpha one unique" },
        { time: 1, text: "Beta two unique" }
      ],
      "hi"
    );
    assert.equal(result.length, 2);
    assert.ok(result[0].startsWith("T:Alpha"));
    assert.ok(result[1].startsWith("T:Beta"));

    // One batch fails, the other succeeds: partial results, no throw.
    // (Many unique lines force multiple batches.)
    const many = Array.from({ length: 24 }, (_, i) => ({
      time: i,
      text: i === 3 ? "Boom line unique" : `Filler line number ${i} with some extra words here`
    }));
    const partial = await translateLyricLines(many, "hi");
    assert.equal(partial.length, 24);
    assert.ok(partial.some((line) => line.startsWith("T:")));
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.ok(call > 0);
});

test("stats: 2x playback counts wall-clock seconds, background gaps count", () => {
  const store = useListeningStatsStore.getState();
  store.clearStats();
  store.beginTrack();
  const song = track("wall-clock-song", "Song", "Artist", 600_000);
  let now = 5_000_000;
  // 10 wall seconds at 2x: position advances 20s, listening is 10s.
  for (let step = 0; step <= 10; step += 1) {
    store.recordProgress(song, step * 2, true, now);
    now += 1000;
  }
  // Background gap: next tick 30 wall seconds later, position +30.
  now += 29_000;
  store.recordProgress(song, 50, true, now);
  store.recordProgress(song, 50, false, now + 1000);
  const days = Object.values(useListeningStatsStore.getState().days);
  const seconds = days.reduce((sum, day) => sum + day.seconds, 0);
  assert.ok(seconds >= 38 && seconds <= 42, `expected ~40s, got ${seconds}`);
  // 40s of listening passes the 30s play threshold exactly once.
  assert.equal(days.reduce((sum, day) => sum + day.plays, 0), 1);
  store.clearStats();
});
