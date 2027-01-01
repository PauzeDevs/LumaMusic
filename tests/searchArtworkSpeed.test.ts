import test from "node:test";
import assert from "node:assert/strict";
import { bestArtworkUrl, safeArtworkParam } from "../services/artworkUrl";

test("best artwork: googleusercontent size tokens upgraded, flags kept", () => {
  assert.equal(
    bestArtworkUrl("https://lh3.googleusercontent.com/abc=w120-h120-l90-rj"),
    "https://lh3.googleusercontent.com/abc=w1200-h1200-l90-rj"
  );
  assert.equal(
    bestArtworkUrl("https://yt3.ggpht.com/xyz=s88-c-k-c0x00ffffff-no-rj"),
    "https://yt3.ggpht.com/xyz=s1200-c-k-c0x00ffffff-no-rj"
  );
  assert.equal(
    bestArtworkUrl("https://lh3.googleusercontent.com/s120/photo.jpg"),
    "https://lh3.googleusercontent.com/s1200/photo.jpg"
  );
});

test("best artwork: ytimg thumbs become maxresdefault", () => {
  assert.equal(
    bestArtworkUrl("https://i.ytimg.com/vi/214_iL5BQrI/hqdefault.jpg"),
    "https://i.ytimg.com/vi/214_iL5BQrI/maxresdefault.jpg"
  );
  assert.equal(
    bestArtworkUrl("https://i.ytimg.com/vi/214_iL5BQrI/mqdefault.webp"),
    "https://i.ytimg.com/vi/214_iL5BQrI/maxresdefault.webp"
  );
});

test("best artwork: non-CDN and already-best URLs unchanged; param sanitised+upgraded", () => {
  assert.equal(bestArtworkUrl("https://example.com/a=w120-h120.jpg"), "https://example.com/a=w120-h120.jpg");
  assert.equal(
    bestArtworkUrl("https://lh3.googleusercontent.com/abc=w1200-h1200"),
    "https://lh3.googleusercontent.com/abc=w1200-h1200"
  );
  assert.equal(safeArtworkParam("https://evil.example/x.jpg"), "");
  assert.equal(
    safeArtworkParam("https://lh3.googleusercontent.com/abc=w60-h60"),
    "https://lh3.googleusercontent.com/abc=w1200-h1200"
  );
});
