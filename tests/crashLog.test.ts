import test from "node:test";
import assert from "node:assert/strict";
import {
  appendCappedLog,
  CRASH_LOG_FILENAME,
  CRASH_LOG_MAX_CHARS,
  describeError,
  formatCrashEntry,
  hasPendingCrashLog
} from "../services/crashLog";

test("crash log filename is the shared native/JS file", () => {
  assert.equal(CRASH_LOG_FILENAME, "crash-log.txt");
  assert.ok(CRASH_LOG_MAX_CHARS > 0);
});

test("formatCrashEntry records kind, timestamp, message and stack", () => {
  const error = new Error("decoder exploded");
  const entry = formatCrashEntry("js-fatal", error, { timestamp: new Date("2026-12-31T05:30:00.000Z") });
  assert.match(entry, /^\[2026-12-31T05:30:00\.000Z\] js-fatal: Error: decoder exploded/);
  assert.match(entry, /decoder exploded/);
  assert.ok(entry.includes(error.stack!.split("\n")[1].trim().slice(0, 10)) || entry.length > 80);
});

test("formatCrashEntry includes the React component stack when given", () => {
  const entry = formatCrashEntry("render", new TypeError("bad render"), {
    timestamp: new Date("2026-12-31T05:30:00.000Z"),
    componentStack: "\n    at NowPlayingScreen"
  });
  assert.match(entry, /render: TypeError: bad render/);
  assert.match(entry, /Component stack:\n {4}at NowPlayingScreen/);
});

test("describeError handles non-Error rejection reasons", () => {
  assert.deepEqual(describeError("plain string"), { name: "Error", message: "plain string", stack: null });
  assert.equal(describeError({ message: "object reason", name: "Custom" }).message, "object reason");
  assert.equal(describeError({ message: "object reason", name: "Custom" }).name, "Custom");
  assert.equal(describeError(undefined).message, "undefined");
  assert.equal(describeError(null).message, "null");
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(typeof describeError(circular).message, "string");
});

test("appendCappedLog appends entries separated and newline-terminated", () => {
  const log = appendCappedLog("", "first crash");
  assert.equal(log, "first crash\n");
  const next = appendCappedLog(log, "second crash");
  assert.equal(next, "first crash\n---\nsecond crash\n");
});

test("appendCappedLog drops oldest whole entries to stay under the cap", () => {
  const cap = 300;
  let log = "";
  for (let i = 0; i < 20; i += 1) {
    log = appendCappedLog(log, `crash-${i} ${"x".repeat(40)}`, cap);
    assert.ok(log.length <= cap + 1, `log length ${log.length} exceeds cap`);
  }
  assert.match(log, /crash-19/, "newest entry is kept");
  assert.doesNotMatch(log, /crash-0 /, "oldest entries are dropped");
  // No partial entry at the head: the log starts at an entry boundary.
  assert.match(log, /^crash-\d+ /);
});

test("appendCappedLog truncates a single oversized entry, keeping its header", () => {
  const entry = "[2026-12-31T05:30:00.000Z] native: boom\n" + "stack line\n".repeat(5000);
  const log = appendCappedLog("", entry, 1000);
  assert.ok(log.length <= 1001);
  assert.match(log, /^\[2026-12-31T05:30:00\.000Z\] native: boom/);
  assert.match(log, /\[crash log truncated\]/);
});

test("hasPendingCrashLog only prompts for a non-empty log", () => {
  assert.equal(hasPendingCrashLog(null), false);
  assert.equal(hasPendingCrashLog(undefined), false);
  assert.equal(hasPendingCrashLog(""), false);
  assert.equal(hasPendingCrashLog("  \n"), false);
  assert.equal(hasPendingCrashLog("[2026-12-31] js-fatal: Error: boom\n"), true);
});

test("crash entries redact signed URLs, keys and local paths", async () => {
  const { redactCrashText } = await import("../services/crashLog");
  const signed = "https://rr1---sn-x.googlevideo.com/videoplayback?expire=1&sig=SECRET&key=abc";
  const entry = formatCrashEntry(
    "native",
    new Error(`ExoPlayer failed ${signed} Authorization: Bearer muzo_live_${"a".repeat(48)} at /data/user/0/dev.pauze/files/music/song.flac`),
    { timestamp: new Date("2026-12-31T05:30:00.000Z") }
  );
  assert.ok(!entry.includes("SECRET"), "signature gone");
  assert.ok(!entry.includes("muzo_live_"), "key gone");
  assert.ok(!entry.includes("/data/user"), "path gone");
  assert.match(entry, /googlevideo\.com\/\[redacted-url\]/);
  assert.equal(redactCrashText("plain decoder error"), "plain decoder error");
});
