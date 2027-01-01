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
