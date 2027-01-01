import test from "node:test";
import assert from "node:assert/strict";
import { artworkBucket, artworkUrlForSize, bestArtworkUrl } from "../services/artworkUrl";
import { bottomContentPadding } from "../services/bottomChrome";
import { isLikedId, likedIdSet } from "../services/likedSet";
import { darkColors, lightColors } from "../theme/colors";

test("artwork buckets: thumbs never request 1200px, heroes cap at 1200px", () => {
  assert.equal(artworkBucket(44 * 3), 192);
  assert.equal(artworkBucket(156 * 3), 768);
  assert.equal(artworkBucket(400 * 3), 1200);
  assert.equal(artworkBucket(99999), 1200);
  assert.equal(
    artworkUrlForSize("https://lh3.googleusercontent.com/abc=w1200-h1200-l90-rj", 132),
    "https://lh3.googleusercontent.com/abc=w192-h192-l90-rj"
  );
  assert.equal(
    artworkUrlForSize("https://yt3.ggpht.com/xyz=s1200-c-k", 144),
    "https://yt3.ggpht.com/xyz=s192-c-k"
  );
  // ytimg: small surfaces get hqdefault, large keep maxresdefault.
  assert.equal(
    artworkUrlForSize("https://i.ytimg.com/vi/214_iL5BQrI/maxresdefault.jpg", 132),
    "https://i.ytimg.com/vi/214_iL5BQrI/hqdefault.jpg"
  );
  assert.equal(
    artworkUrlForSize("https://i.ytimg.com/vi/214_iL5BQrI/hqdefault.jpg", 1200),
    "https://i.ytimg.com/vi/214_iL5BQrI/maxresdefault.jpg"
  );
  // Stored/best quality is unchanged; non-CDN passes through.
  assert.equal(bestArtworkUrl("https://lh3.googleusercontent.com/abc=w60-h60"), "https://lh3.googleusercontent.com/abc=w1200-h1200");
  assert.equal(artworkUrlForSize("file:///local/cover.jpg", 132), "file:///local/cover.jpg");
});

test("bottom padding clears tab bar + mini player on tabs, mini player elsewhere", () => {
  // Tab: inset + 60 tab bar + 8 gap + 62 mini + 20 breathing room.
  assert.equal(bottomContentPadding(24, true), 174);
  assert.equal(bottomContentPadding(0, true), 160);
  // Pushed: inset + 62 mini + 20.
  assert.equal(bottomContentPadding(24, false), 106);
  assert.equal(bottomContentPadding(0, false), 92);
});

test("liked set is built once per array identity and answers in O(1)", () => {
  const liked = [{ id: "a" }, { id: "b" }];
  assert.equal(likedIdSet(liked), likedIdSet(liked));
  assert.equal(isLikedId(liked, "a"), true);
  assert.equal(isLikedId(liked, "zzz"), false);
  const next = [{ id: "c" }];
  assert.notEqual(likedIdSet(next), likedIdSet(liked));
  assert.equal(isLikedId(next, "a"), false);
});

function luminance(hex: string): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const r = channel(parseInt(hex.slice(1, 3), 16));
  const g = channel(parseInt(hex.slice(3, 5), 16));
  const b = channel(parseInt(hex.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("secondary text tokens meet 4.5:1 on their backgrounds", () => {
  // Light palette hex tokens directly.
  assert.ok(contrast(lightColors.muted, lightColors.background) >= 4.5, "light muted");
  assert.ok(contrast(lightColors.subtle, lightColors.background) >= 4.5, "light subtle");
  // Dark palette: white at alpha over black -> equivalent grey.
  const grey = (alpha: number) => {
    const v = Math.round(255 * alpha).toString(16).padStart(2, "0");
    return `#${v}${v}${v}`;
  };
  const alphaOf = (value: string) => Number(value.match(/,([\d.]+)\)$/)?.[1]);
  assert.ok(contrast(grey(alphaOf(darkColors.muted)), darkColors.background) >= 4.5, "dark muted");
  assert.ok(contrast(grey(alphaOf(darkColors.subtle)), darkColors.background) >= 4.5, "dark subtle");
});
