import test from "node:test";
import assert from "node:assert/strict";
import { upgradeArtworkUrl } from "../services/artworkUrl";

test("artwork upgraded to highest res regardless of stored size", () => {
  assert.equal(
    upgradeArtworkUrl("https://lh3.googleusercontent.com/abc=w60-h60-l90-rj"),
    "https://lh3.googleusercontent.com/abc=w1200-h1200"
  );
  assert.equal(
    upgradeArtworkUrl("https://yt3.ggpht.com/xyz=s88-c-k-c0x00ffffff-no-rj"),
    "https://yt3.ggpht.com/xyz=s1200"
  );
  assert.equal(
    upgradeArtworkUrl("https://i.ytimg.com/vi/214_iL5BQrI/hqdefault.jpg"),
    "https://i.ytimg.com/vi/214_iL5BQrI/maxresdefault.jpg"
  );
  assert.equal(upgradeArtworkUrl("file:///local/cover.jpg"), "file:///local/cover.jpg");
  assert.equal(upgradeArtworkUrl(""), "");
});
