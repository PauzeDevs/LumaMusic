import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseRecapArtistArtwork,
  createArtistImageResolver,
  normalizeArtistName,
  pickArtistImage
} from "../services/recapArtistImage";
import { buildRecapCards } from "../services/recapCards";
import { sanitizeStatsDays } from "../store/validation";
import { useListeningStatsStore } from "../store/listeningStats";
import type { MusicTrack } from "../types/music";

const ARTIST_ID = "UC1234567890abcdefghij";

test("artist name normalization tolerates channel suffixes", () => {
  assert.equal(normalizeArtistName("Cheema Y - Topic"), "cheema y");
  assert.equal(normalizeArtistName("CheemaYVEVO"), "cheemay");
  assert.equal(normalizeArtistName("  Cheema   Y (Official) "), "cheema y");
});

test("pickArtistImage prefers channel-id match, then exact name, never a guess", () => {
  const candidates = [
    { name: "Cheema Y Tribute", artwork: "https://img/tribute.jpg", sourceArtistId: "UCaaaaaaaaaaaaaaaaaaaaaa" },
    { name: "Cheema Y", artwork: "https://img/artist.jpg", sourceArtistId: ARTIST_ID },
    { name: "Someone Else", artwork: "https://img/other.jpg", sourceArtistId: "UCbbbbbbbbbbbbbbbbbbbbbb" }
  ];
  assert.equal(pickArtistImage(candidates, "Cheema Y", ARTIST_ID), "https://img/artist.jpg");
  assert.equal(pickArtistImage(candidates, "cheema y - topic"), "https://img/artist.jpg");
  // No exact match: do not show a different artist's face.
  assert.equal(pickArtistImage(candidates, "Gur Sidhu"), undefined);
  // Non-HTTPS artwork is not usable.
  assert.equal(pickArtistImage([{ name: "Cheema Y", artwork: "http://img/x.jpg" }], "Cheema Y"), undefined);
  assert.equal(pickArtistImage([], "Cheema Y"), undefined);
});

test("fallback chain: artist photo, stored photo, hero, then song artwork", () => {
  const all = {
    resolvedArtistImage: "https://img/resolved.jpg",
    storedArtistImage: "https://img/stored.jpg",
    heroImage: "https://img/hero.jpg",
    fallbackTrackArtwork: "https://img/song.jpg"
  };
  assert.equal(chooseRecapArtistArtwork(all), "https://img/resolved.jpg");
  assert.equal(chooseRecapArtistArtwork({ ...all, resolvedArtistImage: "" }), "https://img/stored.jpg");
  assert.equal(
    chooseRecapArtistArtwork({ heroImage: all.heroImage, fallbackTrackArtwork: all.fallbackTrackArtwork }),
    "https://img/hero.jpg"
  );
  assert.equal(chooseRecapArtistArtwork({ fallbackTrackArtwork: all.fallbackTrackArtwork }), "https://img/song.jpg");
  assert.equal(chooseRecapArtistArtwork({}), undefined);
});

test("resolver caches by artist, dedupes in-flight, and falls back to hero", async () => {
  let searches = 0;
  let heroes = 0;
  let clock = 1_000;
  const resolver = createArtistImageResolver({
    searchArtists: async (name) => {
      searches += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return name === "Cheema Y"
        ? [{ name: "Cheema Y", artwork: "https://img/artist.jpg", sourceArtistId: ARTIST_ID }]
        : [];
    },
    fetchHeroImage: async () => {
      heroes += 1;
      return "https://img/hero.jpg";
    }
  }, () => clock);

  // Concurrent resolves share one search.
  const [first, second] = await Promise.all([
    resolver.resolve("Cheema Y", ARTIST_ID),
    resolver.resolve("Cheema Y", ARTIST_ID)
  ]);
  assert.equal(first, "https://img/artist.jpg");
  assert.equal(second, "https://img/artist.jpg");
  assert.equal(searches, 1);
  // Cached: re-renders / period switches do not refetch.
  assert.equal(await resolver.resolve("Cheema Y", ARTIST_ID), "https://img/artist.jpg");
  assert.equal(searches, 1);

  // Old stats with only a name still resolve; a miss with a known channel
  // id falls back to the artist-page hero.
  assert.equal(await resolver.resolve("Unknown Act", "UCcccccccccccccccccccccc"), "https://img/hero.jpg");
  assert.equal(heroes, 1);
  // Misses are negative-cached briefly, then retried.
  assert.equal(await resolver.resolve("Nobody"), undefined);
  const searchesAfterMiss = searches;
  assert.equal(await resolver.resolve("Nobody"), undefined);
  assert.equal(searches, searchesAfterMiss);
  clock += 11 * 60 * 1000;
  assert.equal(await resolver.resolve("Nobody"), undefined);
  assert.equal(searches, searchesAfterMiss + 1);
});

test("resolver survives search failure via hero, and empty input", async () => {
  const resolver = createArtistImageResolver({
    searchArtists: async () => { throw new Error("offline"); },
    fetchHeroImage: async () => "https://img/hero.jpg"
  });
  assert.equal(await resolver.resolve("Cheema Y", ARTIST_ID), "https://img/hero.jpg");
  assert.equal(await resolver.resolve(""), undefined);
  assert.equal(await resolver.resolve("Cheema Y", "not-a-channel-id"), undefined);
});

test("top-artist and share cards show the artist photo, song cover only as fallback", () => {
  const cards = buildRecapCards({
    periodLabel: "2026", seconds: 7200, plays: 40, songs: 12, artists: 5, albums: 4,
    activeDays: 9, longestStreak: 3,
    topTrack: { title: "Luxury", artist: "Cheema Y", artwork: "https://img/song.jpg", seconds: 900, plays: 6 },
    topArtist: { name: "Cheema Y", seconds: 3725, artwork: "https://img/artist.jpg", fallbackArtwork: "https://img/song.jpg" },
    topAlbum: { name: "Area 51", seconds: 2000, artwork: "https://img/album.jpg" }
  });
  const artist = cards.find((card) => card.id === "top-artist");
  assert.equal(artist?.artwork, "https://img/artist.jpg");
  assert.equal(artist?.fallbackArtwork, "https://img/song.jpg");
  assert.equal(artist?.backgroundArtwork, "https://img/artist.jpg");
  const share = cards.find((card) => card.id === "share");
  assert.equal(share?.headline, "Cheema Y");
  assert.equal(share?.artwork, "https://img/artist.jpg");
  // Varied, artwork-derived backgrounds per card.
  assert.equal(cards.find((card) => card.id === "minutes")?.backgroundArtwork, "https://img/song.jpg");
  assert.equal(cards.find((card) => card.id === "days")?.backgroundArtwork, "https://img/album.jpg");

  // No artist photo anywhere: song cover is the last resort, not blank.
  const fallbackCards = buildRecapCards({
    periodLabel: "2026", seconds: 7200, plays: 40, songs: 12, artists: 5, albums: 4,
    activeDays: 9, longestStreak: 3,
    topTrack: { title: "Luxury", artist: "Cheema Y", artwork: "https://img/song.jpg", seconds: 900, plays: 6 },
    topArtist: { name: "Cheema Y", seconds: 3725, fallbackArtwork: "https://img/song.jpg" }
  });
  assert.equal(fallbackCards.find((card) => card.id === "top-artist")?.artwork, "https://img/song.jpg");
});

test("stats recording captures artist id/photo and backfills old rows", () => {
  const store = useListeningStatsStore.getState();
  store.clearStats();
  store.beginTrack();
  const base: MusicTrack = {
    id: "youtube:abc123XYZ_-", title: "Luxury", artist: "Cheema Y",
    artwork: "https://img/song.jpg", durationMs: 180_000, source: "youtube_music"
  };
  // Listening time is wall-clock based: simulate 1s per position step.
  let now = 2_000_000;
  const tick = (track: MusicTrack, position: number, playing: boolean) => { now += 1000; store.recordProgress(track, position, playing, now); };
  // First recorded without artist identity (the old wiring).
  for (let position = 0; position <= 20; position += 1) tick(base, position, true);
  tick(base, 20, false);
  let rows = Object.values(useListeningStatsStore.getState().days).flatMap((day) => Object.values(day.tracks));
  assert.equal(rows[0]?.artistId, "");
  assert.equal(rows[0]?.artistArtwork, "");

  // A later play carrying the artist photo backfills the same row.
  const withArtist: MusicTrack = { ...base, artistId: ARTIST_ID, artistArtwork: "https://img/artist.jpg" };
  store.beginTrack();
  for (let position = 0; position <= 20; position += 1) tick(withArtist, position, true);
  tick(withArtist, 20, false);
  rows = Object.values(useListeningStatsStore.getState().days).flatMap((day) => Object.values(day.tracks));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.artistId, ARTIST_ID);
  assert.equal(rows[0]?.artistArtwork, "https://img/artist.jpg");
  assert.equal(rows[0]?.artwork, "https://img/song.jpg");
  store.clearStats();
});

test("stats sanitization keeps valid artist identity, drops junk", () => {
  const now = new Date(2026, 11, 30);
  const clean = sanitizeStatsDays({
    "2026-12-30": {
      seconds: 60, plays: 1,
      tracks: {
        t1: {
          id: "t1", title: "A", artist: "B", artwork: "https://img/song.jpg",
          artistId: ARTIST_ID, artistArtwork: "https://img/artist.jpg",
          genre: "", album: "", seconds: 60, plays: 1
        },
        t2: {
          id: "t2", title: "C", artist: "D", artwork: "",
          artistId: "javascript:alert(1)", artistArtwork: "http://img/x.jpg",
          genre: "", album: "", seconds: 10, plays: 1
        }
      }
    }
  }, now);
  assert.equal(clean["2026-12-30"].tracks.t1.artistId, ARTIST_ID);
  assert.equal(clean["2026-12-30"].tracks.t1.artistArtwork, "https://img/artist.jpg");
  assert.equal(clean["2026-12-30"].tracks.t2.artistId, "");
  assert.equal(clean["2026-12-30"].tracks.t2.artistArtwork, "");
});
