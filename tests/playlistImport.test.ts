import test from "node:test";
import assert from "node:assert/strict";
import { parsePlaylistExport } from "../services/playlistImport";

test("parses quoted CSV fields containing commas", () => {
  assert.deepEqual(parsePlaylistExport('Track Name,Artist Name\n"Hello, world","Artist, feat. Guest"'), [
    { title: "Hello, world", artist: "Artist, feat. Guest" }
  ]);
});

test("parses escaped quotes and quoted newlines", () => {
  assert.deepEqual(parsePlaylistExport('Title,Artist\n"The \"\"Live\"\" Song","Artist\nName"'), [
    { title: 'The "Live" Song', artist: "Artist\nName" }
  ]);
});

test("supports BOM-prefixed Spotify-style CSV headers", () => {
  assert.deepEqual(parsePlaylistExport('\uFEFFTrack Name,Artist Name(s)\nSong,Artist'), [
    { title: "Song", artist: "Artist" }
  ]);
});

test("supports tab-separated exports", () => {
  assert.deepEqual(parsePlaylistExport("Track Name\tArtist\nSong\tArtist"), [
    { title: "Song", artist: "Artist" }
  ]);
});

test("deduplicates entries and caps imported tracks at 100", () => {
  const rows = ["Track Name,Artist", ...Array.from({ length: 120 }, (_, index) => `Song ${index},Artist`), "Song 0,Artist"];
  const result = parsePlaylistExport(rows.join("\n"));
  assert.equal(result.length, 100);
  assert.equal(result[0].title, "Song 0");
});

test("rejects an unfinished quoted CSV field instead of treating it as a loose text list", () => {
  assert.throws(
    () => parsePlaylistExport('Track Name,Artist\n"Unfinished song,Artist'),
    /unfinished quoted field/i
  );
});

test("rejects exports larger than the documented size limit", () => {
  assert.throws(() => parsePlaylistExport("x".repeat(512 * 1024 + 1)), /512 KB/i);
});

test("continues to parse plain title and artist lists", () => {
  assert.deepEqual(parsePlaylistExport("Song One - Artist One\nSong Two — Artist Two"), [
    { title: "Song One", artist: "Artist One" },
    { title: "Song Two", artist: "Artist Two" }
  ]);
});
