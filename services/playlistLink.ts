import type { ImportedPlaylistEntry } from "./playlistImport";

export type PlaylistLink =
  | { provider: "spotify"; id: string; fetchUrl: string }
  | { provider: "apple"; id: string; fetchUrl: string }
  | { provider: "youtube"; id: string };

export function parsePlaylistLink(raw: string): PlaylistLink | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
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
    const id = parts.find((part) => /^pl\.[A-Za-z0-9]+$/.test(part));
    if (id) return { provider: "apple", id, fetchUrl: url.toString() };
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
      entries: trackList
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
      if (Array.isArray(current)) { stack.push(...current); continue; }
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

export async function fetchPlaylistLinkEntries(link: Exclude<PlaylistLink, { provider: "youtube" }>): Promise<{ name: string; entries: ImportedPlaylistEntry[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(link.fetchUrl, { signal: controller.signal, headers: { Accept: "text/html" } });
    if (!response.ok) throw new Error(`Playlist page returned ${response.status}. It may be private or unavailable.`);
    const html = (await response.text()).slice(0, 2_000_000);
    return link.provider === "spotify" ? extractSpotifyEmbed(html) : extractApplePlaylist(html);
  } finally { clearTimeout(timer); }
}
