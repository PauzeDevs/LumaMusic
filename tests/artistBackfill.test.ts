import test from "node:test";
import assert from "node:assert/strict";
import { backfillTrackArtists, normalizeTrackTitle } from "../services/artistBackfill";
import { sanitizeLibrary, sanitizeStatsDays } from "../store/validation";

// Regression (2027-01-01): Home hero said "Because you listen to
// Unknown Artist — Luxury" from a stored placeholder-credit row.
const luxuryUnknown = {
  id: "yt-luxury-unknown", title: "Luxury", artist: "Unknown Artist",
  artwork: "https://img/luxury.jpg", durationMs: 214_000, source: "youtube_music"
};
const luxuryCredited = {
  id: "yt-luxury", title: "Luxury", artist: "Cheema Y, Gur Sidhu",
  artwork: "https://img/luxury.jpg", durationMs: 214_000, source: "youtube_music"
};

test("placeholder credit heals from a credited copy of the same song", () => {
  const [healed] = backfillTrackArtists([luxuryUnknown], [luxuryUnknown, luxuryCredited]);
  assert.equal(healed.artist, "Cheema Y, Gur Sidhu");
});

test("same id heals even when titles differ in decoration", () => {
  const [healed] = backfillTrackArtists(
    [{ ...luxuryUnknown, id: "yt-luxury", title: "Luxury (Official Video)" }],
    [luxuryCredited]
  );
  assert.equal(healed.artist, "Cheema Y, Gur Sidhu");
  assert.equal(normalizeTrackTitle("Louie V (feat. Gurlez Akhtar)"), "louie v");
});

test("ambiguous same-title songs are never guessed", () => {
  const other = { ...luxuryCredited, id: "yt-luxury-2", artist: "Someone Else", artwork: "https://img/other.jpg", durationMs: 180_000 };
  const [row] = backfillTrackArtists(
    [{ ...luxuryUnknown, artwork: "", durationMs: 0 }],
    [luxuryCredited, other]
  );
  assert.equal(row.artist, "Unknown Artist");
});

test("real credits are never overwritten", () => {
  const [row] = backfillTrackArtists([luxuryCredited], [luxuryUnknown]);
  assert.equal(row.artist, "Cheema Y, Gur Sidhu");
});

test("library migration heals recents from liked/playlists on rehydrate", () => {
  const clean = sanitizeLibrary({
    recentTracks: [luxuryUnknown],
    likedTracks: [luxuryCredited],
    playlists: []
  });
  assert.equal(clean.recentTracks[0].artist, "Cheema Y, Gur Sidhu");
});

test("stats migration heals placeholder rows across days", () => {
  const today = new Date();
  const key = (offset: number) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const days = sanitizeStatsDays({
    [key(0)]: { tracks: { a: { id: "a", title: "Luxury", artist: "Unknown Artist", artwork: "https://img/luxury.jpg", seconds: 600, plays: 3 } } },
    [key(1)]: { tracks: { b: { id: "b", title: "Luxury", artist: "Cheema Y, Gur Sidhu", artwork: "https://img/luxury.jpg", seconds: 60, plays: 1 } } }
  });
  assert.equal(days[key(0)].tracks.a.artist, "Cheema Y, Gur Sidhu");
});

import { dropPlaceholderArtistTracks } from "../services/artistBackfill";

test("drop: backfill first, remaining Unknown Artist removed everywhere", () => {
  const orphan = { ...luxuryUnknown, id: "yt-orphan", title: "No Donor", artwork: "https://img/none.jpg", durationMs: 90_000 };
  const result = dropPlaceholderArtistTracks([luxuryUnknown, luxuryCredited, orphan]);
  assert.deepEqual(result.map((t) => t.id), [luxuryUnknown.id, luxuryCredited.id]);
  assert.equal(result[0].artist, "Cheema Y, Gur Sidhu");
});

test("sanitizeLibrary drops unrepairable Unknown from history/playlists, keeps local", () => {
  const base = { artwork: "https://img/none.jpg", durationMs: 90_000, source: "youtube_music" };
  const library = sanitizeLibrary({
    recentTracks: [{ id: "o1", title: "No Donor", artist: "Unknown Artist", ...base }],
    likedTracks: [],
    localTracks: [{ id: "l1", title: "Mine", artist: "Unknown Artist", artwork: "", durationMs: 1, source: "local", localUri: "music/a.mp3" }],
    playlists: [{ id: "p1", name: "P", createdAt: 0, tracks: [{ id: "o2", title: "No Donor", artist: "Unknown Artist", ...base }] }],
    favouriteArtists: [{ id: "a1", name: "Unknown Artist", artwork: "" }]
  });
  assert.equal(library.recentTracks.length, 0);
  assert.equal(library.playlists[0].tracks.length, 0);
  assert.equal(library.localTracks.length, 1);
  assert.equal(library.favouriteArtists.length, 0);
});

test("sanitizeStatsDays drops unrepairable Unknown rows", () => {
  const now = new Date();
  const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const days = sanitizeStatsDays({
    [key]: { tracks: { u: { id: "u", title: "Luxury", artist: "Unknown Artist", artwork: "", seconds: 60, plays: 1 } } }
  });
  assert.equal(days[key], undefined);
});
