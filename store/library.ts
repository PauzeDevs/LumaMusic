import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistedJSONStorage, STORE_MAX_BYTES } from "./persistedStorage";
import { boundedString, LIMITS, sanitizeLibrary, sanitizeTrack, sanitizeTrackList } from "./validation";
import { toRelativeManagedPath } from "../services/localStorage";
import { isAllowedArtworkUrl } from "../services/artworkUrl";

/** Managed relative cover path, or a validated remote artwork URL (saving a
 *  remote playlist used to silently drop its cover). */
function cleanCoverUri(coverUri: string | undefined): string | undefined {
  if (!coverUri) return undefined;
  return toRelativeManagedPath(coverUri) ?? (isAllowedArtworkUrl(coverUri) ? coverUri : undefined);
}
import type { MusicTrack } from "../types/music";
export type LocalPlaylist = { id: string; name: string; tracks: MusicTrack[]; createdAt: number; description?: string; coverUri?: string };
type LibraryState = {
  likedTracks: MusicTrack[]; recentTracks: MusicTrack[]; localTracks: MusicTrack[]; playlists: LocalPlaylist[];
  toggleLike: (track: MusicTrack) => void; addRecentTrack: (track: MusicTrack) => void;
  addLocalTracks: (tracks: MusicTrack[]) => void; removeLocalTrack: (trackId: string) => void; addTracksToPlaylist: (playlistId: string, tracks: MusicTrack[]) => void; createPlaylist: (name: string) => void; createPlaylistWithTracks: (name: string, tracks: MusicTrack[], coverUri?: string) => string;
  renamePlaylist: (playlistId: string, name: string) => void; updatePlaylistDetails: (playlistId: string, details: { description?: string; coverUri?: string }) => void; deletePlaylist: (playlistId: string) => void;
  clearLibrary: () => void; addTrackToPlaylist: (playlistId: string, track: MusicTrack) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
};
type PersistedLibraryState = Pick<LibraryState, "likedTracks" | "recentTracks" | "localTracks" | "playlists">;
export const useLibraryStore = create<LibraryState>()(
  persist<LibraryState, [], [], PersistedLibraryState>((set) => ({
    likedTracks: [], recentTracks: [], localTracks: [], playlists: [],
    toggleLike: (track) => set((state) => {
      const clean = sanitizeTrack(track);
      if (!clean) return state;
      if (state.likedTracks.some((item) => item.id === clean.id)) {
        return { likedTracks: state.likedTracks.filter((item) => item.id !== clean.id) };
      }
      // Bounded: liking beyond the cap drops the oldest likes, never grows
      // the persisted JSON without limit.
      return { likedTracks: [...state.likedTracks, clean].slice(-LIMITS.likedTracks) };
    }),
    addRecentTrack: (track) => set((state) => {
      const clean = sanitizeTrack(track);
      if (!clean) return state;
      return { recentTracks: [clean, ...state.recentTracks.filter((item) => item.id !== clean.id)].slice(0, LIMITS.recentTracks) };
    }),
    addLocalTracks: (tracks) => set((state) => {
      // sanitizeTrack normalizes legacy absolute container URIs to relative
      // managed paths and rejects anything outside music/.
      const validTracks = sanitizeTrackList(tracks, LIMITS.localTracks).filter((track) => track.source === "local");
      const knownIds = new Set(state.localTracks.map((track) => track.id));
      const additions = validTracks.filter((track) => !knownIds.has(track.id) && Boolean(knownIds.add(track.id)));
      return { localTracks: [...additions, ...state.localTracks].slice(0, LIMITS.localTracks) };
    }),
    removeLocalTrack: (trackId) => set((state) => ({
      localTracks: state.localTracks.filter((track) => track.id !== trackId),
      likedTracks: state.likedTracks.filter((track) => track.id !== trackId),
      recentTracks: state.recentTracks.filter((track) => track.id !== trackId),
      playlists: state.playlists.map((playlist) => ({ ...playlist, tracks: playlist.tracks.filter((track) => track.id !== trackId) }))
    })),
    addTracksToPlaylist: (playlistId, tracks) => set((state) => ({
      playlists: state.playlists.map((playlist) => {
        if (playlist.id !== playlistId || !Array.isArray(tracks) || tracks.length === 0) return playlist;
        const knownIds = new Set(playlist.tracks.map((track) => track.id));
        const additions = sanitizeTrackList(tracks, LIMITS.tracksPerPlaylist).filter((track) =>
          !knownIds.has(track.id) && Boolean(knownIds.add(track.id))
        );
        return additions.length > 0
          ? { ...playlist, tracks: [...playlist.tracks, ...additions].slice(0, LIMITS.tracksPerPlaylist) }
          : playlist;
      })
    })),
    createPlaylist: (name) => set((state) => {
      const normalizedName = boundedString(name, 120).trim();
      if (!normalizedName || state.playlists.length >= LIMITS.playlists) return state;
      const now = Date.now();
      const id = "local-" + now.toString(36) + "-" + Math.random().toString(36).slice(2, 8);
      return { playlists: [{ id, name: normalizedName, tracks: [], createdAt: now }, ...state.playlists] };
    }),
    createPlaylistWithTracks: (name, tracks, coverUri) => {
      const normalizedName = boundedString(name, 120).trim() || "Playlist";
      const now = Date.now();
      const id = "local-" + now.toString(36) + "-" + Math.random().toString(36).slice(2, 8);
      const uniqueTracks = sanitizeTrackList(tracks, LIMITS.tracksPerPlaylist);
      const cleanCover = cleanCoverUri(coverUri);
      set((state) => state.playlists.length >= LIMITS.playlists ? state : ({ playlists: [{ id, name: normalizedName, tracks: uniqueTracks, createdAt: now, coverUri: cleanCover }, ...state.playlists] }));
      return id;
    },
    renamePlaylist: (playlistId, name) => set((state) => {
      const normalizedName = boundedString(name, 120).trim();
      if (!normalizedName) return state;
      return { playlists: state.playlists.map((playlist) => playlist.id === playlistId ? { ...playlist, name: normalizedName } : playlist) };
    }),
    updatePlaylistDetails: (playlistId, details) => set((state) => ({ playlists: state.playlists.map((playlist) => {
      if (playlist.id !== playlistId) return playlist;
      const next = { ...playlist };
      if (details?.description !== undefined) next.description = boundedString(details.description, 100) || undefined;
      if (details?.coverUri !== undefined) {
        // Only managed relative cover paths or validated artwork URLs (or
        // clearing the cover) stick; arbitrary file URIs never persist.
        next.coverUri = details.coverUri ? cleanCoverUri(details.coverUri) ?? playlist.coverUri : undefined;
      }
      return next;
    }) })),
    deletePlaylist: (playlistId) => set((state) => ({ playlists: state.playlists.filter((playlist) => playlist.id !== playlistId) })),
    clearLibrary: () => set({ likedTracks: [], recentTracks: [], localTracks: [], playlists: [] }),
    addTrackToPlaylist: (playlistId, track) => set((state) => {
      const clean = sanitizeTrack(track);
      if (!clean) return state;
      return { playlists: state.playlists.map((playlist) => playlist.id === playlistId &&
        playlist.tracks.length < LIMITS.tracksPerPlaylist &&
        !playlist.tracks.some((item) => item.id === clean.id)
        ? { ...playlist, tracks: [...playlist.tracks, clean] } : playlist) };
    }),
    removeTrackFromPlaylist: (playlistId, trackId) => set((state) => ({
      playlists: state.playlists.map((playlist) => playlist.id === playlistId
        ? { ...playlist, tracks: playlist.tracks.filter((track) => track.id !== trackId) } : playlist)
    }))
  }), {
    name: "lumamusic-library",
    storage: persistedJSONStorage("lumamusic-library", STORE_MAX_BYTES.library),
    version: 1,
    migrate: (persisted) => sanitizeLibrary(persisted),
    merge: (persisted, current) => ({ ...current, ...sanitizeLibrary(persisted) }),
    partialize: (state) => ({
      likedTracks: state.likedTracks, recentTracks: state.recentTracks,
      localTracks: state.localTracks, playlists: state.playlists
    })
  })
);
