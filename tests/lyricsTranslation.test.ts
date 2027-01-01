import assert from "node:assert/strict";
import test from "node:test";
import { parseGtxTranslation, splitTranslatedBatch, translateLyricLines } from "../services/lyricsTranslation";

test("splitTranslatedBatch keeps lines aligned on the delimiter", () => {
  assert.deepEqual(splitTranslatedBatch("one\n␞\ntwo", 2), ["one", "two"]);
  assert.deepEqual(splitTranslatedBatch("one\ntwo", 2), ["one", "two"]);
  assert.deepEqual(splitTranslatedBatch("one", 2), ["one", null]);
});

test("parseGtxTranslation joins segments", () => {
  assert.equal(parseGtxTranslation([[["Hello ", "x"], ["world", "y"]], null, "pa"]), "Hello world");
  assert.equal(parseGtxTranslation(null), null);
  assert.equal(parseGtxTranslation([[]]), null);
});

test("falls back to GTX when MyMemory quota is exhausted", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    if (String(url).includes("mymemory")) {
      return new Response(JSON.stringify({ responseStatus: 429 }), { status: 429, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify([[["I loot the fair\n␞\nThey think they will crush me", "x"]], null, "pa"]), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const out = await translateLyricLines(
      [{ time: 1, text: "Mein rabb di raza ch rehk mela lutna" }, { time: 2, text: "Lagda ohna nu mainu dabb lenge" }],
      "en"
    );
    assert.deepEqual(out, ["I loot the fair", "They think they will crush me"]);
    assert.equal(urls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("persistent cache per song/language/line works offline", async () => {
  const { setLyricsTranslationStorage, translationCacheKey } = await import("../services/lyricsTranslation");
  const store = new Map<string, string>();
  const storage = {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => { store.set(k, v); },
    multiGet: async (ks: string[]) => ks.map((k) => [k, store.get(k) ?? null] as const),
    multiSet: async (ps: [string, string][]) => { for (const [k, v] of ps) store.set(k, v); }
  };
  const line = "Persistent cache unique line xyz";
  store.set(translationCacheKey("song1", "en", line), JSON.stringify({ source: line, translated: "Cached offline", savedAt: 1 }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
  try {
    const out = await translateLyricLines([{ time: 1, text: line }], "en", undefined, { songKey: "song1", storage });
    assert.deepEqual(out, ["Cached offline"]);
    // Different song does not reuse another song's entry.
    await assert.rejects(
      translateLyricLines([{ time: 1, text: line + " other" }], "en", undefined, { songKey: "song2", storage }),
      /could not translate/
    );
  } finally {
    globalThis.fetch = originalFetch;
    setLyricsTranslationStorage(undefined);
  }
});

test("quota failure is honest when both providers 429", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 429 })) as typeof fetch;
  try {
    await assert.rejects(
      translateLyricLines([{ time: 1, text: "Quota unique line abc" }], "en", undefined, { songKey: "q", storage: null }),
      /quota reached/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
