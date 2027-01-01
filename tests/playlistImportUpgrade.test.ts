import test from "node:test";
import assert from "node:assert/strict";
import { parsePlaylistExport } from "../services/playlistImport";
import {
  extractGenericPlaylist,
  parseDeezerTracks,
  parsePlaylistLink
} from "../services/playlistLink";
import { durationSimilarity, isConfidentMatch, matchQuery, rankCandidates } from "../services/playlistMatch";
import { pkceCodeChallenge, sha256Bytes } from "../services/sha256";
import {
  buildSpotifyAuthorizeUrl,
  parseSpotifyCallback,
  parseSpotifyPlaylistsPage,
  parseSpotifyTrackItems,
  SPOTIFY_REDIRECT_URI
} from "../services/spotifyImport";
import { appendTimelineStep, sanitizeTimeline, timelineOffsetLabel, timelineStep } from "../services/importTimeline";
import { sanitizeImportHistory } from "../services/importHistory";
import type { MusicTrack } from "../types/music";

const track = (id: string, title: string, artist: string, durationMs = 200_000): MusicTrack => ({
  id, title, artist, artwork: "", durationMs, source: "youtube_music", isStreamable: true
});

test("public links parse for every supported service, rebuilt clean", () => {
  assert.equal(parsePlaylistLink("https://tidal.com/browse/playlist/123e4567-e89b-12d3-a456-426614174000")?.provider, "tidal");
  assert.deepEqual(
    parsePlaylistLink("https://tidal.com/browse/playlist/123e4567-e89b-12d3-a456-426614174000"),
    { provider: "tidal", id: "123e4567-e89b-12d3-a456-426614174000", fetchUrl: "https://embed.tidal.com/playlists/123e4567-e89b-12d3-a456-426614174000" }
  );
  assert.equal(parsePlaylistLink("https://www.jiosaavn.com/featured/punjabi-hits/abc123XYZ")?.provider, "jiosaavn");
  assert.equal(parsePlaylistLink("https://www.jiosaavn.com/album/area-51/xyz789")?.provider, "jiosaavn");
  assert.deepEqual(parsePlaylistLink("https://www.deezer.com/us/playlist/123456789"), { provider: "deezer", id: "123456789" });
  assert.equal(parsePlaylistLink("https://soundcloud.com/someuser/sets/my-mix")?.provider, "soundcloud");
  assert.equal(parsePlaylistLink("https://gaana.com/playlist/gaana-dj-punjabi-hits")?.provider, "gaana");
  assert.equal(parsePlaylistLink("https://wynk.in/music/playlist/punjabi-hits/bb_123")?.provider, "wynk");
  assert.equal(parsePlaylistLink("https://www.hungama.com/music/playlist/punjabi-hits/12345")?.provider, "hungama");
  assert.deepEqual(
    parsePlaylistLink("https://music.amazon.in/playlists/B0123ABC45?ref=share"),
    { provider: "amazon", id: "B0123ABC45", fetchUrl: "https://music.amazon.in/playlists/B0123ABC45" }
  );
  assert.equal(parsePlaylistLink("https://music.amazon.com/albums/B0123ABC45")?.provider, "amazon");
  // Unsupported / unsafe shapes stay unsupported.
  assert.equal(parsePlaylistLink("https://soundcloud.com/someuser/a-track"), null);
  assert.equal(parsePlaylistLink("https://tidal.com/browse/track/123"), null);
  assert.equal(parsePlaylistLink("https://evil.example.com/playlists/B0123ABC45"), null);
});

test("generic extractor reads JSON-LD tracks with duration and dedupes", () => {
  const data = {
    "@type": "MusicPlaylist",
    name: "Punjabi Hits",
    track: [
      { "@type": "MusicRecording", name: "Pull Up", byArtist: undefined, artist: "Cheema Y", duration: 180 },
      { "@type": "MusicRecording", name: "Pull Up", artist: "Cheema Y", duration: 180 },
      { "@type": "MusicRecording", name: "Brownie", artist: [{ name: "Cheema Y" }, { name: "Gur Sidhu" }], isrc: "INXYZ1234567" },
      { "@type": "MusicPlaylist", name: "Nested", artist: "Someone" }
    ]
  };
  const html = `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  const result = extractGenericPlaylist(html);
  assert.equal(result.name, "Punjabi Hits");
  assert.deepEqual(result.entries, [
    { title: "Pull Up", artist: "Cheema Y", durationMs: 180_000 },
    { title: "Brownie", artist: "Cheema Y, Gur Sidhu", isrc: "INXYZ1234567" }
  ]);
  assert.deepEqual(extractGenericPlaylist("<html><body>login wall</body></html>"), { name: "", entries: [] });
});

test("deezer tracks carry duration and ISRC", () => {
  assert.deepEqual(parseDeezerTracks({
    data: [
      { title: "Pull Up", duration: 180, isrc: "INXYZ1234567", artist: { name: "Cheema Y" } },
      { title: "", duration: 10, artist: { name: "X" } }
    ]
  }), [{ title: "Pull Up", artist: "Cheema Y", durationMs: 180_000, isrc: "INXYZ1234567" }]);
});

test("JSON and CSV exports keep duration and ISRC when reported", () => {
  const json = JSON.stringify({ items: [{ track: { name: "Pull Up", artists: [{ name: "Cheema Y" }], duration_ms: 180000, external_ids: { isrc: "INXYZ1234567" } } }] });
  assert.deepEqual(parsePlaylistExport(json), [
    { title: "Pull Up", artist: "Cheema Y", durationMs: 180_000, isrc: "INXYZ1234567" }
  ]);
  assert.deepEqual(
    parsePlaylistExport("Track Name,Artist Name,ISRC,Duration (ms)\nPull Up,Cheema Y,INXYZ1234567,180000"),
    [{ title: "Pull Up", artist: "Cheema Y", durationMs: 180_000, isrc: "INXYZ1234567" }]
  );
});

test("matching scores duration and prefers the right version", () => {
  assert.equal(durationSimilarity(180_000, 181_000), 1);
  assert.equal(durationSimilarity(180_000, 240_000), 0);
  assert.equal(durationSimilarity(undefined, 180_000), null);
  const entry = { title: "Pull Up", artist: "Cheema Y", durationMs: 180_000 };
  const ranked = rankCandidates(entry, [
    track("extended", "Pull Up", "Cheema Y", 320_000),
    track("studio", "Pull Up", "Cheema Y", 181_000),
    track("other", "Something Else", "Cheema Y", 180_000)
  ]);
  assert.equal(ranked[0].track.id, "studio");
  assert.equal(isConfidentMatch(entry, ranked[0]), true);
  assert.equal(isConfidentMatch(entry, ranked[2]), false);
  assert.equal(matchQuery({ ...entry, isrc: "INXYZ1234567" }, true), "INXYZ1234567");
  assert.equal(matchQuery(entry), "Pull Up Cheema Y");
});

test("sha256 and PKCE challenge match known vectors", () => {
  const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(hex(sha256Bytes(new TextEncoder().encode("abc"))),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(hex(sha256Bytes(new Uint8Array())),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  // RFC 7636 appendix B vector.
  assert.equal(
    pkceCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  );
});

test("spotify authorize URL uses PKCE and the website callback", () => {
  const url = new URL(buildSpotifyAuthorizeUrl("verifier-123", "state-456"));
  assert.equal(url.origin + url.pathname, "https://accounts.spotify.com/authorize");
  assert.equal(url.searchParams.get("redirect_uri"), "https://lumamusic.devs.surf/spotify-callback.html");
  assert.equal(SPOTIFY_REDIRECT_URI, "https://lumamusic.devs.surf/spotify-callback.html");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), pkceCodeChallenge("verifier-123"));
  assert.match(url.searchParams.get("scope") ?? "", /playlist-read-private/);
  assert.match(url.searchParams.get("scope") ?? "", /user-library-read/);
  assert.equal(url.searchParams.get("client_secret"), null);
});

test("spotify callback parsing only accepts the app deep link", () => {
  assert.deepEqual(parseSpotifyCallback("lumamusic://spotify-callback?code=abc&state=xyz"), { code: "abc", state: "xyz" });
  assert.deepEqual(parseSpotifyCallback("lumamusic://spotify-callback?error=access_denied"), { error: "access_denied" });
  assert.equal(parseSpotifyCallback("https://lumamusic.devs.surf/spotify-callback.html?code=abc"), null);
  assert.equal(parseSpotifyCallback("lumamusic://import?url=x"), null);
});

test("spotify pages parse playlists and track entries, skipping locals/episodes", () => {
  assert.deepEqual(parseSpotifyPlaylistsPage({
    items: [{ id: "abc123", name: "Mix", tracks: { total: 42 } }, { name: "no id" }],
    next: "https://api.spotify.com/v1/me/playlists?offset=50"
  }), {
    playlists: [{ id: "abc123", name: "Mix", trackCount: 42 }],
    next: "https://api.spotify.com/v1/me/playlists?offset=50"
  });
  assert.deepEqual(parseSpotifyTrackItems({
    items: [
      { track: { name: "Pull Up", type: "track", duration_ms: 180000, artists: [{ name: "Cheema Y" }, { name: "Gur Sidhu" }], external_ids: { isrc: "INXYZ1234567" } } },
      { track: { name: "Local file", is_local: true, artists: [] } },
      { track: { name: "Podcast ep", type: "episode", artists: [] } },
      { track: null }
    ],
    next: null
  }), {
    entries: [{ title: "Pull Up", artist: "Cheema Y, Gur Sidhu", durationMs: 180_000, isrc: "INXYZ1234567" }],
    next: null
  });
});

test("timeline appends, replaces by id, offsets and sanitizes", () => {
  let steps = [timelineStep("started", "Started", 1000)];
  steps = appendTimelineStep(steps, timelineStep("fetched", "50 tracks", 3500));
  steps = appendTimelineStep(steps, timelineStep("fetched", "60 tracks", 4000));
  assert.equal(steps.length, 2);
  assert.equal(steps[1].label, "60 tracks");
  assert.equal(timelineOffsetLabel(steps, steps[1]), "+3.0s");
  assert.deepEqual(sanitizeTimeline([{ id: "a", label: "A", at: 5 }, { id: 1 }, "junk", null]),
    [{ id: "a", label: "A", at: 5 }]);
  assert.deepEqual(sanitizeTimeline("nope"), []);
});

test("import history sanitizes and caps records", () => {
  const records = sanitizeImportHistory([
    { provider: "jiosaavn", name: "Hits", sourceRef: "https://www.jiosaavn.com/featured/x/y", matched: 10, unmatched: 2, playlistId: "local-1", at: 2000, timeline: [{ id: "started", label: "Started", at: 1000 }] },
    { provider: "", at: 3000 },
    "junk",
    { provider: "spotify-account", name: "Mix", matched: "5", at: 1000 }
  ]);
  assert.equal(records.length, 2);
  assert.equal(records[0].provider, "jiosaavn");
  assert.equal(records[0].timeline.length, 1);
  assert.equal(records[1].matched, 5);
  assert.deepEqual(sanitizeImportHistory(null), []);
});
