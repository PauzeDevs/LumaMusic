import assert from "node:assert/strict";
import test from "node:test";
import { pickBecauseYouListenArtist } from "../services/homeHero";

const day = (tracks: Record<string, { artist: string; title: string; artwork: string; seconds: number; plays: number }>) => ({ tracks });

test("hero artist is the most-listened artist across days, with their top track artwork", () => {
  const hero = pickBecauseYouListenArtist({
    "2026-12-30": day({
      a: { artist: "Cheema Y", title: "Pull Up", artwork: "https://img/pull.jpg", seconds: 600, plays: 3 },
      b: { artist: "Ed Sheeran", title: "Shape of You", artwork: "https://img/shape.jpg", seconds: 900, plays: 4 }
    }),
    "2026-12-31": day({
      c: { artist: "Cheema Y", title: "G-Star", artwork: "https://img/gstar.jpg", seconds: 700, plays: 3 }
    })
  });
  assert.deepEqual(hero, { artist: "Cheema Y", artwork: "https://img/gstar.jpg", topTrackTitle: "G-Star" });
});

test("plays break a seconds tie and zero-second rows never win", () => {
  const hero = pickBecauseYouListenArtist({
    "2026-12-31": day({
      a: { artist: "A", title: "One", artwork: "", seconds: 300, plays: 1 },
      b: { artist: "B", title: "Two", artwork: "", seconds: 300, plays: 5 },
      c: { artist: "C", title: "Three", artwork: "", seconds: 0, plays: 99 }
    })
  });
  assert.equal(hero?.artist, "B");
  assert.equal(hero?.artwork, undefined);
});

test("recents fill in only when there are no stats, and empty input gives no hero", () => {
  assert.equal(pickBecauseYouListenArtist({}, []), null);
  assert.equal(pickBecauseYouListenArtist({}), null);
  const hero = pickBecauseYouListenArtist({}, [
    { artist: "Cheema Y", title: "Pull Up", artwork: "https://img/pull.jpg" },
    { artist: "Ed Sheeran", title: "Shape of You" },
    { artist: "Cheema Y", title: "G-Star" }
  ]);
  assert.deepEqual(hero, { artist: "Cheema Y", artwork: "https://img/pull.jpg", topTrackTitle: "Pull Up" });
});
