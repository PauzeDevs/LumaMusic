import test from "node:test";
import assert from "node:assert/strict";
import { TtlCache, extractVisitorData, shouldRetryInnerTube } from "../services/searchFallback";

test("innerTube retry only for 403/429/5xx/timeout, once via fallback profile", () => {
  assert.equal(shouldRetryInnerTube(403, "failed (403)"), true);
  assert.equal(shouldRetryInnerTube(429, "failed (429)"), true);
  assert.equal(shouldRetryInnerTube(503, "failed (503)"), true);
  assert.equal(shouldRetryInnerTube(undefined, "request timed out"), true);
  assert.equal(shouldRetryInnerTube(400, "failed (400)"), false);
  assert.equal(shouldRetryInnerTube(404, "failed (404)"), false);
});
test("visitorData extraction", () => {
  assert.equal(extractVisitorData('{"visitorData":"CgtabcDEF123_-xyz"}'), "CgtabcDEF123_-xyz");
  assert.equal(extractVisitorData("<html>none</html>"), undefined);
});
test("ttl cache expires and evicts oldest", () => {
  const cache = new TtlCache<number>(1000, 2);
  cache.set("a", 1, 0); cache.set("b", 2, 0); cache.set("c", 3, 0);
  assert.equal(cache.get("a", 10), undefined);
  assert.equal(cache.get("c", 10), 3);
  assert.equal(cache.get("c", 2000), undefined);
});
