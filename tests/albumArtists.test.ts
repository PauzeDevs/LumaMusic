import test from "node:test";
import assert from "node:assert/strict";
import {
  linkedArtistNames,
  mergeArtistCredits,
  releaseHeaderArtists
} from "../services/youtubeMusicParsing";

// Bermuda Triangle (Cheema Y & Gur Sidhu) browse payload shape, verified
// live against InnerTube: header strapline credits both artists while
// every track row byline is blank.
const bermudaPayload = {
  header: {
    musicResponsiveHeaderRenderer: {
      title: { runs: [{ text: "Bermuda Triangle" }] },
      subtitle: { runs: [{ text: "Album" }, { text: " • " }, { text: "2026" }] },
      straplineTextOne: {
        runs: [
          { text: "Cheema Y", navigationEndpoint: { browseEndpoint: { browseId: "UCENfSbhakhx_AkS2SsPSf_g" } } },
          { text: " & " },
          { text: "Gur Sidhu", navigationEndpoint: { browseEndpoint: { browseId: "UC5RFfy546sgeEdO03RBqKyg" } } }
        ]
      },
      secondSubtitle: { runs: [{ text: "8 songs" }, { text: " • " }, { text: "18 minutes" }] }
    }
  }
};

test("album header credits every artist, independent of entry point", () => {
  assert.deepEqual(releaseHeaderArtists(bermudaPayload), ["Cheema Y", "Gur Sidhu"]);
});

test("blank track bylines inherit the full album credit", () => {
  const album = releaseHeaderArtists(bermudaPayload);
  assert.equal(mergeArtistCredits("Unknown Artist", album), "Cheema Y, Gur Sidhu");
  assert.equal(mergeArtistCredits("", album), "Cheema Y, Gur Sidhu");
});

test("single-collaborator track credit gains the other album artists", () => {
  // Opened from Gur Sidhu: track/navigation only named him.
  assert.equal(
    mergeArtistCredits("Gur Sidhu", ["Cheema Y", "Gur Sidhu"]),
    "Cheema Y, Gur Sidhu"
  );
  // Opened from Cheema Y: vice versa.
  assert.equal(
    mergeArtistCredits("Cheema Y", ["Cheema Y", "Gur Sidhu"]),
    "Cheema Y, Gur Sidhu"
  );
});

test("track-only features are kept after album artists, deduped", () => {
  assert.equal(
    mergeArtistCredits("Cheema Y, Gur Sidhu feat. Gurlez Akhtar", ["Cheema Y", "Gur Sidhu"]),
    "Cheema Y, Gur Sidhu, Gurlez Akhtar"
  );
  assert.equal(mergeArtistCredits("A", ["Various Artists"]), "A");
  assert.equal(mergeArtistCredits("Unknown Artist", []), "");
});

test("album card byline linked artists are all read", () => {
  const byline = {
    runs: [
      { text: "Album" },
      { text: " • " },
      { text: "Cheema Y", navigationEndpoint: { browseEndpoint: { browseId: "UCENfSbhakhx_AkS2SsPSf_g" } } },
      { text: " & " },
      { text: "Gur Sidhu", navigationEndpoint: { browseEndpoint: { browseId: "UC5RFfy546sgeEdO03RBqKyg" } } },
      { text: " • " },
      { text: "2026" }
    ]
  };
  assert.deepEqual(linkedArtistNames(byline), ["Cheema Y", "Gur Sidhu"]);
});

test("header without linked artists falls back to plain strapline, then empty", () => {
  assert.deepEqual(
    releaseHeaderArtists({ h: { musicDetailHeaderRenderer: { straplineTextOne: { runs: [{ text: "Solo Artist" }] } } } }),
    ["Solo Artist"]
  );
  assert.deepEqual(releaseHeaderArtists({}), []);
  assert.deepEqual(releaseHeaderArtists(null), []);
});
