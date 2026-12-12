import test from "node:test";
import assert from "node:assert/strict";
import { collectSearchPages } from "../services/searchPagination";

test("collects continuation pages until the requested result count", async () => {
  const requested: string[] = [];
  const result = await collectSearchPages(
    { items: [{ id: "a" }, { id: "b" }], continuationTokens: ["next-1"] },
    4,
    async (token) => {
      requested.push(token);
      return { items: [{ id: "b" }, { id: "c" }, { id: "d" }], continuationTokens: ["next-2"] };
    }
  );
  assert.deepEqual(result.map((item) => item.id), ["a", "b", "c", "d"]);
  assert.deepEqual(requested, ["next-1"]);
});

test("deduplicates repeated tokens and result IDs", async () => {
  const requested: string[] = [];
  const result = await collectSearchPages(
    { items: [{ id: "a" }], continuationTokens: ["same"] },
    10,
    async (token) => {
      requested.push(token);
      return { items: [{ id: "a" }, { id: "b" }], continuationTokens: ["same"] };
    }
  );
  assert.deepEqual(result.map((item) => item.id), ["a", "b"]);
  assert.deepEqual(requested, ["same"]);
});

test("stops when a page has no continuation", async () => {
  let calls = 0;
  const result = await collectSearchPages(
    { items: [{ id: "a" }], continuationTokens: ["next"] },
    10,
    async () => { calls += 1; return { items: [], continuationTokens: [] }; }
  );
  assert.deepEqual(result.map((item) => item.id), ["a"]);
  assert.equal(calls, 1);
});

test("caps page traversal and rejects invalid result limits", async () => {
  let calls = 0;
  const result = await collectSearchPages(
    { items: [], continuationTokens: ["1"] },
    100,
    async (token) => {
      calls += 1;
      return { items: [{ id: token }], continuationTokens: [String(calls + 1)] };
    },
    3
  );
  assert.equal(calls, 2);
  assert.equal(result.length, 2);
  assert.deepEqual(await collectSearchPages({ items: [{ id: "x" }], continuationTokens: [] }, -1, async () => ({ items: [], continuationTokens: [] })), []);
});
