import assert from "node:assert/strict";
import test from "node:test";
import { clearMuzoCache, invalidateMuzoCache, isPlausibleMuzoKey, MuzoError, resolveMuzoLossless, type MuzoFetch } from "../services/muzoLossless";

const KEY = "muzo_live_" + "a".repeat(48);
const ID = "R-hYM3BqTbA";
const FLAC = "https://broken-sunset-356a.veltrix620.workers.dev/muzo/cdn/flac/lossless/R-hYM3BqTbA";

function fakeFetch(handler: (url: string) => { status: number; body?: unknown; remaining?: string }) {
  const calls: string[] = [];
  const fetchFn: MuzoFetch = async (url) => {
    calls.push(url);
    const result = handler(url);
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      headers: { get: (name) => (name.toLowerCase() === "x-ratelimit-remaining" ? result.remaining ?? null : null) },
      json: async () => result.body ?? {}
    };
  };
  return { calls, fetchFn };
}

test("key shape validation", () => {
  assert.equal(isPlausibleMuzoKey(KEY), true);
  assert.equal(isPlausibleMuzoKey("muzo_app_" + "b".repeat(24)), true);
  assert.equal(isPlausibleMuzoKey("hello"), false);
  assert.equal(isPlausibleMuzoKey(""), false);
  assert.equal(isPlausibleMuzoKey(null), false);
});

test("resolves FLAC and caches so quota is spent once", async () => {
  clearMuzoCache();
  const { calls, fetchFn } = fakeFetch(() => ({ status: 200, body: { url: FLAC, format: "flac", quality: "lossless_24bit" }, remaining: "97" }));
  const first = await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(first.url, FLAC);
  assert.equal(first.format, "flac");
  assert.equal(first.remainingToday, 97);
  // Tier name is not a measurement: no invented bit depth.
  assert.equal(first.bitDepth, undefined);
  const second = await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(second.url, FLAC);
  assert.equal(calls.length, 1);
});

test("real bit depth / sample rate pass through when reported", async () => {
  clearMuzoCache();
  const { fetchFn } = fakeFetch(() => ({ status: 200, body: { url: FLAC, bitDepth: 24, sampleRateHz: 48000 } }));
  const stream = await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(stream.bitDepth, 24);
  assert.equal(stream.sampleRateHz, 48000);
});

test("no key / bad id never calls the API", async () => {
  clearMuzoCache();
  const { calls, fetchFn } = fakeFetch(() => ({ status: 200, body: { url: FLAC } }));
  await assert.rejects(resolveMuzoLossless(ID, null, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "no-key");
  await assert.rejects(resolveMuzoLossless("short", KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "not-found");
  assert.equal(calls.length, 0);
});

test("429 quota is remembered, not retried", async () => {
  clearMuzoCache();
  const { calls, fetchFn } = fakeFetch(() => ({ status: 429 }));
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "quota");
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "quota");
  assert.equal(calls.length, 1);
});

test("404 queues ingest for free and remembers not-found", async () => {
  clearMuzoCache();
  const { calls, fetchFn } = fakeFetch((url) => ({ status: url.includes("/stream/add") ? 200 : 404 }));
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "not-found");
  assert.ok(calls.some((url) => url.includes("/api/v1/stream/add")));
  const before = calls.length;
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "not-found");
  assert.equal(calls.length, before);
});

test("401 is remembered per key; a new key retries", async () => {
  clearMuzoCache();
  let status = 401;
  const { calls, fetchFn } = fakeFetch(() => ({ status, body: { url: FLAC } }));
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "invalid-key");
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "invalid-key");
  assert.equal(calls.length, 1);
  status = 200;
  const stream = await resolveMuzoLossless(ID, "muzo_live_" + "c".repeat(48), fetchFn);
  assert.equal(stream.url, FLAC);
  assert.equal(calls.length, 2);
});

test("rejects non-FLAC / untrusted URLs in the response", async () => {
  clearMuzoCache();
  const { fetchFn } = fakeFetch(() => ({ status: 200, body: { url: "https://evil.example/track.mp3" } }));
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "bad-response");
});

test("network failure is a typed error", async () => {
  clearMuzoCache();
  const fetchFn: MuzoFetch = async () => { throw new Error("offline"); };
  await assert.rejects(resolveMuzoLossless(ID, KEY, fetchFn), (e: unknown) => e instanceof MuzoError && e.kind === "network");
});

test("invalidateMuzoCache forces a fresh resolve instead of the dead cached URL", async () => {
  clearMuzoCache();
  const { calls, fetchFn } = fakeFetch(() => ({ status: 200, body: { url: FLAC } }));
  await resolveMuzoLossless(ID, KEY, fetchFn);
  await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(calls.length, 1);
  invalidateMuzoCache(ID);
  await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(calls.length, 2);
});

test("counterpart retry reads nested/snake_case metadata fields", async () => {
  clearMuzoCache();
  const counterpart = "counterpar1";
  const { calls, fetchFn } = fakeFetch((url) => {
    if (url.includes("/metadata")) return { status: 200, body: { data: { song_id: counterpart } } };
    if (url.includes(`id=${counterpart}`)) return { status: 200, body: { data: { flac_url: FLAC } } };
    return { status: 404 };
  });
  const stream = await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(stream.url, FLAC);
  assert.ok(calls.some((url) => url.includes("/metadata")));
});

test("FLAC-looking CDN paths are accepted, non-FLAC still rejected", async () => {
  clearMuzoCache();
  const altFlac = "https://cdn.example.net/flac/lossless/R-hYM3BqTbA.flac";
  const { fetchFn } = fakeFetch(() => ({ status: 200, body: { url: altFlac } }));
  const stream = await resolveMuzoLossless(ID, KEY, fetchFn);
  assert.equal(stream.url, altFlac);
});
