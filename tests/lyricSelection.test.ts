import test from "node:test";
import assert from "node:assert/strict";
import { buildLyricShareText, contiguousSelection } from "../services/lyricSelection";
test("contiguous selection both directions, capped at six", () => {
  assert.deepEqual(contiguousSelection(2, 4, 20), [2, 3, 4]);
  assert.deepEqual(contiguousSelection(4, 2, 20), [2, 3, 4]);
  assert.deepEqual(contiguousSelection(0, 19, 20), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(contiguousSelection(19, 0, 20), [14, 15, 16, 17, 18, 19]);
  assert.deepEqual(contiguousSelection(0, 1, 0), []);
});
test("share text only selected lines", () => {
  assert.equal(buildLyricShareText([" a ", "", "b"], "Song", "Artist"), "a\nb\n\nSong — Artist\nShared from LumaMusic");
});
