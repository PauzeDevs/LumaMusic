import test from "node:test";
import assert from "node:assert/strict";
import { formatBytes, isManagedLocalAudioUri, totalLocalAudioBytes } from "../services/localStorage";

test("formats byte counts with readable binary units", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(1024 * 1024 * 2.5), "2.5 MB");
  assert.equal(formatBytes(Number.NaN), "0 B");
});

test("totals unique local files and ignores invalid sizes", () => {
  assert.equal(totalLocalAudioBytes([
    { uri: "file:///music/a.mp3", sizeBytes: 100 }, { uri: "file:///music/a.mp3", sizeBytes: 100 },
    { uri: "file:///music/b.flac", sizeBytes: 250 }, { uri: "file:///music/c.ogg", sizeBytes: null },
    { uri: "file:///music/d.wav", sizeBytes: -20 }
  ]), 350);
});

test("only permits deletion inside the managed music folder", () => {
  assert.equal(isManagedLocalAudioUri("file:///data/files/music/song.mp3", "file:///data/files/"), true);
  assert.equal(isManagedLocalAudioUri("file:///data/files/other/song.mp3", "file:///data/files/"), false);
  assert.equal(isManagedLocalAudioUri("file:///data/files/music/sub/song.mp3", "file:///data/files/"), false);
  assert.equal(isManagedLocalAudioUri("file:///data/files/music/../prefs.json", "file:///data/files/"), false);
  assert.equal(isManagedLocalAudioUri("file:///data/files/music/song.mp3", null), false);
});
