import test from "node:test";
import assert from "node:assert/strict";
import { buildRecapCards, type RecapSummary } from "../services/recapCards";
import {
  RECAP_CARD_TOKENS, artworkSeedHueShift, contrastRatio,
  deriveGradientFromArtworkColours, gradientForCard, parseHexColour
} from "../services/recapTheme";

const full: RecapSummary = {
  periodLabel: "December 2026 Re'cap", seconds: 372_500, plays: 812, songs: 140, artists: 42, albums: 31,
  activeDays: 27, longestStreak: 9,
  peakDay: { label: "14 December", minutes: 412 },
  topTrack: { title: "Brownie", artist: "Cheema Y", artwork: "https://img/brownie.jpg", seconds: 18_000, plays: 64 },
  topTracks: [
    { title: "Brownie", artist: "Cheema Y", artwork: "https://img/brownie.jpg", seconds: 18_000 },
    { title: "Pull Up", artist: "Cheema Y", artwork: "https://img/pullup.jpg", seconds: 15_000 },
    { title: "Vancouver", artist: "Young G.O.A.T", seconds: 12_000 },
    { title: "Ranjha", artist: "The Simpsons", seconds: 9_000 },
    { title: "Louie V", artist: "Cheema Y", seconds: 8_000 },
    { title: "Sixth", artist: "Extra", seconds: 7_000 }
  ],
  topArtist: { name: "Cheema Y", seconds: 90_000, artwork: "https://img/cheema.jpg" },
  topArtists: [
    { name: "Cheema Y", seconds: 90_000, artwork: "https://img/cheema.jpg" },
    { name: "Young G.O.A.T", seconds: 30_000 },
    { name: "The Simpsons", seconds: 20_000 }
  ],
  topAlbum: { name: "Area 51", seconds: 60_000, artwork: "https://img/area51.jpg" },
  topGenre: { name: "Punjabi hip-hop", sharePercent: 63.4 }
};

test("full data builds the whole decorated sequence in order", () => {
  const cards = buildRecapCards(full);
  assert.deepEqual(cards.map((c) => c.id), [
    "intro", "minutes", "top-song", "top-songs", "top-artist",
    "top-artists", "top-album", "days", "genre", "share"
  ]);
  const minutes = cards.find((c) => c.id === "minutes");
  assert.equal(minutes?.value, Math.round(full.seconds / 60));
  assert.equal(minutes?.unit, "minutes of music");
  assert.match(minutes?.detail ?? "", /Peak day/);
  const topSongs = cards.find((c) => c.id === "top-songs");
  assert.equal(topSongs?.list?.length, 5); // capped, sixth dropped
  assert.equal(topSongs?.list?.[0].valueLabel, "5h 0m");
  const genre = cards.find((c) => c.id === "genre");
  assert.equal(genre?.sharePercent, 63);
  assert.match(genre?.subline ?? "", /63% of your listening with genre data/);
  const finale = cards.find((c) => c.id === "share");
  assert.deepEqual(finale?.list?.map((s) => s.subtitle), ["Minutes", "Plays", "Songs", "Artists"]);
  assert.ok((cards[0].artworks?.length ?? 0) >= 2);
});

test("partial data degrades card by card, nothing invented", () => {
  const cards = buildRecapCards({
    periodLabel: "January 2027 Re'cap", seconds: 900, plays: 3, songs: 1, artists: 1, albums: 0,
    activeDays: 1, longestStreak: 1,
    topTrack: { title: "Only Song", artist: "Solo", seconds: 900, plays: 3 },
    topTracks: [{ title: "Only Song", artist: "Solo", seconds: 900 }],
    topArtists: [{ name: "Solo", seconds: 900 }]
    // no topArtist/topAlbum/genre/peakDay recorded
  });
  assert.deepEqual(cards.map((c) => c.id), ["intro", "minutes", "top-song", "days", "share"]);
  assert.equal(cards.find((c) => c.id === "share")?.headline, "Your music");
  assert.equal(cards[0].artworks, undefined);
});

test("empty and seconds-only periods stay honest", () => {
  assert.deepEqual(buildRecapCards({
    periodLabel: "x", seconds: 0, plays: 0, songs: 0, artists: 0, albums: 0, activeDays: 0, longestStreak: 0
  }), []);
  const cards = buildRecapCards({
    periodLabel: "x", seconds: 240, plays: 1, songs: 0, artists: 0, albums: 0, activeDays: 0, longestStreak: 0
  });
  assert.deepEqual(cards.map((c) => c.id), ["intro", "minutes", "share"]);
});

test("genre string form still works and bad share is dropped", () => {
  const base = { periodLabel: "x", seconds: 600, plays: 2, songs: 2, artists: 1, albums: 1, activeDays: 1, longestStreak: 1 };
  const fromString = buildRecapCards({ ...base, topGenre: "  Hip-Hop " });
  assert.equal(fromString.find((c) => c.id === "genre")?.headline, "Hip-Hop");
  assert.equal(fromString.find((c) => c.id === "genre")?.sharePercent, undefined);
  const clamped = buildRecapCards({ ...base, topGenre: { name: "Pop", sharePercent: 240 } });
  assert.equal(clamped.find((c) => c.id === "genre")?.sharePercent, 100);
  const blank = buildRecapCards({ ...base, topGenre: { name: "   " } });
  assert.equal(blank.find((c) => c.id === "genre"), undefined);
});

test("every card kind has a token with readable ink and chip contrast", () => {
  for (const [kind, token] of Object.entries(RECAP_CARD_TOKENS)) {
    assert.equal(token.gradient.length, 3, kind);
    for (const stop of token.gradient) assert.ok(parseHexColour(stop), `${kind} stop ${stop}`);
    // Text sits on the bottom stop; chips and stickers carry their own ink.
    assert.ok(contrastRatio(token.ink, token.gradient[2]) >= 4.5, `${kind} ink contrast`);
    assert.ok(contrastRatio(token.chipInk, token.chipBg) >= 4.5, `${kind} chip contrast`);
    assert.ok(contrastRatio(token.onAccent, token.accent) >= 3, `${kind} sticker contrast`);
  }
});

test("gradient derivation from artwork colours is vibrant and readable", () => {
  const gradient = deriveGradientFromArtworkColours(["#808080", "#E4572E", "not-a-colour"]);
  assert.ok(gradient);
  for (const stop of gradient) assert.ok(parseHexColour(stop));
  assert.ok(contrastRatio("#FFFFFF", gradient[2]) >= 5.5);
  // Grey-only / empty samples fall back instead of going muddy.
  assert.equal(deriveGradientFromArtworkColours(["#777777", "#999999"]), null);
  assert.equal(deriveGradientFromArtworkColours([]), null);
  assert.equal(deriveGradientFromArtworkColours(undefined), null);
  // Deterministic.
  assert.deepEqual(
    deriveGradientFromArtworkColours(["#2563EB"]),
    deriveGradientFromArtworkColours(["#2563EB"])
  );
});

test("artwork seed hue shift is bounded and deterministic", () => {
  for (const url of ["https://img/a.jpg", "https://img/b.jpg", "x", "https://cdn.example/very/long/path.png?w=500"]) {
    const shift = artworkSeedHueShift(url);
    assert.ok(shift >= -24 && shift <= 24, url);
    assert.equal(shift, artworkSeedHueShift(url));
  }
  assert.equal(artworkSeedHueShift(undefined), 0);
  assert.equal(artworkSeedHueShift(null), 0);
});

test("gradientForCard prefers sampled colours, else seeded token", () => {
  const sampled = gradientForCard("top-song", { artworkColours: ["#16A078"] });
  assert.equal(sampled.ink, "#FFFFFF");
  assert.ok(contrastRatio(sampled.ink, sampled.gradient[2]) >= 5.5);
  const seeded = gradientForCard("top-song", { artwork: "https://img/brownie.jpg" });
  assert.deepEqual(seeded.gradient, gradientForCard("top-song", { artwork: "https://img/brownie.jpg" }).gradient);
  assert.ok(contrastRatio(seeded.ink, seeded.gradient[2]) >= 4.5);
  const plain = gradientForCard("minutes");
  assert.deepEqual(plain.gradient, RECAP_CARD_TOKENS.minutes.gradient);
});

test("artist photo, fallback cover and washes survive decoration (#133)", () => {
  const cards = buildRecapCards({
    ...full,
    topArtist: { name: "Cheema Y", seconds: 90_000, artwork: "https://img/artist-photo.jpg", fallbackArtwork: "https://img/song-cover.jpg" }
  });
  const artist = cards.find((c) => c.id === "top-artist");
  assert.equal(artist?.artwork, "https://img/artist-photo.jpg");
  assert.equal(artist?.fallbackArtwork, "https://img/song-cover.jpg");
  assert.equal(artist?.backgroundArtwork, "https://img/artist-photo.jpg");
  const finale = cards.find((c) => c.id === "share");
  assert.equal(finale?.artwork, "https://img/artist-photo.jpg");
  assert.equal(finale?.fallbackArtwork, "https://img/brownie.jpg");
  // No artist photo resolved: song cover is the artwork, no fallback loop.
  const unresolved = buildRecapCards({
    ...full,
    topArtist: { name: "Cheema Y", seconds: 90_000, fallbackArtwork: "https://img/song-cover.jpg" }
  }).find((c) => c.id === "top-artist");
  assert.equal(unresolved?.artwork, "https://img/song-cover.jpg");
  assert.equal(unresolved?.fallbackArtwork, undefined);
});
