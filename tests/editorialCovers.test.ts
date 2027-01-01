import test from "node:test";
import assert from "node:assert/strict";
import {
  EDITORIAL_PLAYLISTS,
  HOME_EDITORIAL_SHELVES,
  artistEditorialShelves,
  editorialTopArtists
} from "../services/editorialTracks";
import { isCreditableArtistName } from "../services/artistCredits";
import { pickBecauseYouListenArtist } from "../services/homeHero";

// Regression (2027-01-01 screenshot): Hindi Hits, Pop Hits and an
// "Unknown Artist Essentials" card all wore a lingerie "Touch of Passion"
// cover because editorial cards borrowed tracks[index].artwork.
test("editorial covers carry no artwork/photo field at all", () => {
  const items = [
    ...EDITORIAL_PLAYLISTS,
    ...HOME_EDITORIAL_SHELVES.flatMap((shelf) => shelf.items),
    ...artistEditorialShelves(["Cheema Y"]).flatMap((shelf) => shelf.items)
  ];
  assert.ok(items.length > 0);
  for (const item of items) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ["cover", "id", "palette", "query", "title"],
      `${item.id} must be palette/pattern/logo genre art only`
    );
  }
  const hindi = HOME_EDITORIAL_SHELVES.flatMap((s) => s.items).find((i) => i.id === "hindi-hits");
  const pop = HOME_EDITORIAL_SHELVES.flatMap((s) => s.items).find((i) => i.id === "pop-hits");
  assert.equal(hindi?.cover, "Hindi");
  assert.equal(pop?.cover, "Pop");
});

test("Unknown Artist never becomes an Essentials shelf", () => {
  assert.deepEqual(editorialTopArtists(["Unknown Artist", "unknown artist", "Various Artists", "", null]), []);
  assert.deepEqual(artistEditorialShelves(["Unknown Artist"]), []);
  const shelves = artistEditorialShelves(editorialTopArtists(["Unknown Artist", "Cheema Y, Gur Sidhu"]));
  const titles = shelves.flatMap((s) => s.items.map((i) => i.title));
  assert.ok(!titles.some((t) => /unknown/i.test(t)), titles.join(", "));
});

test("combined credits split into individual Essentials artists", () => {
  assert.deepEqual(
    editorialTopArtists(["Cheema Y, Gur Sidhu, Gurlez Akhtar", "Cheema Y", "Mankirt Aulakh"]),
    ["Cheema Y", "Gur Sidhu", "Gurlez Akhtar", "Mankirt Aulakh"]
  );
  const essentials = artistEditorialShelves(["Cheema Y", "Gur Sidhu"])[0];
  assert.deepEqual(essentials.items.map((i) => i.title), ["Cheema Y Essentials", "Gur Sidhu Essentials"]);
});

test("explicit/sexual cover text is filtered from artist shelves", () => {
  assert.deepEqual(editorialTopArtists(["Lingerie Nights", "Explicit XXX", "Cheema Y"]), ["Cheema Y"]);
});

test("placeholder credits are not creditable artist names", () => {
  assert.equal(isCreditableArtistName("Unknown Artist"), false);
  assert.equal(isCreditableArtistName(" unknown "), false);
  assert.equal(isCreditableArtistName("Various Artists"), false);
  assert.equal(isCreditableArtistName("Cheema Y"), true);
});

test("hero never crowns Unknown Artist or its artwork", () => {
  const hero = pickBecauseYouListenArtist({
    "2027-01-01": { tracks: {
      a: { artist: "Unknown Artist", title: "Touch of Passion", artwork: "https://img/sexual.jpg", seconds: 9999, plays: 99 },
      b: { artist: "Cheema Y", title: "Luxury", artwork: "https://img/luxury.jpg", seconds: 60, plays: 1 }
    } }
  });
  assert.equal(hero?.artist, "Cheema Y");
  assert.equal(pickBecauseYouListenArtist({}, [{ artist: "Unknown Artist", title: "X", artwork: "https://img/x.jpg" }]), null);
});
