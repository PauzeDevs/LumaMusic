import type { MusicTrack } from "../types/music";

/**
 * Android Auto library catalog, built as a pure function so dedupe/caps and
 * the change fingerprint can be unit tested.
 *
 * The whole catalog used to be rebuilt, bridge-serialized, JSON-persisted
 * natively and re-notified ~750ms after *every* track start (addRecentTrack
 * touches the library store), on the main thread, with liked/local tracks
 * duplicated across every playlist they appear in. Now the provider
 * fingerprints the built catalog and skips the native call entirely when
 * nothing catalog-visible changed, entries are de-duplicated per section,
 * and a total-entry cap keeps a pathological library (200 playlists x
 * 1,000 tracks) from producing a 200k-entry catalog Android Auto cannot
 * browse anyway. Liked/recent/local are never trimmed by the total cap;
 * playlist tracks are, in playlist order.
 */

export type CatalogTrack = {
  id: string;
  title: string;
  artist: string;
  artwork?: string;
  durationMs: number;
  source: string;
  localUri?: string;
};

export type MediaCatalog = {
  likedTracks: CatalogTrack[];
  recentTracks: CatalogTrack[];
  localTracks: CatalogTrack[];
  playlists: { id: string; name: string; coverUri: string; tracks: CatalogTrack[] }[];
};

export const CATALOG_CAPS = {
  likedTracks: 2_000,
  recentTracks: 30,
  localTracks: 2_000,
  playlists: 200,
  tracksPerPlaylist: 1_000,
  /** Liked+recent+local max out at 4,030, leaving ~8k playlist entries. */
  totalEntries: 12_000
} as const;

type CatalogPlaylistInput = {
  id: string;
  name: string;
  coverUri?: string;
  tracks: MusicTrack[];
};

function dedupeCap<T extends { id: string }>(items: readonly T[], cap: number): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (out.length >= cap) break;
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function buildMediaCatalog(args: {
  likedTracks: readonly MusicTrack[];
  recentTracks: readonly MusicTrack[];
  localTracks: readonly MusicTrack[];
  playlists: readonly CatalogPlaylistInput[];
  isPlayable: (track: MusicTrack) => boolean;
  isLocal: (track: MusicTrack) => boolean;
  resolveLocalUri: (track: MusicTrack) => string;
  resolveCoverUri: (coverUri: string) => string;
}): MediaCatalog {
  const toCatalogTrack = (track: MusicTrack): CatalogTrack => ({
    id: track.id,
    title: track.title,
    artist: track.artist,
    artwork: track.artwork,
    durationMs: track.durationMs,
    source: track.source,
    ...(args.isLocal(track) ? { localUri: args.resolveLocalUri(track) } : {})
  });
  const section = (tracks: readonly MusicTrack[], cap: number) =>
    dedupeCap(tracks.filter(args.isPlayable), cap).map(toCatalogTrack);

  const likedTracks = section(args.likedTracks, CATALOG_CAPS.likedTracks);
  const recentTracks = section(args.recentTracks, CATALOG_CAPS.recentTracks);
  const localTracks = section(args.localTracks, CATALOG_CAPS.localTracks);

  let remaining = Math.max(
    0,
    CATALOG_CAPS.totalEntries - likedTracks.length - recentTracks.length - localTracks.length
  );
  const playlists: MediaCatalog["playlists"] = [];
  for (const playlist of dedupeCap([...args.playlists], CATALOG_CAPS.playlists)) {
    const cap = Math.min(CATALOG_CAPS.tracksPerPlaylist, remaining);
    const tracks = section(playlist.tracks, cap);
    remaining -= tracks.length;
    playlists.push({
      id: playlist.id,
      name: playlist.name,
      coverUri: playlist.coverUri ? args.resolveCoverUri(playlist.coverUri) : "",
      tracks
    });
  }
  return { likedTracks, recentTracks, localTracks, playlists };
}

/**
 * Cheap incremental fingerprint (FNV-1a over catalog-visible fields).
 * Equal fingerprint => the native catalog is already correct and the sync
 * (bridge serialization + native JSON persist + notify) can be skipped.
 */
export function mediaCatalogFingerprint(catalog: MediaCatalog): string {
  let hash = 0x811c9dc5;
  const mix = (value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 0x01000193);
  };
  const mixTrack = (track: CatalogTrack) => {
    mix(track.id);
    mix(track.title);
    mix(track.artist);
    mix(track.artwork ?? "");
    mix(String(track.durationMs));
    mix(track.source);
    mix(track.localUri ?? "");
  };
  const mixSection = (name: string, tracks: CatalogTrack[]) => {
    mix(name);
    mix(String(tracks.length));
    tracks.forEach(mixTrack);
  };
  mixSection("liked", catalog.likedTracks);
  mixSection("recent", catalog.recentTracks);
  mixSection("local", catalog.localTracks);
  mix("playlists");
  mix(String(catalog.playlists.length));
  for (const playlist of catalog.playlists) {
    mix(playlist.id);
    mix(playlist.name);
    mix(playlist.coverUri);
    mix(String(playlist.tracks.length));
    playlist.tracks.forEach(mixTrack);
  }
  return (hash >>> 0).toString(36);
}
