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
    [key(0)]: { tracks: { a: { id: "a", title: "Luxury", artist: "Unknown Artist", artwork: "https://img/luxury.jpg", album: "Area 51", seconds: 600, plays: 3 } } },
    [key(1)]: { tracks: { b: { id: "b", title: "Luxury", artist: "Cheema Y, Gur Sidhu", artwork: "https://img/luxury.jpg", album: "Area 51", seconds: 60, plays: 1 } } }
  });
  assert.equal(days[key(0)].tracks.a.artist, "Cheema Y, Gur Sidhu");
});

import { dropPlaceholderArtistTracks, isSurfaceVisibleTrack } from "../services/artistBackfill";
import { aggregateArtistSeconds } from "../services/artistCredits";
import { pickBecauseYouListenArtist } from "../services/homeHero";

test("drop (transient surfaces): backfill first, remaining Unknown Artist removed", () => {
  const orphan = { ...luxuryUnknown, id: "yt-orphan", title: "No Donor", artwork: "https://img/none.jpg", durationMs: 90_000 };
  const result = dropPlaceholderArtistTracks([luxuryUnknown, luxuryCredited, orphan]);
  assert.deepEqual(result.map((t) => t.id), [luxuryUnknown.id, luxuryCredited.id]);
  assert.equal(result[0].artist, "Cheema Y, Gur Sidhu");
});

test("sanitizeLibrary quarantines unrepairable Unknown, never deletes user data", () => {
  const base = { artwork: "https://img/none.jpg", durationMs: 90_000, source: "youtube_music" };
  const library = sanitizeLibrary({
    recentTracks: [{ id: "o1", title: "No Donor", artist: "Unknown Artist", ...base }],
    likedTracks: [{ id: "o3", title: "No Donor", artist: "Unknown Artist", ...base }],
    localTracks: [{ id: "l1", title: "Mine", artist: "Unknown Artist", artwork: "", durationMs: 1, source: "local", localUri: "music/a.mp3" }],
    playlists: [{ id: "p1", name: "P", createdAt: 0, tracks: [{ id: "o2", title: "No Donor", artist: "Unknown Artist", ...base }] }],
    favouriteArtists: [{ id: "a1", name: "Unknown Artist", artwork: "" }]
  });
  // Stored rows survive for later backfill; surfaces hide them instead.
  assert.equal(library.recentTracks.length, 1);
  assert.equal(library.likedTracks.length, 1);
  assert.equal(library.playlists[0].tracks.length, 1);
  assert.equal(library.localTracks.length, 1);
  assert.equal(library.favouriteArtists.length, 1);
  assert.equal(isSurfaceVisibleTrack(library.recentTracks[0]), false);
  assert.equal(isSurfaceVisibleTrack(library.localTracks[0]), true);
  assert.equal(isSurfaceVisibleTrack(luxuryCredited), true);
});

test("sanitizeStatsDays keeps unrepairable Unknown rows and day totals", () => {
  const now = new Date();
  const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const days = sanitizeStatsDays({
    [key]: { seconds: 60, plays: 1, tracks: { u: { id: "u", title: "Luxury", artist: "Unknown Artist", artwork: "", seconds: 60, plays: 1 } } }
  });
  assert.equal(days[key].tracks.u.artist, "Unknown Artist");
  assert.equal(days[key].seconds, 60);
  assert.equal(days[key].plays, 1);
  // ...but it never becomes a named artist surface.
  assert.equal(aggregateArtistSeconds(Object.values(days[key].tracks)).size, 0);
});

test("hero artwork/headline skip explicit tracks, artist still crowned", () => {
  const hero = pickBecauseYouListenArtist({
    "2027-01-01": { tracks: {
      a: { artist: "Cheema Y", title: "Lingerie Nights (Explicit)", artwork: "https://img/sexual.jpg", seconds: 900, plays: 9 },
      b: { artist: "Cheema Y", title: "Luxury", artwork: "https://img/luxury.jpg", seconds: 60, plays: 1 }
    } }
  });
  assert.equal(hero?.artist, "Cheema Y");
  assert.equal(hero?.artwork, "https://img/luxury.jpg");
  assert.equal(hero?.topTrackTitle, "Luxury");
});
