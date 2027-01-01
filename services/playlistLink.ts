import { entryExtras, type ImportedPlaylistEntry } from "./playlistImport";

export type PlaylistProvider =
  | "spotify" | "apple" | "youtube" | "tidal" | "jiosaavn" | "deezer"
  | "soundcloud" | "gaana" | "wynk" | "hungama" | "amazon";

export const PLAYLIST_PROVIDER_LABELS: Record<PlaylistProvider, string> = {
  spotify: "Spotify",
  apple: "Apple Music",
  youtube: "YouTube Music",
  tidal: "Tidal",
  jiosaavn: "JioSaavn",
  deezer: "Deezer",
  soundcloud: "SoundCloud",
  gaana: "Gaana",
  wynk: "Wynk Music",
  hungama: "Hungama",
  amazon: "Amazon Music"
};

export type PlaylistLink =
  | { provider: Exclude<PlaylistProvider, "youtube" | "deezer">; id: string; fetchUrl: string }
  | { provider: "youtube"; id: string }
  | { provider: "deezer"; id: string };

const SAFE_PATH = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%]+(?:\/[A-Za-z0-9\-._~!$&'()*+,;=:@%]+)*\/?$/;

export function parsePlaylistLink(raw: string): PlaylistLink | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  // http links are accepted as input but never fetched as-is: every
  // fetchUrl below is rebuilt as https from the validated ID/path, so
  // pasted credentials/query strings can never ride along.
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const parts = url.pathname.split("/").filter(Boolean);

  if (host === "open.spotify.com" || host === "play.spotify.com") {
    const idx = parts.indexOf("playlist");
    const id = idx >= 0 ? parts[idx + 1] : undefined;
    if (id && /^[A-Za-z0-9]{10,40}$/.test(id)) {
      return { provider: "spotify", id, fetchUrl: `https://open.spotify.com/embed/playlist/${id}` };
    }
    return null;
  }
  if (host === "music.apple.com" || host === "embed.music.apple.com") {
    // User playlists are pl.u-XXXX (with _ and -); the old alphanumeric-only
    // pattern rejected every one of them. Album and song share links
    // (…/album/<slug>/<id>, optionally ?i=<trackId>, …/song/<slug>/<id>)
    // import the album's tracks / the single song.
    const storefront = /^[a-z]{2}$/.test(parts[0] ?? "") ? parts[0] : "us";
    const id = parts.find((part) => /^pl\.[A-Za-z0-9_-]+$/.test(part));
    if (id) {
      return { provider: "apple", id, fetchUrl: `https://music.apple.com/${storefront}/playlist/${id}` };
    }
    const kindIndex = parts.findIndex((part) => part === "album" || part === "song");
    const catalogId = kindIndex >= 0 ? parts[parts.length - 1] : undefined;
    if (kindIndex >= 0 && catalogId && /^\d{5,20}$/.test(catalogId)) {
      return { provider: "apple", id: catalogId, fetchUrl: `https://music.apple.com/${storefront}/${parts[kindIndex]}/${catalogId}` };
    }
    return null;
  }
  if (host === "music.youtube.com" || host === "youtube.com" || host === "m.youtube.com") {
    const id = url.searchParams.get("list");
    if (id && /^[A-Za-z0-9_-]{10,60}$/.test(id)) return { provider: "youtube", id };
    return null;
  }
  if (host === "tidal.com" || host === "listen.tidal.com" || host === "embed.tidal.com") {
    const idx = parts.indexOf("playlists") >= 0 ? parts.indexOf("playlists") : parts.indexOf("playlist");
    const id = idx >= 0 ? parts[idx + 1] : undefined;
    if (id && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)) {
      return { provider: "tidal", id, fetchUrl: `https://embed.tidal.com/playlists/${id}` };
    }
    return null;
  }
  if (host === "deezer.com" || host === "link.deezer.com") {
    const idx = parts.indexOf("playlist");
    const id = idx >= 0 ? parts[idx + 1] : undefined;
    if (id && /^\d{1,20}$/.test(id)) return { provider: "deezer", id };
    return null;
  }
  if (host === "jiosaavn.com") {
    // Public playlist/album pages: /featured/<slug>/<id>, /s/playlist/…,
    // /p/playlist/…, /album/<slug>/<id>. Fetch the validated path only.
    const kind = parts[0];
    if ((kind === "featured" || kind === "album") && parts.length >= 3 && SAFE_PATH.test(url.pathname)) {
      return { provider: "jiosaavn", id: parts[parts.length - 1], fetchUrl: `https://www.jiosaavn.com${url.pathname}` };
    }
    if ((kind === "s" || kind === "p") && parts[1] === "playlist" && SAFE_PATH.test(url.pathname)) {
      return { provider: "jiosaavn", id: parts[parts.length - 1], fetchUrl: `https://www.jiosaavn.com${url.pathname}` };
    }
    return null;
  }
  if (host === "on.soundcloud.com") {
    // Mobile share short link; fetch follows the redirect to the set page.
    if (parts.length === 1 && /^[A-Za-z0-9_-]+$/.test(parts[0])) {
      return { provider: "soundcloud", id: parts[0], fetchUrl: `https://on.soundcloud.com/${parts[0]}` };
    }
    return null;
  }
  if (host === "soundcloud.com" || host === "m.soundcloud.com") {
    // Public sets: soundcloud.com/<user>/sets/<slug>
    if (parts.length === 3 && parts[1] === "sets" && SAFE_PATH.test(url.pathname)) {
      return { provider: "soundcloud", id: parts[2], fetchUrl: `https://soundcloud.com${url.pathname}` };
    }
    return null;
  }
  if (host === "gaana.com") {
    if ((parts[0] === "playlist" || parts[0] === "album") && parts.length >= 2 && SAFE_PATH.test(url.pathname)) {
      return { provider: "gaana", id: parts[parts.length - 1], fetchUrl: `https://gaana.com${url.pathname}` };
    }
    return null;
  }
  if (host === "wynk.in") {
    const idx = parts.indexOf("playlist") >= 0 ? parts.indexOf("playlist") : parts.indexOf("album");
    if (idx >= 0 && parts[idx + 1] && SAFE_PATH.test(url.pathname)) {
      return { provider: "wynk", id: parts[parts.length - 1], fetchUrl: `https://wynk.in${url.pathname}` };
    }
    return null;
  }
  if (host === "hungama.com") {
    if (parts.some((part) => ["playlist", "playlists", "album", "albums", "song"].includes(part)) && SAFE_PATH.test(url.pathname)) {
      return { provider: "hungama", id: parts[parts.length - 1], fetchUrl: `https://www.hungama.com${url.pathname}` };
    }
    return null;
  }
  if (/^music\.amazon\.[a-z.]+$/.test(host)) {
    // Public playlist/album links, e.g. music.amazon.in/playlists/<id>.
    // Account import is approval-gated (closed-beta Web API), so public
    // links only — see the import screen copy.
    const kind = parts[0];
    const id = parts[1];
    if ((kind === "playlists" || kind === "albums") && id && /^[A-Za-z0-9_-]{6,60}$/.test(id)) {
      return { provider: "amazon", id, fetchUrl: `https://${host}/${kind}/${id}` };
    }
    return null;
  }
  return null;
}

function clean(value: unknown): string {
  if (value && typeof value === "object") {
    // JioSaavn titles are { text, action } objects, not strings.
    return clean((value as Record<string, unknown>).text);
  }
  return typeof value === "string" ? value.replace(/\u00a0/g, " ").replace(/&amp;/g, "&").trim() : "";
}

function artistText(value: unknown): string {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) {
    // JioSaavn artist arrays repeat people under several roles
    // (music/singer/starring…); keep singers/composers, dedupe by name.
    const withRoles = value.filter((item) => item && typeof item === "object" &&
      typeof (item as Record<string, unknown>).role === "string");
    const pool = withRoles.length
      ? withRoles.filter((item) => ["singer", "music", "primary_artists", "featured_artists"].includes(
          String((item as Record<string, unknown>).role)))
      : value;
    const names: string[] = [];
    for (const item of pool.length ? pool : value) {
      const name = artistText(item);
      if (name && !names.some((existing) => existing.toLowerCase() === name.toLowerCase())) names.push(name);
    }
    return names.join(", ");
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return clean(record.name ?? record.artistName ?? record.username ?? record.title);
  }
  return "";
}

function dedupeKey(title: string, artist: string): string {
  // "Cheema Y, Gur Sidhu" and "Cheema Y & Gur Sidhu" are the same credit.
  const norm = (value: string) => value.toLowerCase().replace(/&/g, ",").replace(/\s*,\s*/g, ",").replace(/\s+/g, " ").trim();
  return norm(title) + "|" + norm(artist);
}

function isoDurationMs(value: unknown): number {
  if (typeof value !== "string") return 0;
  const match = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
  if (!match) return 0;
  return Math.round(((Number(match[1]) || 0) * 3600 + (Number(match[2]) || 0) * 60 + (Number(match[3]) || 0)) * 1000);
}

/**
 * Balanced-JSON scan for `window.__X__ = {...}` assignments. Several
 * services (JioSaavn __INITIAL_DATA__, SoundCloud __sc_hydration, Tidal
 * embed tidalMediaSessionMetadata) ship track data only this way — the
 * old extractor only read JSON <script> tags and found zero tracks.
 * JioSaavn's blob is JS, not strict JSON (new Date("…")), so normalise
 * those literals before parsing. Never eval.
 */
function extractAssignedJson(html: string, marker: string): unknown {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  let index = html.indexOf("=", at + marker.length);
  if (index < 0) return null;
  index += 1;
  while (index < html.length && /\s/.test(html[index])) index += 1;
  if (html[index] !== "{" && html[index] !== "[") return null;
  const start = index;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) {
        const raw = html.slice(start, index + 1)
          .replace(/new Date\("[^"]*"\)/g, '""')
          .replace(/:\s*undefined(?=[,}])/g, ":null");
        try { return JSON.parse(raw); } catch { return null; }
      }
    }
  }
  return null;
}

/**
 * Generic public-page extractor: walks JSON-LD / serialized JSON /
 * __NEXT_DATA__ blobs for track-shaped objects (title + artist, with
 * duration/ISRC when present). Used for Tidal embed, JioSaavn,
 * SoundCloud, Gaana, Wynk, Hungama and Amazon public pages. Dedupes by
 * title|artist so the same track listed in two blobs counts once.
 */
export function extractGenericPlaylist(html: string): { name: string; entries: ImportedPlaylistEntry[] } {
  const entries: ImportedPlaylistEntry[] = [];
  const seen = new Set<string>();
  let name = "";
  const roots: unknown[] = [];
  const scripts = html.matchAll(/<script[^>]*(?:id="__NEXT_DATA__"|id="serialized-server-data"|id="preloaded-state"|type="application\/ld\+json"|type="application\/json")[^>]*>([\s\S]*?)<\/script>/g);
  for (const script of scripts) {
    try { roots.push(JSON.parse(script[1])); } catch { /* not JSON */ }
  }
  for (const marker of ["__INITIAL_DATA__", "__sc_hydration", "tidalMediaSessionMetadata"]) {
    const assigned = extractAssignedJson(html, marker);
    if (assigned) roots.push(assigned);
  }
  for (const root of roots) {
    const stack: unknown[] = [root];
    let visited = 0;
    while (stack.length && visited < 50_000 && entries.length < 1000) {
      const current = stack.pop(); visited += 1;
      if (!current || typeof current !== "object") continue;
      if (Array.isArray(current)) { for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i]); continue; }
      const record = current as Record<string, unknown>;
      const title = clean(record.title ?? record.name ?? record.trackName ?? record.song);
      const artist = artistText(record.artistName ?? record.artist ?? record.artists ?? record.byArtist ?? record.performer ?? record.user ?? record.subtitleLinks ?? record.subtitle ?? record.primaryArtists ?? record.singers);
      const kind = clean(record.kind ?? record.type ?? record["@type"]).toLowerCase();
      const looksLikeTrack = title && artist && title.toLowerCase() !== artist.toLowerCase() &&
        !kind.includes("playlist") && !kind.includes("album") && !kind.includes("artist") &&
        (kind.includes("song") || kind.includes("track") || kind.includes("musicrecording") ||
          record.durationInMillis !== undefined || record.duration_ms !== undefined ||
          record.duration !== undefined || record.isrc !== undefined || !kind);
      if (looksLikeTrack) {
        const key = dedupeKey(title, artist);
        if (!seen.has(key)) {
          seen.add(key);
          const extras = entryExtras(record);
          if (!extras.durationMs && typeof record.duration === "number" && record.duration > 0) {
            // Bare `duration` is seconds on JioSaavn/Tidal payloads but
            // milliseconds on Apple trackLockup/SoundCloud payloads
            // (194000 for a 3:14 song). A >1h "seconds" value is ms.
            extras.durationMs = record.duration > 3600 ? record.duration : record.duration * 1000;
          }
          if (!extras.durationMs) {
            const iso = isoDurationMs(record.duration);
            if (iso > 0) extras.durationMs = iso;
          }
          entries.push({ title, artist, ...extras });
        }
      }
      if (!name && (kind.includes("playlist") || kind.includes("musicalbum")) && clean(record.name ?? record.title)) {
        name = clean(record.name ?? record.title);
      }
      if ((kind.includes("musicalbum") || kind.includes("musicplaylist")) && Array.isArray(record.track)) {
        // author is the playlist curator (e.g. "Apple Music Hits"), not the track artist — never inherit it.
        const albumArtist = artistText(record.byArtist ?? record.artist);
        for (const item of record.track) {
          if (!item || typeof item !== "object") continue;
          const track = item as Record<string, unknown>;
          const trackKind = clean(track.kind ?? track.type ?? track["@type"]).toLowerCase();
          if (trackKind && !trackKind.includes("musicrecording") && !trackKind.includes("song") && !trackKind.includes("track")) continue;
          const trackTitle = clean(track.name ?? track.title);
          const trackArtist = artistText(track.byArtist ?? track.artist) || albumArtist;
          if (!trackTitle || !trackArtist) continue;
          const key = dedupeKey(trackTitle, trackArtist);
          if (seen.has(key)) continue;
          seen.add(key);
          const extras = entryExtras(track);
          if (!extras.durationMs && typeof track.duration === "number" && track.duration > 0) {
            extras.durationMs = track.duration > 3600 ? track.duration : track.duration * 1000;
          }
          if (!extras.durationMs) {
            const iso = isoDurationMs(track.duration);
            if (iso > 0) extras.durationMs = iso;
          }
          entries.push({ title: trackTitle, artist: trackArtist, ...extras });
        }
      }
      const children = Object.values(record).filter((value) => value && typeof value === "object");
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
  }
  if (!name) {
    const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? "";
    name = clean(ogTitle).replace(/\s+on\s+(Tidal|JioSaavn|SoundCloud|Gaana|Wynk|Hungama|Amazon Music).*$/i, "").trim();
  }
  // Page headers (playlist/album title + curator) sometimes look like a
  // track; drop that entry when real tracks were found. A single-song
  // page keeps its one entry even though it matches the page name.
  const filtered = entries.length > 1 && name
    ? entries.filter((entry) => entry.title.toLowerCase() !== name.toLowerCase())
    : entries;
  return { name, entries: filtered };
}

export function extractSpotifyEmbed(html: string): { name: string; entries: ImportedPlaylistEntry[] } {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return { name: "", entries: [] };
  try {
    const data = JSON.parse(match[1]);
    const entity = data?.props?.pageProps?.state?.data?.entity;
    const trackList = Array.isArray(entity?.trackList) ? entity.trackList : [];
    return {
      name: clean(entity?.name ?? entity?.title),
      entries: trackList.slice(0, 1000)
        .map((track: Record<string, unknown>) => ({
          title: clean(track?.title),
          artist: clean(track?.subtitle),
          ...(typeof track?.duration === "number" && track.duration > 0
            ? { durationMs: track.duration }
            : {})
        }))
        .filter((entry: ImportedPlaylistEntry) => entry.title)
    };
  } catch { return { name: "", entries: [] }; }
}

export function extractApplePlaylist(html: string): { name: string; entries: ImportedPlaylistEntry[] } {
  const { entries } = extractGenericPlaylist(html);
  const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? "";
  const name = ogTitle.replace(/\s+by\s+.+$/i, "").replace(/\s+on Apple Music$/i, "").trim();
  return { name, entries };
}

/** Deezer public catalogue API payloads (no auth needed for public playlists). */
export function parseDeezerPlaylist(payload: unknown): { name: string; total: number } {
  const record = (payload ?? {}) as Record<string, unknown>;
  return {
    name: clean(record.title),
    total: Math.max(0, Math.floor(Number(record.nb_tracks) || 0))
  };
}

export function parseDeezerTracks(payload: unknown): ImportedPlaylistEntry[] {
  const record = (payload ?? {}) as Record<string, unknown>;
  const data = Array.isArray(record.data) ? record.data : [];
  const entries: ImportedPlaylistEntry[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const track = item as Record<string, unknown>;
    const title = clean(track.title);
    if (!title) continue;
    const duration = Number(track.duration);
    entries.push({
      title,
      artist: artistText(track.artist),
      ...(Number.isFinite(duration) && duration > 0 ? { durationMs: duration * 1000 } : {}),
      ...(typeof track.isrc === "string" && track.isrc.trim() ? { isrc: track.isrc.trim() } : {})
    });
  }
  return entries;
}

const MAX_PLAYLIST_PAGE_BYTES = 2_000_000;

/**
 * Bounded streaming read: download at most maxBytes, then cancel. The old
 * code downloaded the whole (unbounded) body and sliced afterwards, so a
 * huge or endless page was fully buffered in memory first. Extraction
 * works on the prefix, exactly as the old slice did.
 */
export async function readPlaylistPageText(response: Response, maxBytes = MAX_PLAYLIST_PAGE_BYTES): Promise<string> {
  const body = (response as { body?: { getReader?: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; cancel: () => Promise<void> | void } } | null }).body;
  const reader = typeof body?.getReader === "function" ? body.getReader() : null;
  if (!reader) return (await response.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.length === 0) continue;
    if (total + value.length > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      try { await reader.cancel(); } catch { /* best effort */ }
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
  const Decoder = (globalThis as { TextDecoder?: typeof TextDecoder }).TextDecoder;
  if (Decoder) return new Decoder("utf-8").decode(merged);
  let binary = "";
  for (let index = 0; index < merged.length; index += 0x8000) {
    binary += String.fromCharCode(...merged.subarray(index, index + 0x8000));
  }
  try { return decodeURIComponent(escape(binary)); } catch { return binary; }
}

async function fetchWithTimeout(url: string, accept: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    return await fetch(url, { signal: controller.signal, headers: { Accept: accept } });
  } finally { clearTimeout(timer); }
}

export type PlaylistLinkEntries = {
  name: string;
  entries: ImportedPlaylistEntry[];
  /** Source track count when known (may exceed entries.length). */
  totalFound: number;
  /** True when the source holds more than the import cap. */
  truncated: boolean;
};

async function fetchDeezerEntries(id: string): Promise<PlaylistLinkEntries> {
  const metaResponse = await fetchWithTimeout(`https://api.deezer.com/playlist/${id}`, "application/json");
  if (!metaResponse.ok) throw new Error(`Deezer playlist returned ${metaResponse.status}. It may be private or unavailable.`);
  const meta = parseDeezerPlaylist(await metaResponse.json().catch(() => ({})));
  const entries: ImportedPlaylistEntry[] = [];
  // Fetch one past the import cap (301) so truncation is detected and
  // reported instead of a 500-track playlist silently importing 300.
  for (let index = 0; index < 301; index += 100) {
    const response = await fetchWithTimeout(
      `https://api.deezer.com/playlist/${id}/tracks?limit=100&index=${index}`,
      "application/json"
    );
    if (!response.ok) break;
    const page = parseDeezerTracks(await response.json().catch(() => ({})));
    entries.push(...page);
    if (page.length < 100) break;
  }
  const totalFound = Math.max(meta.total, entries.length);
  return {
    name: meta.name,
    entries: entries.slice(0, 301),
    totalFound,
    truncated: totalFound > 300
  };
}

export async function fetchPlaylistLinkEntries(
  link: Exclude<PlaylistLink, { provider: "youtube" }>
): Promise<PlaylistLinkEntries> {
  if (link.provider === "deezer") return fetchDeezerEntries(link.id);
  const response = await fetchWithTimeout(link.fetchUrl, "text/html");
  if (!response.ok) {
    throw new Error(
      `${PLAYLIST_PROVIDER_LABELS[link.provider]} playlist page returned ${response.status}. ` +
      "It may be private, login-walled, or unavailable — try a public link or an export file."
    );
  }
  const html = await readPlaylistPageText(response);
  const result = link.provider === "spotify"
    ? extractSpotifyEmbed(html)
    : link.provider === "apple"
      ? extractApplePlaylist(html)
      : extractGenericPlaylist(html);
  // Extractors cap at 1000 entries; anything past the 300 import cap
  // is reported as truncated by the caller using these fields.
  return {
    ...result,
    totalFound: result.entries.length,
    truncated: result.entries.length > 300
  };
}
