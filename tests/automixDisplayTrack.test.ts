import test from "node:test";
import assert from "node:assert/strict";
import { usePlayerStore } from "../store/player";

const track = (id: string) => ({ id, title: id, artist: "A", durationMs: 200_000 } as never);

test("Automix display track switches UI at fade start, promote clears it", () => {
  const s = usePlayerStore.getState();
  s.setTrack(track("out"), [track("out"), track("in")], 0);
  assert.equal(usePlayerStore.getState().displayTrack, null);
  usePlayerStore.getState().setDisplayTrack(track("in"));
  const during = usePlayerStore.getState();
  assert.equal(during.currentTrack?.id, "out"); // playback still outgoing
  assert.equal((during.displayTrack ?? during.currentTrack)?.id, "in"); // UI incoming
  usePlayerStore.getState().promoteCrossfadeTrack(track("in"), 8);
  const after = usePlayerStore.getState();
  assert.equal(after.currentTrack?.id, "in");
  assert.equal(after.displayTrack, null);
  assert.equal(after.playbackPosition, 8);
  assert.equal(after.currentQueueIndex, 1);
});
