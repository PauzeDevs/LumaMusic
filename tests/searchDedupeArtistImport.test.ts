import test from "node:test";
import assert from "node:assert/strict";
import { splitArtistCredits, cleanArtistCredit, isCreditableArtistName } from "../services/artistCredits";
import { backfillTrackArtists, artworkIdentityKey, normalizeTrackTitle } from "../services/artistBackfill";
import { dedupeSameSongs, mergeArtistCredits, normalizeSongTitle, parseTrackByline } from "../services/youtubeMusicParsing";
import { collectSearchPages } from "../services/searchPagination";
import { editorialTracklist } from "../services/editorialTracks";
import { parsePlaylistExportDetailed } from "../services/playlistImport";
import { isConfidentMatch, rankCandidates, versionMarkerMismatch } from "../services/playlistMatch";
import type { MusicTrack } from "../types/music";

const track = (id: string, title: string, artist: string, durationMs = 200_000): MusicTrack => ({
  id, title, artist, artwork: "", durationMs, source: "youtube_music", isStreamable: true
});

// 18: artist splitting must not tear band names apart.
test("band names survive credit splitting", () => {
  assert.deepEqual(splitArtistCredits("X Ambassadors"), ["X Ambassadors"]);
  assert.deepEqual(splitArtistCredits("Simon & Garfunkel"), ["Simon & Garfunkel"]);
  assert.deepEqual(splitArtistCredits("Earth, Wind & Fire"), ["Earth, Wind & Fire"]);
  assert.deepEqual(splitArtistCredits("Earth Wind & Fire"), ["Earth Wind & Fire"]);
  assert.deepEqual(splitArtistCredits("Echo & the Bunnymen"), ["Echo & the Bunnymen"]);
  assert.deepEqual(splitArtistCredits("Lil Nas X"), ["Lil Nas X"]);
  assert.deepEqual(splitArtistCredits("Tyler, The Creator"), ["Tyler, The Creator"]);
  assert.deepEqual(splitArtistCredits("Above & Beyond"), ["Above & Beyond"]);
  assert.deepEqual(splitArtistCredits("Tyler, The Creator, Kali Uchis"), ["Tyler, The Creator", "Kali Uchis"]);
  assert.deepEqual(splitArtistCredits("Cheema Y & Gur Sidhu"), ["Cheema Y", "Gur Sidhu"]);
  assert.deepEqual(splitArtistCredits("A x B"), ["A", "B"]);
  assert.deepEqual(splitArtistCredits("Simon & Garfunkel, Paul Simon"), ["Simon & Garfunkel", "Paul Simon"]);
  assert.equal(mergeArtistCredits("Unknown Artist", ["Simon & Garfunkel"]), "Simon & Garfunkel");
});

// 13: combined Unknown credits split/clean.
test("combined placeholder credits clean to real names", () => {
  assert.equal(cleanArtistCredit("Unknown Artist, Cheema Y"), "Cheema Y");
  assert.equal(isCreditableArtistName("Unknown Artist, Cheema Y"), false);
  assert.equal(isCreditableArtistName("Cheema Y"), true);
  const [row] = backfillTrackArtists(
    [{ id: "1", title: "Luxury", artist: "Unknown Artist, Cheema Y" }], []
  );
  assert.equal(row.artist, "Cheema Y");
});

// 13: namespaced IDs — a local id equal to a video id must not heal.
test("backfill identity keys are namespaced", () => {
  const donor = {
    id: "youtube:ABCDEFGHIJK", title: "Song", artist: "Real Artist",
    source: "youtube_music", sourceTrackId: "ABCDEFGHIJK", youtubeVideoId: "ABCDEFGHIJK"
  };
  const local = { id: "ABCDEFGHIJK", title: "Other", artist: "Unknown Artist", source: "local" };
  const [row] = backfillTrackArtists([local], [donor]);
  assert.equal(row.artist, "Unknown Artist");
  const ytCopy = { id: "whatever", title: "Other", artist: "Unknown Artist", youtubeVideoId: "ABCDEFGHIJK" };
  const [healed] = backfillTrackArtists([ytCopy], [donor]);
  assert.equal(healed.artist, "Real Artist");
});

// 13: two corroborators, size-insensitive artwork, Unicode titles.
test("title backfill needs two corroborators", () => {
  const donor = {
    id: "d", title: "Luxury", artist: "Cheema Y",
    artwork: "https://lh3.googleusercontent.com/abc=w1200-h1200-l90-rj",
    durationMs: 214_000, album: "Area 51"
  };
  const oneSignal = {
    id: "u1", title: "Luxury", artist: "Unknown Artist",
    artwork: "", durationMs: 214_500, album: ""
  };
  const twoSignals = {
    id: "u2", title: "Luxury", artist: "Unknown Artist",
    artwork: "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj",
    durationMs: 214_500, album: ""
  };
  const [a, b] = backfillTrackArtists([oneSignal, twoSignals], [donor]);
  assert.equal(a.artist, "Unknown Artist");
  assert.equal(b.artist, "Cheema Y");
  assert.equal(
    artworkIdentityKey("https://i.ytimg.com/vi/ABCDEFGHIJK/maxresdefault.jpg"),
    artworkIdentityKey("https://i.ytimg.com/vi/ABCDEFGHIJK/hqdefault.jpg")
  );
  assert.notEqual(normalizeTrackTitle("사랑의 노래"), "");
  assert.notEqual(normalizeTrackTitle("காதல் பாடல்"), "");
});

// 14/15: pagination counts post-filter items toward the limit.
test("search pagination fills to limit after post-filter drops", async () => {
  const pages: Record<string, { items: { id: string; keep: boolean }[]; continuationTokens: string[] }> = {
    p2: {
      items: Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, keep: i % 2 === 0 })),
      continuationTokens: ["p3"]
    },
    p3: {
      items: Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, keep: true })),
      continuationTokens: []
    }
  };
  const first = {
    items: Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, keep: i % 2 === 0 })),
    continuationTokens: ["p2"]
  };
  const collected = await collectSearchPages(first, 12, async (token) => pages[token], 6,
    (items) => items.filter((item) => item.keep).length);
  assert.ok(collected.filter((item) => item.keep).length >= 12);
});

// 15: Top 50 fill post editorial filter.
test("editorial tracklist fills to 50 from over-fetched results", () => {
  const songs = Array.from({ length: 60 }, (_, i) => track(`s${i}`, `Song ${i}`, "Artist"));
  const compilations = Array.from({ length: 10 }, (_, i) =>
    track(`c${i}`, `Top 50 Global Mix ${i}`, "Various", 3_600_000));
  const list = editorialTracklist([...compilations, ...songs], 50);
  assert.equal(list.length, 50);
});

// 16: dedupe never merges different artists on duration; non-Latin works.
test("dedupe keeps same-title different-artist songs even with equal duration", () => {
  const deduped = dedupeSameSongs([
    { title: "Luxury", artist: "Cheema Y", durationMs: 214_000 },
    { title: "Luxury", artist: "Someone Else", durationMs: 214_500 }
  ]);
  assert.equal(deduped.length, 2);
  const punjabi = dedupeSameSongs([
    { title: "ਪੁੱਲ ਅੱਪ", artist: "ਚੀਮਾ", durationMs: 180_000 },
    { title: "ਪੁੱਲ ਅੱਪ", artist: "ਚੀਮਾ", durationMs: 181_000 },
    { title: "ਪੁੱਲ ਅੱਪ", artist: "ਹੋਰ", durationMs: 180_500 }
  ]);
  assert.equal(punjabi.length, 2);
  assert.notEqual(normalizeSongTitle("사랑의 노래"), "");
  // Unknown copy with two credited artists for the title: ambiguous, kept.
  const ambiguous = dedupeSameSongs([
    { title: "505", artist: "Arctic Monkeys", durationMs: 253_000 },
    { title: "505", artist: "Someone Else", durationMs: 180_000 },
    { title: "505", artist: "Unknown Artist", durationMs: 253_000 }
  ]);
  assert.equal(ambiguous.length, 3);
});

// 17: album/genre parsed from byline; linked runs authoritative.
test("byline parsing yields artist, album and genre", () => {
  const byline = { runs: [{ text: "Song • Cheema Y • Area 51 • 3:13" }] };
  assert.deepEqual(parseTrackByline(byline), { artist: "Cheema Y", album: "Area 51", genre: "" });
  const linked = parseTrackByline(
    { runs: [{ text: "Song • Simon & Garfunkel • Bridge Over Troubled Water • 4:52" }] },
    ["Simon & Garfunkel"]
  );
  assert.deepEqual(linked, { artist: "Simon & Garfunkel", album: "Bridge Over Troubled Water", genre: "" });
  const genre = parseTrackByline({ runs: [{ text: "Song • Cheema Y • My Album • Hip-Hop • 3:00" }] });
  assert.equal(genre.album, "My Album");
  assert.equal(genre.genre, "Hip-Hop");
});

// 19: repeats/order/cap in export parsing.
test("import preserves repeats and order, reports truncation", () => {
  const rows = ["Track Name,Artist", "Pull Up,Cheema Y", "Brownie,Cheema Y", "Pull Up,Cheema Y"];
  const result = parsePlaylistExportDetailed(rows.join("\n"));
  assert.deepEqual(result.entries.map((e) => e.title), ["Pull Up", "Brownie", "Pull Up"]);
  const big = ["Track Name,Artist", ...Array.from({ length: 301 }, (_, i) => `Song ${i},Artist`)];
  const capped = parsePlaylistExportDetailed(big.join("\n"));
  assert.equal(capped.entries.length, 300);
  assert.equal(capped.totalFound, 301);
  assert.equal(capped.truncated, true);
});

// 19: duration/version match gates.
test("import matching gates duration and version mismatches", () => {
  const entry = { title: "Pull Up", artist: "Cheema Y", durationMs: 180_000 };
  const live = track("1", "Pull Up (Live)", "Cheema Y", 180_000);
  const long = track("2", "Pull Up", "Cheema Y", 300_000);
  const studio = track("3", "Pull Up", "Cheema Y", 181_000);
  assert.equal(versionMarkerMismatch(entry.title, live.title), true);
  assert.equal(isConfidentMatch(entry, rankCandidates(entry, [live])[0]), false);
  assert.equal(isConfidentMatch(entry, rankCandidates(entry, [long])[0]), false);
  assert.equal(isConfidentMatch(entry, rankCandidates(entry, [studio])[0]), true);
  assert.equal(rankCandidates(entry, [live, studio])[0].track.id, "3");
});
