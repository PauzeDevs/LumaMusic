import test from "node:test";
import assert from "node:assert/strict";
import { extractApplePlaylist, extractSpotifyEmbed, parsePlaylistLink } from "../services/playlistLink";

test("parses spotify, apple and youtube playlist links", () => {
  assert.deepEqual(parsePlaylistLink("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x"),
    { provider: "spotify", id: "37i9dQZF1DXcBWIGoYBM5M", fetchUrl: "https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M" });
  assert.equal(parsePlaylistLink("https://music.apple.com/in/playlist/punjabi-hits/pl.123abc456")?.provider, "apple");
  assert.equal(parsePlaylistLink("https://music.youtube.com/playlist?list=PL1234567890abc")?.provider, "youtube");
  assert.equal(parsePlaylistLink("https://open.spotify.com/track/37i9dQZF1DXcBWIGoYBM5M"), null);
  assert.equal(parsePlaylistLink("not a url"), null);
});
test("extracts spotify embed tracklist", () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { name: "Hits", trackList: [{ title: "Brownie", subtitle: "Cheema Y" }, { title: "", subtitle: "x" }] } } } } } })}</script>`;
  assert.deepEqual(extractSpotifyEmbed(html), { name: "Hits", entries: [{ title: "Brownie", artist: "Cheema Y" }] });
  assert.deepEqual(extractSpotifyEmbed("<html></html>"), { name: "", entries: [] });
});
test("extracts apple serialized songs without duplicates", () => {
  const data = [{ data: { sections: [{ items: [
    { kind: "song", name: "Pull Up", artistName: "Cheema Y" },
    { kind: "song", name: "Pull Up", artistName: "Cheema Y" },
    { kind: "playlist", name: "Hits", artistName: "Apple Music" }
  ] }] } }];
  const html = `<meta property="og:title" content="Punjabi Hits by Apple Music"><script id="serialized-server-data" type="application/json">${JSON.stringify(data)}</script>`;
  const result = extractApplePlaylist(html);
  assert.equal(result.name, "Punjabi Hits");
  assert.deepEqual(result.entries, [{ title: "Pull Up", artist: "Cheema Y" }]);
});
