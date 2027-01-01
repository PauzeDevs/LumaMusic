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

import { extractGenericPlaylist } from "../services/playlistLink";

test("parses apple album/song/embed, hungama playlists, soundcloud short links", () => {
  assert.equal(parsePlaylistLink("https://music.apple.com/in/album/luxury/6838298907?i=6838298913")?.provider, "apple");
  assert.equal(parsePlaylistLink("https://music.apple.com/in/song/luxury/6838298913")?.provider, "apple");
  assert.equal(parsePlaylistLink("https://embed.music.apple.com/ch/playlist/x/pl.u-WabZ6BRtddRxgZ")?.provider, "apple");
  assert.equal(parsePlaylistLink("https://www.hungama.com/playlists/dolby-atmos-collection/107457/")?.provider, "hungama");
  assert.equal(parsePlaylistLink("https://on.soundcloud.com/AbC123")?.provider, "soundcloud");
  assert.equal(parsePlaylistLink("https://wynk.in/music/album/mei/pp_Di123456")?.provider, "wynk");
});

test("extracts tidal embed metadata assignment", () => {
  const html = `<script>window.tidalMediaSessionMetadata={"1":{"title":"Pull Up","artist":"Cheema Y","album":"Pull Up"},"2":{"title":"Brownie","artist":"Cheema Y","album":"Area 51"}};</script>`;
  assert.deepEqual(extractGenericPlaylist(html).entries, [
    { title: "Pull Up", artist: "Cheema Y" },
    { title: "Brownie", artist: "Cheema Y" }
  ]);
});

test("extracts jiosaavn initial data with title objects and roles", () => {
  const blob = JSON.stringify({ playlist: { playlist: { title: { text: "Hits" }, list: [
    { type: "song", title: { text: "Ranjha" }, duration: 214, artists: [
      { name: "B Praak", role: "singer" }, { name: "B Praak", role: "music" }, { name: "Actor", role: "starring" }] }
  ] } } }).replace('"duration":214', '"duration":214,"when":new Date("2027-01-01T00:00:00Z")');
  const html = `<script>window.__INITIAL_DATA__ = ${blob};</script>`;
  const result = extractGenericPlaylist(html);
  assert.deepEqual(result.entries, [{ title: "Ranjha", artist: "B Praak", durationMs: 214000 }]);
});

test("extracts soundcloud hydration tracks and gaana JSON-LD album tracks", () => {
  const sc = `<script>window.__sc_hydration = ${JSON.stringify([{ hydratable: "playlist", data: { title: "Set", tracks: [
    { title: "Song One", duration: 180000, user: { username: "Artist" } }] } }])};</script>`;
  assert.deepEqual(extractGenericPlaylist(sc).entries, [{ title: "Song One", artist: "Artist", durationMs: 180000 }]);
  const gaana = `<script type="application/ld+json">${JSON.stringify({ "@type": "MusicAlbum", name: "Album", byArtist: [{ "@type": "Person", name: "Singer" }], track: [
    { "@type": "MusicRecording", name: "Track A", duration: "PT3M14S" }] })}</script>`;
  assert.deepEqual(extractGenericPlaylist(gaana).entries, [{ title: "Track A", artist: "Singer", durationMs: 194000 }]);
});

test("apple duration milliseconds are not multiplied again; playlist header is not a track", () => {
  const data = [{ data: { sections: [{ items: [
    { title: "Luxury", subtitle: "Cheema Y & Gur Sidhu", duration: 194000 },
    { title: "Luxury", subtitle: "Cheema Y, Gur Sidhu", duration: 194000 }
  ] }] } }];
  const html = `<meta property="og:title" content="Today’s Hits on Apple Music"><script id="serialized-server-data" type="application/json">${JSON.stringify(data)}</script>`;
  assert.deepEqual(extractApplePlaylist(html).entries, [
    { title: "Luxury", artist: "Cheema Y & Gur Sidhu", durationMs: 194000 }
  ]);
});
