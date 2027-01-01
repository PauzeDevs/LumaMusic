import * as SecureStore from "expo-secure-store";
import { Linking } from "react-native";
import type { ImportedPlaylistEntry } from "./playlistImport";
import { base64UrlEncode } from "./sha256";
import {
  parseSpotifyPlaylistsPage,
  parseSpotifyTrackItems,
  SPOTIFY_CLIENT_ID,
  SPOTIFY_REDIRECT_URI,
  buildSpotifyAuthorizeUrl,
  type SpotifyCallback,
  type SpotifyPlaylistSummary
} from "./spotifyImport";

export {
  buildSpotifyAuthorizeUrl,
  parseSpotifyCallback,
  parseSpotifyPlaylistsPage,
  parseSpotifyTrackItems,
  SPOTIFY_CLIENT_ID,
  SPOTIFY_REDIRECT_URI,
  SPOTIFY_SCOPES,
  type SpotifyCallback,
  type SpotifyPlaylistSummary
} from "./spotifyImport";

/**
 * Spotify account import via OAuth 2.0 Authorization Code + PKCE.
 *
 * The client ID is public (PKCE needs no client secret, and none is in
 * the app or repo). Login happens in the system browser on Spotify's
 * own page; Spotify redirects to the website callback
 * (https://lumamusic.devs.surf/spotify-callback.html — registered in
 * the Spotify dashboard), which deep-links back into the app as
 * lumamusic://spotify-callback?code=…&state=…. Tokens live only in the
 * platform keystore (expo-secure-store). Read-only scopes only.
 */
const TOKENS_KEY = "lumamusic-spotify-tokens";
const PENDING_KEY = "lumamusic-spotify-pending-auth";
const MAX_ENTRIES = 500;

type SpotifyTokens = { accessToken: string; refreshToken: string; expiresAt: number };

function randomToken(byteCount = 32): string {
  const bytes = new Uint8Array(byteCount);
  const cryptoObject = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => void } }).crypto;
  if (cryptoObject?.getRandomValues) {
    cryptoObject.getRandomValues(bytes);
  } else {
    // Fallback only if the runtime has no WebCrypto: mix time + Math.random.
    for (let i = 0; i < byteCount; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256) ^ ((Date.now() >> ((i % 4) * 8)) & 0xff);
    }
  }
  return base64UrlEncode(bytes);
}

/** Start login: stash verifier/state in the keystore, open Spotify. */
export async function startSpotifyLogin(): Promise<void> {
  const verifier = randomToken(48);
  const state = randomToken(24);
  await SecureStore.setItemAsync(PENDING_KEY, JSON.stringify({ verifier, state, at: Date.now() }));
  await Linking.openURL(buildSpotifyAuthorizeUrl(verifier, state));
}

async function storeTokens(payload: Record<string, unknown>, previousRefresh = ""): Promise<SpotifyTokens> {
  const accessToken = typeof payload.access_token === "string" ? payload.access_token : "";
  if (!accessToken) throw new Error("Spotify did not return an access token.");
  const tokens: SpotifyTokens = {
    accessToken,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : previousRefresh,
    expiresAt: Date.now() + Math.max(60, Number(payload.expires_in) || 3600) * 1000
  };
  await SecureStore.setItemAsync(TOKENS_KEY, JSON.stringify(tokens));
  return tokens;
}

async function tokenRequest(body: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString()
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const detail = typeof payload.error_description === "string" ? payload.error_description : `Spotify token request failed (${response.status}).`;
    throw new Error(detail);
  }
  return payload;
}

/** Exchange the callback code (verifying state) and store tokens. */
export async function completeSpotifyLogin(callback: SpotifyCallback): Promise<void> {
  if ("error" in callback) {
    throw new Error(callback.error === "access_denied"
      ? "Spotify login was cancelled."
      : `Spotify login failed (${callback.error}).`);
  }
  const raw = await SecureStore.getItemAsync(PENDING_KEY);
  await SecureStore.deleteItemAsync(PENDING_KEY).catch(() => undefined);
  let pending: { verifier?: string; state?: string; at?: number } = {};
  try { pending = raw ? JSON.parse(raw) as typeof pending : {}; } catch { pending = {}; }
  if (!pending.verifier || !pending.state || pending.state !== callback.state) {
    throw new Error("Spotify login state did not match. Please try connecting again.");
  }
  if (pending.at && Date.now() - pending.at > 15 * 60 * 1000) {
    throw new Error("Spotify login took too long. Please try connecting again.");
  }
  const payload = await tokenRequest({
    grant_type: "authorization_code",
    code: callback.code,
    redirect_uri: SPOTIFY_REDIRECT_URI,
    client_id: SPOTIFY_CLIENT_ID,
    code_verifier: pending.verifier
  });
  await storeTokens(payload);
}

async function loadTokens(): Promise<SpotifyTokens | null> {
  try {
    const raw = await SecureStore.getItemAsync(TOKENS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SpotifyTokens>;
    if (!parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken ?? "",
      expiresAt: Number(parsed.expiresAt) || 0
    };
  } catch {
    return null;
  }
}

export async function isSpotifyConnected(): Promise<boolean> {
  return (await loadTokens()) !== null;
}

export async function disconnectSpotify(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKENS_KEY).catch(() => undefined);
  await SecureStore.deleteItemAsync(PENDING_KEY).catch(() => undefined);
}

async function accessToken(): Promise<string> {
  const tokens = await loadTokens();
  if (!tokens) throw new Error("Connect Spotify first.");
  if (Date.now() < tokens.expiresAt - 60_000) return tokens.accessToken;
  if (!tokens.refreshToken) throw new Error("Spotify session expired. Connect Spotify again.");
  const payload = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: tokens.refreshToken,
    client_id: SPOTIFY_CLIENT_ID
  });
  return (await storeTokens(payload, tokens.refreshToken)).accessToken;
}

async function spotifyGet(path: string): Promise<Record<string, unknown>> {
  const token = await accessToken();
  const response = await fetch(`https://api.spotify.com/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (response.status === 401) throw new Error("Spotify session expired. Connect Spotify again.");
  if (response.status === 403) {
    throw new Error("Spotify refused this request. The app is in Personal/development mode, so only approved Spotify accounts can connect until extended quota is granted.");
  }
  if (!response.ok) throw new Error(`Spotify request failed (${response.status}).`);
  return await response.json() as Record<string, unknown>;
}

/** All of the user's playlists (paginated, capped for sanity). */
export async function fetchSpotifyPlaylists(): Promise<SpotifyPlaylistSummary[]> {
  const all: SpotifyPlaylistSummary[] = [];
  let path: string | null = "/me/playlists?limit=50&offset=0";
  while (path && all.length < 200) {
    const page = parseSpotifyPlaylistsPage(await spotifyGet(path));
    all.push(...page.playlists);
    path = page.next ? page.next.replace("https://api.spotify.com/v1", "") : null;
  }
  return all.slice(0, 200);
}

async function fetchPagedEntries(firstPath: string): Promise<ImportedPlaylistEntry[]> {
  const entries: ImportedPlaylistEntry[] = [];
  let path: string | null = firstPath;
  while (path && entries.length < MAX_ENTRIES) {
    const page = parseSpotifyTrackItems(await spotifyGet(path));
    entries.push(...page.entries);
    path = page.next ? page.next.replace("https://api.spotify.com/v1", "") : null;
  }
  return entries.slice(0, MAX_ENTRIES);
}

export function fetchSpotifyPlaylistEntries(playlistId: string): Promise<ImportedPlaylistEntry[]> {
  if (!/^[A-Za-z0-9]{10,40}$/.test(playlistId)) return Promise.reject(new Error("Invalid Spotify playlist."));
  return fetchPagedEntries(`/playlists/${playlistId}/tracks?limit=100&offset=0`);
}

export function fetchSpotifyLikedEntries(): Promise<ImportedPlaylistEntry[]> {
  return fetchPagedEntries("/me/tracks?limit=50&offset=0");
}
