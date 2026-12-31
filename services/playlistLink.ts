import type { ImportedPlaylistEntry } from "./playlistImport";

export type PlaylistLink =
  | { provider: "spotify"; id: string; fetchUrl: string }
  | { provider: "apple"; id: string; fetchUrl: string }
  | { provider: "youtube"; id: string };

export function parsePlaylistLink(raw: string): PlaylistLink | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  // http links are accepted as input but never fetched as-is: every
  // fetchUrl below is rebuilt as https from the validated ID, so pasted
  // credentials/query strings can never ride along to the provider.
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
  if (host === "music.apple.com") {
    // User playlists are pl.u-XXXX (with _ and -); the old alphanumeric-only
    // pattern rejected every one of them.
    const id = parts.find((part) => /^pl\.[A-Za-z0-9_-]+$/.test(part));
    if (id) {
      const storefront = /^[a-z]{2}$/.test(parts[0] ?? "") ? parts[0] : "us";
      return { provider: "apple", id, fetchUrl: `https://music.apple.com/${storefront}/playlist/${id}` };
    }
    return null;
  }
  if (host === "music.youtube.com" || host === "youtube.com" || host === "m.youtube.com") {
    const id = url.searchParams.get("list");
    if (id && /^[A-Za-z0-9_-]{10,60}$/.test(id)) return { provider: "youtube", id };
  }
  return null;
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\u00a0/g, " ").trim() : "";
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
        .map((track: Record<string, unknown>) => ({ title: clean(track?.title), artist: clean(track?.subtitle) }))
        .filter((entry: ImportedPlaylistEntry) => entry.title)
    };
  } catch { return { name: "", entries: [] }; }
}

export function extractApplePlaylist(html: string): { name: string; entries: ImportedPlaylistEntry[] } {
  const entries: ImportedPlaylistEntry[] = [];
  const seen = new Set<string>();
  const scripts = html.matchAll(/<script[^>]*(?:id="serialized-server-data"|type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g);
  for (const script of scripts) {
    let root: unknown;
    try { root = JSON.parse(script[1]); } catch { continue; }
    const stack: unknown[] = [root];
    let visited = 0;
    while (stack.length && visited < 50_000) {
      const current = stack.pop(); visited += 1;
      if (!current || typeof current !== "object") continue;
      // Loop-push: spreading a huge array into push() throws RangeError
      // (call-stack argument limit) on large serialized payloads.
      if (Array.isArray(current)) { for (const item of current) stack.push(item); continue; }
      const record = current as Record<string, unknown>;
      const title = clean(record.name ?? record.title);
      const artist = clean(record.artistName ?? record.artist);
      const kind = clean(record.kind ?? record.type ?? record["@type"]).toLowerCase();
      if (title && artist && (kind.includes("song") || kind.includes("track") || (!kind && record.artistName && record.durationInMillis))) {
        const key = title.toLowerCase() + "|" + artist.toLowerCase();
        if (!seen.has(key)) { seen.add(key); entries.push({ title, artist }); }
      }
      for (const value of Object.values(record)) if (value && typeof value === "object") stack.push(value);
    }
  }
  const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? "";
  const name = ogTitle.replace(/\s+by\s+.+$/i, "").replace(/\s+on Apple Music$/i, "").trim();
  return { name, entries };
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

export async function fetchPlaylistLinkEntries(link: Exclude<PlaylistLink, { provider: "youtube" }>): Promise<{ name: string; entries: ImportedPlaylistEntry[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(link.fetchUrl, { signal: controller.signal, headers: { Accept: "text/html" } });
    if (!response.ok) throw new Error(`Playlist page returned ${response.status}. It may be private or unavailable.`);
    const html = await readPlaylistPageText(response);
    return link.provider === "spotify" ? extractSpotifyEmbed(html) : extractApplePlaylist(html);
  } finally { clearTimeout(timer); }
}
