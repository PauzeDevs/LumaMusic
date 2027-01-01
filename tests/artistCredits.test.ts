import test from "node:test";
import assert from "node:assert/strict";
import { aggregateArtistSeconds, splitArtistCredits } from "../services/artistCredits";

test("combined comma credit splits into individual artists", () => {
  assert.deepEqual(splitArtistCredits("Cheema Y, Gur Sidhu"), ["Cheema Y", "Gur Sidhu"]);
});

test("feat, ft, ampersand and x credits split", () => {
  assert.deepEqual(splitArtistCredits("A feat. B"), ["A", "B"]);
  assert.deepEqual(splitArtistCredits("A ft B"), ["A", "B"]);
  assert.deepEqual(splitArtistCredits("A featuring B"), ["A", "B"]);
  assert.deepEqual(splitArtistCredits("A & B"), ["A", "B"]);
  assert.deepEqual(splitArtistCredits("A x B"), ["A", "B"]);
  assert.deepEqual(splitArtistCredits("A, B & C feat. D"), ["A", "B", "C", "D"]);
});

test("single artist and junk credits are unchanged or empty", () => {
  assert.deepEqual(splitArtistCredits("Cheema Y"), ["Cheema Y"]);
  assert.deepEqual(splitArtistCredits("  Cheema Y  "), ["Cheema Y"]);
  assert.deepEqual(splitArtistCredits(""), []);
  assert.deepEqual(splitArtistCredits(null), []);
  assert.deepEqual(splitArtistCredits(undefined), []);
  assert.deepEqual(splitArtistCredits("A, a"), ["A"]);
});

test("stored combined entries aggregate per artist on read", () => {
  const totals = aggregateArtistSeconds([
    { artist: "Cheema Y, Gur Sidhu", seconds: 60 },
    { artist: "Cheema Y", seconds: 30 },
    { artist: "Gur Sidhu feat. Cheema Y", seconds: 10 }
  ]);
  assert.equal(totals.get("Cheema Y"), 100);
  assert.equal(totals.get("Gur Sidhu"), 70);
  assert.equal(totals.has("Cheema Y, Gur Sidhu"), false);
  assert.equal(totals.size, 2);
});

test("top artist is a single name, never a combined credit", () => {
  const totals = aggregateArtistSeconds([{ artist: "Cheema Y, Gur Sidhu", seconds: 60 }]);
  const top = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
  assert.ok(top[0] === "Cheema Y" || top[0] === "Gur Sidhu");
});
