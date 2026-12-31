import test from "node:test";
import assert from "node:assert/strict";
import { usePlayerStore } from "../store/player";
import { sanitizeNotificationPreferences as sanitizeForSync } from "../services/notificationHelpers";
import type { MusicTrack } from "../types/music";

const track = (id: string): MusicTrack => ({
  id, title: id, artist: "Artist", artwork: "", durationMs: 180_000,
  source: "youtube_music", isStreamable: true
});

test("clear queue removes only what is after the current track, keeping history", () => {
  const store = usePlayerStore.getState();
  const queue = [track("a"), track("b"), track("c"), track("d")];
  store.setTrack(queue[1], queue, 1);
  store.clearQueue();
  const state = usePlayerStore.getState();
  assert.deepEqual(state.queue.map((item) => item.id), ["a", "b"]);
  assert.equal(state.currentQueueIndex, 1);
  assert.equal(state.currentTrack?.id, "b");
});

test("artistReleases is never synced as opted-in while the feature does not exist", () => {
  assert.deepEqual(
    sanitizeForSync({ newMusic: true, artistReleases: true, appAnnouncements: true }),
    { newMusic: true, artistReleases: false, appAnnouncements: true }
  );
});
