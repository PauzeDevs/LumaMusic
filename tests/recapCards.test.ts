import test from "node:test";
import assert from "node:assert/strict";
import { buildRecapCards, formatListeningTime, longestStreak } from "../services/recapCards";

test("builds story cards only from present data", () => {
  const cards = buildRecapCards({
    periodLabel: "December 2026", seconds: 3725, plays: 5, songs: 2, artists: 1, albums: 0,
    activeDays: 3, longestStreak: 2,
    topTrack: { title: "Brownie", artist: "Cheema Y", seconds: 1800, plays: 3 },
    topArtist: { name: "Cheema Y", seconds: 3725 }
  });
  assert.deepEqual(cards.map((c) => c.id), ["minutes", "top-song", "top-artist", "days", "share"]);
  assert.equal(cards[0].headline, "62");
  assert.equal(cards[0].eyebrow, "My Minutes Listened");
  assert.match(cards[0].subline, /1h 2m of music/);
});
test("empty period yields no cards and time formats honestly", () => {
  assert.deepEqual(buildRecapCards({ periodLabel: "x", seconds: 0, plays: 0, songs: 0, artists: 0, albums: 0, activeDays: 0, longestStreak: 0 }), []);
  assert.equal(formatListeningTime(45), "Under a minute");
  assert.equal(formatListeningTime(60), "1 min");
});
test("longest streak handles gaps and dupes", () => {
  assert.equal(longestStreak(["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-04", "2026-12-05", "2026-12-06"]), 3);
  assert.equal(longestStreak([]), 0);
});

test("top artist card carries artwork and each card has a distinct palette", () => {
  const cards = buildRecapCards({
    periodLabel: "2026", seconds: 7200, plays: 40, songs: 12, artists: 5, albums: 4,
    activeDays: 9, longestStreak: 3,
    topTrack: { title: "Luxury", artist: "Cheema Y", artwork: "https://img/song.jpg", seconds: 900, plays: 6 },
    topArtist: { name: "Cheema Y", seconds: 3725, artwork: "https://img/artist.jpg" }
  });
  const artist = cards.find((card) => card.id === "top-artist");
  assert.equal(artist?.artwork, "https://img/artist.jpg");
  const palettes = new Set(cards.map((card) => card.palette.join(",")));
  assert.equal(palettes.size, cards.length, "every card palette is distinct");
});
