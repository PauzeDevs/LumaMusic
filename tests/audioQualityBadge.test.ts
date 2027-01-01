import test from "node:test";
import assert from "node:assert/strict";
import {
  codecDisplayName,
  formatAudioQualityBadge,
  localFileMimeType
} from "../services/audioQualityBadge";

test("codec mapping covers every playable type", () => {
  assert.equal(codecDisplayName('audio/mp4; codecs="mp4a.40.2"'), "AAC");
  assert.equal(codecDisplayName('audio/webm; codecs="opus"'), "Opus");
  assert.equal(codecDisplayName('audio/ogg; codecs="vorbis"'), "Vorbis");
  assert.equal(codecDisplayName("audio/mpeg"), "MP3");
  assert.equal(codecDisplayName("audio/flac"), "FLAC");
  assert.equal(codecDisplayName("audio/wav"), "WAV");
  assert.equal(codecDisplayName('audio/mp4; codecs="alac"'), "ALAC");
  assert.equal(codecDisplayName("audio/ogg"), "Ogg");
  assert.equal(codecDisplayName("application/x-mpegURL"), "Streaming");
  assert.equal(codecDisplayName("audio/*"), null);
  assert.equal(codecDisplayName(null), null);
});

test("lossless badge only for verified lossless label, with real detail", () => {
  assert.equal(
    formatAudioQualityBadge({ label: "Lossless", codec: "audio/flac", bitDepth: 24, sampleRateHz: 96000 })?.text,
    "Lossless FLAC · 24-bit / 96 kHz"
  );
  assert.equal(
    formatAudioQualityBadge({ label: "Lossless", codec: "audio/flac" })?.text,
    "Lossless FLAC"
  );
  // A FLAC codec without the verified lossless label is just FLAC.
  assert.equal(
    formatAudioQualityBadge({ label: "Unknown", codec: "audio/flac", note: "Local file" })?.text,
    "FLAC"
  );
});

test("lossy badges show codec and reported bitrate only", () => {
  assert.equal(
    formatAudioQualityBadge({ label: "Standard", codec: 'audio/mp4; codecs="mp4a.40.2"', bitrateKbps: 128 })?.text,
    "AAC · 128 kbps"
  );
  assert.equal(
    formatAudioQualityBadge({ label: "HD", codec: 'audio/webm; codecs="opus"', bitrateKbps: 160 })?.text,
    "Opus · 160 kbps"
  );
  assert.equal(
    formatAudioQualityBadge({ label: "Standard", codec: "audio/mpeg", bitrateKbps: 320 })?.text,
    "MP3 · 320 kbps"
  );
  // No bitrate reported: no invented number.
  assert.equal(
    formatAudioQualityBadge({ label: "Unknown", codec: 'audio/ogg; codecs="vorbis"' })?.text,
    "Vorbis"
  );
});

test("unknown quality is generic streaming or nothing, never fake numbers", () => {
  assert.equal(formatAudioQualityBadge({ label: "Unknown", codec: "audio/*" })?.text, "Streaming");
  assert.equal(formatAudioQualityBadge({ label: "Unknown", codec: null, bitrateKbps: 96 })?.text, "Streaming · 96 kbps");
  assert.equal(formatAudioQualityBadge(null), null);
  assert.equal(formatAudioQualityBadge(undefined), null);
  assert.equal(
    formatAudioQualityBadge({ label: "Unknown", codec: null, note: "Local file" }),
    null
  );
});

test("local file format comes from extension, without quality claims", () => {
  assert.equal(localFileMimeType("file:///music/song.MP3"), "audio/mpeg");
  assert.equal(localFileMimeType("file:///music/song.flac?x=1"), "audio/flac");
  assert.equal(localFileMimeType("file:///music/song.unknown"), null);
  assert.equal(localFileMimeType(null), null);
  const badge = formatAudioQualityBadge({
    label: "Unknown",
    codec: localFileMimeType("file:///music/song.mp3"),
    note: "Local file"
  });
  assert.equal(badge?.text, "MP3");
  assert.match(badge?.accessibilityLabel ?? "", /local file/);
});
