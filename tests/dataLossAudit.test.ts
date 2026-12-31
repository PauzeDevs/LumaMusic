import test from "node:test";
import assert from "node:assert/strict";
import { useLibraryStore } from "../store/library";
import { usePlayerStore, windowQueue } from "../store/player";
import { LIMITS, sanitizeFavouriteArtists, sanitizeLibrary } from "../store/validation";
import {
  appendPageWithBoundaryDedupe,
  collectSearchPagesDetailed
} from "../services/searchPagination";
import { removeServerRegistrationBeforeForgettingToken } from "../services/notificationHelpers";
import type { MusicTrack } from "../types/music";

const track = (id: string, overrides: Partial<MusicTrack> = {}): MusicTrack => ({
  id,
  title: "Song " + id,
  artist: "Artist",
  artwork: "",
  durationMs: 180_000,
  source: "youtube_music",
  ...overrides
});

const localTrack = (id: string): MusicTrack =>
  track(id, { source: "local", localUri: `music/${id}.mp3` });

function resetLibrary() {
  useLibraryStore.setState({
    likedTracks: [],
    recentTracks: [],
    localTracks: [],
    playlists: [],
    favouriteArtists: []
  });
}

// --- #8: library caps report failure instead of silently dropping ----------

test("creating a playlist at the cap returns null and creates nothing", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  for (let i = 0; i < LIMITS.playlists; i += 1) {
    assert.ok(store.createPlaylist("Mix " + i));
  }
  assert.equal(store.createPlaylist("One too many"), null);
  assert.equal(useLibraryStore.getState().playlists.length, LIMITS.playlists);
  assert.equal(
    useLibraryStore.getState().playlists.some((playlist) => playlist.name === "One too many"),
    false
  );
  assert.equal(store.createPlaylistWithTracks("Imported", [track("a")]), null);
});

test("createPlaylistWithTracks reports stored and dropped counts", () => {
  resetLibrary();
  const many = Array.from({ length: LIMITS.tracksPerPlaylist + 25 }, (_, i) => track("t" + i));
  const created = useLibraryStore.getState().createPlaylistWithTracks("Big", many);
  assert.ok(created);
  assert.equal(created.trackCount, LIMITS.tracksPerPlaylist);
  assert.equal(created.droppedCount, 25);
  const stored = useLibraryStore.getState().playlists.find((playlist) => playlist.id === created.id);
  assert.equal(stored?.tracks.length, LIMITS.tracksPerPlaylist);
});

test("adding to a full playlist reports full instead of looking successful", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  const full = Array.from({ length: LIMITS.tracksPerPlaylist }, (_, i) => track("t" + i));
  const created = store.createPlaylistWithTracks("Full", full);
  assert.ok(created);
  assert.equal(store.addTrackToPlaylist(created.id, track("extra")), "full");
  assert.equal(store.addTrackToPlaylist(created.id, track("t0")), "duplicate");
  assert.equal(store.addTrackToPlaylist("missing-id", track("extra")), "missing");
  assert.equal(store.addTracksToPlaylist(created.id, [track("x"), track("y")]), 0);
  const stored = useLibraryStore.getState().playlists.find((playlist) => playlist.id === created.id);
  assert.equal(stored?.tracks.length, LIMITS.tracksPerPlaylist);
});

test("addTracksToPlaylist returns the inserted count at the cap", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  const created = store.createPlaylistWithTracks(
    "Nearly full",
    Array.from({ length: LIMITS.tracksPerPlaylist - 2 }, (_, i) => track("t" + i))
  );
  assert.ok(created);
  assert.equal(
    store.addTracksToPlaylist(created.id, [track("a"), track("b"), track("c"), track("d")]),
    2
  );
});

test("local import inserts only what fits and never evicts existing tracks", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  const existing = Array.from({ length: LIMITS.localTracks - 1 }, (_, i) => localTrack("l" + i));
  useLibraryStore.setState({ localTracks: existing });
  const inserted = store.addLocalTracks([localTrack("new1"), localTrack("new2"), localTrack("new3")]);
  assert.equal(inserted, 1);
  const local = useLibraryStore.getState().localTracks;
  assert.equal(local.length, LIMITS.localTracks);
  assert.ok(local.some((item) => item.id === "new1"));
  assert.ok(local.some((item) => item.id === "l0"), "oldest existing track must not be evicted");
  assert.equal(store.addLocalTracks([localTrack("new4")]), 0);
});

test("liking past the cap is refused, never evicting the oldest like", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  useLibraryStore.setState({
    likedTracks: Array.from({ length: LIMITS.likedTracks }, (_, i) => track("t" + i))
  });
  assert.equal(store.toggleLike(track("one-more")), "full");
  const liked = useLibraryStore.getState().likedTracks;
  assert.equal(liked.length, LIMITS.likedTracks);
  assert.equal(liked[0].id, "t0");
  assert.equal(store.toggleLike(track("t0")), "unliked");
  assert.equal(store.toggleLike(track("one-more")), "liked");
});

// --- #9: queue windows around the selected track ---------------------------

test("windowQueue keeps history and upcoming context around the selection", () => {
  const queue = Array.from({ length: 1000 }, (_, i) => i);
  const middle = windowQueue(queue, 699);
  assert.equal(middle.queue.length, LIMITS.queueTracks);
  assert.equal(middle.queue[middle.index], 699);
  assert.equal(middle.queue[middle.index - 1], 698);
  assert.equal(middle.queue[middle.index + 1], 700);
  const end = windowQueue(queue, 999);
  assert.equal(end.queue[end.index], 999);
  assert.equal(end.index, LIMITS.queueTracks - 1);
  const start = windowQueue(queue, 0);
  assert.equal(start.index, 0);
  assert.equal(start.queue[1], 1);
  const short = windowQueue([1, 2, 3], 2);
  assert.deepEqual(short, { queue: [1, 2, 3], index: 2 });
});

test("tapping track #700 of 1,000 queues its real neighbours, not track #1", () => {
  const tracks = Array.from({ length: 1000 }, (_, i) => track("t" + i));
  usePlayerStore.getState().setTrack(tracks[699], tracks, 699);
  const state = usePlayerStore.getState();
  assert.equal(state.currentTrack?.id, "t699");
  assert.equal(state.queue.length, LIMITS.queueTracks);
  assert.equal(state.queue[state.currentQueueIndex].id, "t699");
  assert.equal(state.queue[state.currentQueueIndex + 1].id, "t700");
  assert.equal(state.queue[state.currentQueueIndex - 1].id, "t698");
});

test("queue preserves intentional repeats and selects the tapped copy", () => {
  const tracks = [track("a"), track("b"), track("a"), track("c")];
  usePlayerStore.getState().setTrack(tracks[2], tracks, 2);
  const state = usePlayerStore.getState();
  assert.deepEqual(state.queue.map((item) => item.id), ["a", "b", "a", "c"]);
  assert.equal(state.currentQueueIndex, 2);
});

// --- #11: favourite artists -------------------------------------------------

test("favourite artist toggling uses current state, so double-taps cannot wipe the list", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  assert.equal(store.toggleFavouriteArtist({ id: "UC1", name: "One", artwork: "" }), "added");
  assert.equal(store.toggleFavouriteArtist({ id: "UC2", name: "Two", artwork: "" }), "added");
  assert.equal(store.toggleFavouriteArtist({ id: "UC1", name: "One", artwork: "" }), "removed");
  assert.deepEqual(
    useLibraryStore.getState().favouriteArtists.map((artist) => artist.id),
    ["UC2"]
  );
  store.clearLibrary();
  assert.deepEqual(useLibraryStore.getState().favouriteArtists, []);
});

test("legacy bare-id favourite artists sanitize for migration", () => {
  assert.deepEqual(sanitizeFavouriteArtists(["UC1", "UC1", 42, "", { id: "UC2", name: " Two " }]), [
    { id: "UC1", name: "", artwork: "" },
    { id: "UC2", name: "Two", artwork: "" }
  ]);
  const clean = sanitizeLibrary({ favouriteArtists: ["UC9"] });
  assert.deepEqual(clean.favouriteArtists, [{ id: "UC9", name: "", artwork: "" }]);
});

// --- #32: pagination keeps page 1 when a later page fails -------------------

test("a failing later search page returns collected results flagged partial", async () => {
  const result = await collectSearchPagesDetailed(
    { items: [{ id: "a" }, { id: "b" }], continuationTokens: ["t1"] },
    10,
    async () => {
      throw new Error("429");
    }
  );
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b"]);
  assert.equal(result.partial, true);

  const complete = await collectSearchPagesDetailed(
    { items: [{ id: "a" }], continuationTokens: ["t1"] },
    10,
    async () => ({ items: [{ id: "b" }], continuationTokens: [] })
  );
  assert.deepEqual(complete.items.map((item) => item.id), ["a", "b"]);
  assert.equal(complete.partial, false);
});

// --- #33: duplicate tracks in playlists -------------------------------------

test("page append drops only boundary overlap, keeping intentional repeats", () => {
  const ids = (items: { id: string }[]) => items.map((item) => item.id);
  // Continuation repeats the previous page's tail at its head.
  assert.deepEqual(
    ids(appendPageWithBoundaryDedupe([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }])),
    ["a", "b", "c"]
  );
  // Multi-item overlap run.
  assert.deepEqual(
    ids(
      appendPageWithBoundaryDedupe(
        [{ id: "a" }, { id: "b" }, { id: "c" }],
        [{ id: "b" }, { id: "c" }, { id: "d" }]
      )
    ),
    ["a", "b", "c", "d"]
  );
  // Intentional repeat later in the playlist is not boundary overlap.
  assert.deepEqual(
    ids(appendPageWithBoundaryDedupe([{ id: "a" }, { id: "b" }], [{ id: "c" }, { id: "a" }])),
    ["a", "b", "c", "a"]
  );
  // Repeats within a single page survive.
  assert.deepEqual(
    ids(appendPageWithBoundaryDedupe([], [{ id: "a" }, { id: "a" }])),
    ["a", "a"]
  );
});

test("persisted playlists keep duplicate tracks through sanitization", () => {
  const clean = sanitizeLibrary({
    playlists: [{ id: "p1", name: "Mix", tracks: [track("a"), track("b"), track("a")], createdAt: 1 }]
  });
  assert.deepEqual(clean.playlists[0].tracks.map((item) => item.id), ["a", "b", "a"]);
});

test("removing a playlist track removes only the tapped copy", () => {
  resetLibrary();
  const store = useLibraryStore.getState();
  const created = store.createPlaylistWithTracks("Repeats", [track("a"), track("b"), track("a")]);
  assert.ok(created);
  store.removeTrackFromPlaylist(created.id, "a", 2);
  const stored = useLibraryStore.getState().playlists.find((playlist) => playlist.id === created.id);
  assert.deepEqual(stored?.tracks.map((item) => item.id), ["a", "b"]);
});

// --- #35: unregister before forgetting the token ----------------------------

test("server unregister runs before the local token is forgotten", async () => {
  const order: string[] = [];
  const removed = await removeServerRegistrationBeforeForgettingToken(
    "ExponentPushToken[abc]",
    async () => {
      order.push("unregister");
    },
    async () => {
      order.push("forget");
    }
  );
  assert.equal(removed, true);
  assert.deepEqual(order, ["unregister", "forget"]);
});

test("a failed server unregister keeps the token for a later retry", async () => {
  let forgotten = false;
  const removed = await removeServerRegistrationBeforeForgettingToken(
    "ExponentPushToken[abc]",
    async () => {
      throw new Error("offline");
    },
    async () => {
      forgotten = true;
    }
  );
  assert.equal(removed, false);
  assert.equal(forgotten, false);
});
