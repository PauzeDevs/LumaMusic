import test from "node:test";
import assert from "node:assert/strict";
import { seekPositionFromScreenX } from "../services/seekPosition";

test("tap seek lands at tap point, not restart (moveX=0 regression)", () => {
  // Bar left=28 width=320 duration=200; tap at x=188 (halfway) -> 100s.
  assert.equal(seekPositionFromScreenX(188, 28, 320, 200), 100);
  assert.equal(seekPositionFromScreenX(28, 28, 320, 200), 0);
  assert.equal(seekPositionFromScreenX(348, 28, 320, 200), 200);
  assert.equal(seekPositionFromScreenX(999, 28, 320, 200), 200);
  assert.equal(seekPositionFromScreenX(0, 28, 320, 200), 0);
  assert.equal(seekPositionFromScreenX(188, 28, 0, 200), null);
  assert.equal(seekPositionFromScreenX(188, 28, 320, 0), null);
});
