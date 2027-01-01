import type { ImportedPlaylistEntry } from "./playlistImport";
import { pkceCodeChallenge } from "./sha256";

/**
 * Pure Spotify OAuth/import helpers (no React Native imports, so they
 * are unit-testable). The client ID is public: PKCE needs no client
 * secret, and none exists in the app or repo. Login happens in the
 * system browser on Spotify's own page; Spotify redirects to the
 * website callback registered in the dashboard, which deep-links back
 * into the app. Read-only scopes only.
 */
export const SPOTIFY_CLIENT_ID = "da5336b1d5c14627b6943dee9893838a";
export const SPOTIFY_REDIRECT_URI = "https://lumamusic.devs.surf/spotify-callback.html";
export const SPOTIFY_SCOPES = "playlist-read-private playlist-read-collaborative user-library-read";



export function buildSpotifyAuthorizeUrl(verifier: string, state: string): string {
  const params = new URLSearchParams({
    client_id: SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: SPOTIFY_REDIRECT_URI,
    code_challenge_method: "S256",
    code_challenge: pkceCodeChallenge(verifier),
    state,
    scope: SPOTIFY_SCOPES
  });
  return `https://accounts.spotify.com/authorize?${params.toString()}`;
}

export type SpotifyCallback = { code: string; state: string } | { error: string };

export function parseSpotifyCallback(url: string): SpotifyCallback | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "lumamusic:" || parsed.hostname !== "spotify-callback") return null;
  const error = parsed.searchParams.get("error");
  if (error) return { error };
  const code = parsed.searchParams.get("code") ?? "";
  const state = parsed.searchParams.get("state") ?? "";
  if (!code) return { error: "missing_code" };
  return { code, state };
}

export type SpotifyPlaylistSummary = { id: string; name: string; trackCount: number };

export function parseSpotifyPlaylistsPage(payload: unknown): { playlists: SpotifyPlaylistSummary[]; next: string | null } {
  const record = (payload ?? {}) as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  const playlists: SpotifyPlaylistSummary[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const playlist = item as Record<string, unknown>;
    const id = typeof playlist.id === "string" ? playlist.id : "";
    if (!id) continue;
    const tracks = (playlist.tracks ?? {}) as Record<string, unknown>;
    playlists.push({
      id,
      name: typeof playlist.name === "string" && playlist.name.trim() ? playlist.name.trim() : "Spotify playlist",
      trackCount: Math.max(0, Math.floor(Number(tracks.total) || 0))
    });
  }
  return { playlists, next: typeof record.next === "string" ? record.next : null };
}

export function parseSpotifyTrackItems(payload: unknown): { entries: ImportedPlaylistEntry[]; next: string | null } {
  const record = (payload ?? {}) as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  const entries: ImportedPlaylistEntry[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const wrapper = item as Record<string, unknown>;
    const track = (wrapper.track ?? wrapper) as Record<string, unknown>;
    if (!track || track.is_local === true || track.type === "episode") continue;
    const title = typeof track.name === "string" ? track.name.trim() : "";
    if (!title) continue;
    const artists = Array.isArray(track.artists) ? track.artists : [];
    const artist = artists
      .map((entry) => (entry && typeof entry === "object" ? String((entry as Record<string, unknown>).name ?? "").trim() : ""))
      .filter(Boolean)
      .join(", ");
    const externalIds = (track.external_ids ?? {}) as Record<string, unknown>;
    const isrc = typeof externalIds.isrc === "string" && externalIds.isrc.trim() ? externalIds.isrc.trim() : undefined;
    const durationMs = Number(track.duration_ms);
    entries.push({
      title,
      artist,
      ...(Number.isFinite(durationMs) && durationMs > 0 ? { durationMs } : {}),
      ...(isrc ? { isrc } : {})
    });
  }
  return { entries, next: typeof record.next === "string" ? record.next : null };
}

