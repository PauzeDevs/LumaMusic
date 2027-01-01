import test from "node:test";
import assert from "node:assert/strict";
import { featureSummary } from "../services/automixAi";
import { redactCrashText } from "../services/crashLog";
import { bumpDataGeneration, getDataGeneration, isCurrentDataGeneration } from "../services/dataGeneration";
import {
  createDebouncedStateStorage,
  getPersistErrors,
  splitIntoShards,
  utf8ByteLength,
  type StorageBackend
} from "../store/persistedStorage";

function memoryBackend(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const backend: StorageBackend = {
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => { data.set(key, value); },
    removeItem: async (key) => { data.delete(key); },
    getAllKeys: async () => [...data.keys()],
    multiGet: async (keys) => keys.map((key) => [key, data.get(key) ?? null] as const),
    multiSet: async (pairs) => { pairs.forEach(([key, value]) => data.set(key, value)); },
    multiRemove: async (keys) => { keys.forEach((key) => data.delete(key)); }
  };
  return { data, backend };
}

const envelope = (value: string) => JSON.stringify({ state: { value }, version: 1 });

test("data generation invalidates writers that captured before a clear", () => {
  const captured = getDataGeneration();
  assert.equal(isCurrentDataGeneration(captured), true);
  bumpDataGeneration();
  assert.equal(isCurrentDataGeneration(captured), false);
  assert.equal(isCurrentDataGeneration(getDataGeneration()), true);
});

test("splitIntoShards bounds UTF-8 bytes and never splits surrogate pairs", () => {
  const value = "ਪੰਜਾਬੀ🎵".repeat(400);
  const chunks = splitIntoShards(value, 512);
  assert.equal(chunks.join(""), value);
  for (const chunk of chunks) assert.ok(utf8ByteLength(chunk) <= 512, `${utf8ByteLength(chunk)} > 512`);
});

test("library-sized payloads shard into bounded entries and read back whole", async () => {
  const { data, backend } = memoryBackend();
  const storage = createDebouncedStateStorage({
    name: "lane4-shard", maxBytes: 1_000_000, debounceMs: 1, backend, shardBytes: 4_000
  });
  const payload = envelope("x".repeat(50_000));
  await storage.setItem("lib", payload);
  await storage.flush();
  const manifest = JSON.parse(data.get("lib")!);
  assert.equal(manifest.__lumaShards, 1);
  assert.ok(manifest.chunks > 5);
  for (const [key, value] of data) {
    if (key !== "lib") assert.ok(utf8ByteLength(value) <= 4_000, `${key} too large`);
  }
  const reread = createDebouncedStateStorage({
    name: "lane4-shard-read", maxBytes: 1_000_000, backend, shardBytes: 4_000
  });
  assert.equal(await reread.getItem("lib"), payload);
});

test("a torn sharded copy resets visibly and backs up its manifest", async () => {
  const { data, backend } = memoryBackend();
  const writer = createDebouncedStateStorage({
    name: "lane4-torn-write", maxBytes: 1_000_000, debounceMs: 1, backend, shardBytes: 2_000
  });
  await writer.setItem("lib", envelope("y".repeat(10_000)));
  await writer.flush();
  const manifestRaw = data.get("lib")!;
  const shardKey = [...data.keys()].find((key) => key.includes("#shard:"))!;
  data.delete(shardKey);
  const reader = createDebouncedStateStorage({
    name: "lane4-torn-read", maxBytes: 1_000_000, backend, shardBytes: 2_000
  });
  assert.equal(await reader.getItem("lib"), null);
  assert.equal(data.get("lib.corrupt-backup"), manifestRaw);
  assert.equal(data.has("lib"), false);
  const error = getPersistErrors().find((entry) => entry.store === "lane4-torn-read");
  assert.match(error?.message ?? "", /storage shard was missing/);
});

test("over-budget payloads fail visibly with sizes, keeping the last saved copy", async () => {
  const { data, backend } = memoryBackend({ lib: envelope("ok") });
  const storage = createDebouncedStateStorage({
    name: "lane4-cap", maxBytes: 1_000, debounceMs: 1, backend, shardBytes: 500
  });
  await storage.setItem("lib", envelope("z".repeat(5_000)));
  await storage.flush();
  assert.equal(data.get("lib"), envelope("ok"));
  const error = getPersistErrors().find((entry) => entry.store === "lane4-cap");
  assert.match(error?.message ?? "", /too large to save safely/);
  assert.match(error?.message ?? "", /MB budget/);
});

test("a debounced write queued before a clear never lands", async () => {
  const { data, backend } = memoryBackend();
  const storage = createDebouncedStateStorage({
    name: "lane4-gen-pending", maxBytes: 100_000, debounceMs: 60_000, backend
  });
  void storage.setItem("lib", envelope("pre-clear"));
  bumpDataGeneration();
  await storage.flush();
  assert.equal(data.has("lib"), false);
});

test("a write already in the chain before a clear is dropped at execution", async () => {
  const data = new Map<string, string>();
  let releaseFirst!: () => void;
  const firstWriteGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let writes = 0;
  const backend: StorageBackend = {
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      writes += 1;
      if (writes === 1) await firstWriteGate;
      data.set(key, value);
    },
    removeItem: async (key) => { data.delete(key); }
  };
  const storage = createDebouncedStateStorage({
    name: "lane4-gen-chain", maxBytes: 100_000, debounceMs: 1, backend
  });
  void storage.setItem("first", envelope("1"));
  const firstFlush = storage.flush();
  void storage.setItem("second", envelope("pre-clear"));
  const secondFlush = storage.flush();
  bumpDataGeneration();
  releaseFirst();
  await Promise.all([firstFlush, secondFlush]);
  assert.equal(data.has("second"), false, "pre-clear chained write must not resurrect data");
});

test("crash redaction strips OpenRouter keys, JWTs and legacy push tokens", () => {
  const text = [
    "key sk-or-v1-abcdef0123456789abcdef",
    "jwt eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJzdXBhYmFzZSJ9.signaturepart123",
    "token ExponentPushToken[abcdefghij0123456789]"
  ].join("\n");
  const redacted = redactCrashText(text);
  assert.doesNotMatch(redacted, /sk-or-/);
  assert.doesNotMatch(redacted, /eyJ/);
  assert.doesNotMatch(redacted, /ExponentPushToken\[/);
  assert.match(redacted, /\[redacted-key\]/);
  assert.match(redacted, /\[redacted-jwt\]/);
  assert.match(redacted, /\[redacted-push-token\]/);
});

test("OpenRouter receives only BPM, musical key and energy", () => {
  const summary = featureSummary({
    title: "Secret Title",
    artist: "Secret Artist",
    genre: "Punjabi",
    durationSeconds: 213,
    bpm: 99,
    musicalKey: "A minor",
    energy: 0.8
  } as never);
  assert.deepEqual(Object.keys(summary).sort(), ["bpm", "energy", "musicalKey"]);
  assert.doesNotMatch(JSON.stringify(summary), /Secret|Punjabi|213/);
});
