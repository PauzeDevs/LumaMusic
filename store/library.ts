import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { FAVOURITE_ARTISTS_KEY, LIBRARY_SHARD_BYTES, persistedJSONStorage, STORE_MAX_BYTES } from "./persistedStorage";
import { getDataGeneration, isCurrentDataGeneration } from "../services/dataGeneration";
import {
  boundedString,
  LIMITS,
  sanitizeFavouriteArtists,
  sanitizeLibrary,
  sanitizeTrack,
  sanitizeTrackList,
  type SanitizedFavouriteArtist
} from "./validation";
import { toRelativeManagedPath } from "../services/localStorage";
import { isAllowedArtworkUrl } from "../services/artworkUrl";
import { backfillTrackArtists, type ArtistBearingTrack } from "../services/artistBackfill";

/** Managed relative cover path, or a validated remote artwork URL (saving a
 *  remote playlist used to silently drop its cover). */
function cleanCoverUri(coverUri: string | undefined): string | undefined {
  if (!coverUri) return undefined;
  return toRelativeManagedPath(coverUri) ?? (isAllowedArtworkUrl(coverUri) ? coverUri : undefined);
}
import type { MusicTrack } from "../types/music";
export type LocalPlaylist = { id: string; name: string; tracks: MusicTrack[]; createdAt: number; description?: string; coverUri?: string };
export type FavouriteArtist = SanitizedFavouriteArtist;

/** Legacy favourite-artist storage (bare id array), migrated on first launch. */
export const LEGACY_FAVOURITE_ARTISTS_KEY = FAVOURITE_ARTISTS_KEY;

export type ToggleLikeResult = "liked" | "unliked" | "full" | "invalid";
export type AddTrackToPlaylistResult = "added" | "duplicate" | "full" | "missing" | "invalid";
export type ToggleFavouriteArtistResult = "added" | "removed" | "full" | "invalid";
export type CreatePlaylistWithTracksResult = {
  id: string;
  /** Tracks actually stored (after sanitisation and the per-playlist cap). */
  trackCount: number;
  /** Tracks the caller asked for that were not stored. */
  droppedCount: number;
};

type LibraryState = {
  likedTracks: MusicTrack[]; recentTracks: MusicTrack[]; localTracks: MusicTrack[]; playlists: LocalPlaylist[];
  favouriteArtists: FavouriteArtist[];
  /**
   * False until the persisted library has rehydrated AND the legacy
   * favourite-artists key has been merged. The artist star stays disabled
   * until then, so an early tap can never overwrite stored favourites
   * with just the one artist on screen.
   */
  favouriteArtistsReady: boolean;
  toggleLike: (track: MusicTrack) => ToggleLikeResult; addRecentTrack: (track: MusicTrack) => void;
  /** Returns how many tracks were actually inserted. */
  addLocalTracks: (tracks: MusicTrack[]) => number; removeLocalTrack: (trackId: string) => void;
  /** Returns how many tracks were actually inserted. */
  addTracksToPlaylist: (playlistId: string, tracks: MusicTrack[]) => number;
  /** Returns the new playlist id, or null when nothing was created (cap/blank name). */
  createPlaylist: (name: string) => string | null;
  /** Returns null when nothing was created (playlist cap reached). */
  createPlaylistWithTracks: (name: string, tracks: MusicTrack[], coverUri?: string) => CreatePlaylistWithTracksResult | null;
  renamePlaylist: (playlistId: string, name: string) => void; updatePlaylistDetails: (playlistId: string, details: { description?: string; coverUri?: string }) => void; deletePlaylist: (playlistId: string) => void;
  clearLibrary: () => void; addTrackToPlaylist: (playlistId: string, track: MusicTrack) => AddTrackToPlaylistResult;
  /**
   * Removes one occurrence. When `occurrenceIndex` points at a matching
   * track only that copy goes; without it every copy is removed (legacy
   * callers that address a track purely by id).
   */
  removeTrackFromPlaylist: (playlistId: string, trackId: string, occurrenceIndex?: number) => void;
  toggleFavouriteArtist: (artist: FavouriteArtist) => ToggleFavouriteArtistResult;
  /** Fill in name/artwork for an existing favourite (legacy entries have neither). */
  refreshFavouriteArtist: (artist: FavouriteArtist) => void;
  /** Heal placeholder-credit tracks from credited copies (cross-store migration). */
  backfillArtists: (known: readonly ArtistBearingTrack[]) => void;
};
type PersistedLibraryState = Pick<LibraryState, "likedTracks" | "recentTracks" | "localTracks" | "playlists" | "favouriteArtists">;

const newPlaylistId = () =>
  "local-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);

export const useLibraryStore = create<LibraryState>()(
  persist<LibraryState, [], [], PersistedLibraryState>((set, get) => ({
    likedTracks: [], recentTracks: [], localTracks: [], playlists: [],
    favouriteArtists: [], favouriteArtistsReady: false,
    toggleLike: (track) => {
      const raw = sanitizeTrack(track);
      if (!raw) return "invalid";
      // Placeholder credits are stored, not refused: display surfaces
      // quarantine them and a later credited copy backfills the row.
      const clean = backfillTrackArtists([raw], [raw, ...get().likedTracks, ...get().recentTracks])[0];
      const state = get();
      if (state.likedTracks.some((item) => item.id === clean.id)) {
        set({ likedTracks: state.likedTracks.filter((item) => item.id !== clean.id) });
        return "unliked";
      }
      // At the cap, refuse instead of silently evicting the oldest like:
      // the caller tells the user, and no favourite disappears unnoticed.
      if (state.likedTracks.length >= LIMITS.likedTracks) return "full";
      set({ likedTracks: [...state.likedTracks, clean] });
      return "liked";
    },
    addRecentTrack: (track) => set((state) => {
      const clean = sanitizeTrack(track);
      if (!clean) return state;
      const recentTracks = [clean, ...state.recentTracks.filter((item) => item.id !== clean.id)].slice(0, LIMITS.recentTracks);
      // A credited play heals placeholder copies of the same song stored
      // in liked/playlists ("Unknown Artist" Luxury -> Cheema Y, Gur Sidhu).
      const known = [clean, ...recentTracks, ...state.likedTracks];
      // Heal only; unhealed placeholder rows stay stored (quarantined
      // from surfaces), never deleted from the user's library.
      return {
        recentTracks: backfillTrackArtists(recentTracks, known),
        likedTracks: backfillTrackArtists(state.likedTracks, known),
        playlists: state.playlists.map((playlist) => ({ ...playlist, tracks: backfillTrackArtists(playlist.tracks, known) }))
      };
    }),
    addLocalTracks: (tracks) => {
      let inserted = 0;
      set((state) => {
        // sanitizeTrack normalizes legacy absolute container URIs to relative
        // managed paths and rejects anything outside music/.
        const validTracks = sanitizeTrackList(tracks, LIMITS.localTracks).filter((track) => track.source === "local");
        const knownIds = new Set(state.localTracks.map((track) => track.id));
        const room = Math.max(0, LIMITS.localTracks - state.localTracks.length);
        // Cap additions to the room left: existing local tracks are never
        // pushed out of the list (which orphaned their files), and the
        // caller learns exactly how many landed so it can clean up the
        // files it copied for tracks that did not.
        const additions = validTracks
          .filter((track) => !knownIds.has(track.id) && Boolean(knownIds.add(track.id)))
          .slice(0, room);
        inserted = additions.length;
        return additions.length > 0 ? { localTracks: [...additions, ...state.localTracks] } : state;
      });
      return inserted;
    },
    removeLocalTrack: (trackId) => set((state) => ({
      localTracks: state.localTracks.filter((track) => track.id !== trackId),
      likedTracks: state.likedTracks.filter((track) => track.id !== trackId),
      recentTracks: state.recentTracks.filter((track) => track.id !== trackId),
      playlists: state.playlists.map((playlist) => ({ ...playlist, tracks: playlist.tracks.filter((track) => track.id !== trackId) }))
    })),
    addTracksToPlaylist: (playlistId, tracks) => {
      let inserted = 0;
      set((state) => ({
        playlists: state.playlists.map((playlist) => {
          if (playlist.id !== playlistId || !Array.isArray(tracks) || tracks.length === 0) return playlist;
          const room = Math.max(0, LIMITS.tracksPerPlaylist - playlist.tracks.length);
          if (room === 0) return playlist;
          // Intentional repeats are preserved; only the cap trims, and the
          // returned count says by how much.
          const sanitized = sanitizeTrackList(tracks, room, { allowDuplicates: true });
          const additions = backfillTrackArtists(sanitized, [...sanitized, ...state.likedTracks, ...state.recentTracks]);
          inserted = additions.length;
          return additions.length > 0
            ? { ...playlist, tracks: [...playlist.tracks, ...additions] }
            : playlist;
        })
      }));
      return inserted;
    },
    createPlaylist: (name) => {
      const normalizedName = boundedString(name, 120).trim();
      if (!normalizedName || get().playlists.length >= LIMITS.playlists) return null;
      const id = newPlaylistId();
      set((state) => state.playlists.length >= LIMITS.playlists
        ? state
        : { playlists: [{ id, name: normalizedName, tracks: [], createdAt: Date.now() }, ...state.playlists] });
      return get().playlists.some((playlist) => playlist.id === id) ? id : null;
    },
    createPlaylistWithTracks: (name, tracks, coverUri) => {
      if (get().playlists.length >= LIMITS.playlists) return null;
      const normalizedName = boundedString(name, 120).trim() || "Playlist";
      const id = newPlaylistId();
      const requested = Array.isArray(tracks) ? tracks.length : 0;
      const sanitized = sanitizeTrackList(tracks, LIMITS.tracksPerPlaylist, { allowDuplicates: true });
      const storedTracks = backfillTrackArtists(sanitized, [...sanitized, ...get().likedTracks, ...get().recentTracks]);
      const cleanCover = cleanCoverUri(coverUri);
      set((state) => state.playlists.length >= LIMITS.playlists ? state : ({ playlists: [{ id, name: normalizedName, tracks: storedTracks, createdAt: Date.now(), coverUri: cleanCover }, ...state.playlists] }));
      if (!get().playlists.some((playlist) => playlist.id === id)) return null;
      return { id, trackCount: storedTracks.length, droppedCount: Math.max(0, requested - storedTracks.length) };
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
    clearLibrary: () => set({ likedTracks: [], recentTracks: [], localTracks: [], playlists: [], favouriteArtists: [] }),
    addTrackToPlaylist: (playlistId, track) => {
      const raw = sanitizeTrack(track);
      if (!raw) return "invalid";
      const clean = backfillTrackArtists([raw], [raw, ...get().likedTracks, ...get().recentTracks])[0];
      const playlist = get().playlists.find((item) => item.id === playlistId);
      if (!playlist) return "missing";
      if (playlist.tracks.some((item) => item.id === clean.id)) return "duplicate";
      if (playlist.tracks.length >= LIMITS.tracksPerPlaylist) return "full";
      set((state) => ({
        playlists: state.playlists.map((item) => item.id === playlistId &&
          item.tracks.length < LIMITS.tracksPerPlaylist &&
          !item.tracks.some((existing) => existing.id === clean.id)
          ? { ...item, tracks: [...item.tracks, clean] } : item)
      }));
      return get().playlists.find((item) => item.id === playlistId)?.tracks.some((item) => item.id === clean.id)
        ? "added"
        : "full";
    },
    removeTrackFromPlaylist: (playlistId, trackId, occurrenceIndex) => set((state) => ({
      playlists: state.playlists.map((playlist) => {
        if (playlist.id !== playlistId) return playlist;
        if (
          occurrenceIndex !== undefined &&
          Number.isInteger(occurrenceIndex) &&
          playlist.tracks[occurrenceIndex]?.id === trackId
        ) {
          return { ...playlist, tracks: playlist.tracks.filter((_, index) => index !== occurrenceIndex) };
        }
        return { ...playlist, tracks: playlist.tracks.filter((track) => track.id !== trackId) };
      })
    })),
    toggleFavouriteArtist: (artist) => {
      const [clean] = sanitizeFavouriteArtists([artist]);
      if (!clean) return "invalid";
      // Functional update against current state: a rapid double-tap (or a
      // tap racing hydration) can never write back a stale list.
      let result: ToggleFavouriteArtistResult = "invalid";
      set((state) => {
        if (state.favouriteArtists.some((item) => item.id === clean.id)) {
          result = "removed";
          return { favouriteArtists: state.favouriteArtists.filter((item) => item.id !== clean.id) };
        }
        if (state.favouriteArtists.length >= LIMITS.favouriteArtists) {
          result = "full";
          return state;
        }
        result = "added";
        return { favouriteArtists: [...state.favouriteArtists, clean] };
      });
      return result;
    },
    refreshFavouriteArtist: (artist) => {
      const [clean] = sanitizeFavouriteArtists([artist]);
      if (!clean || (!clean.name && !clean.artwork)) return;
      set((state) => {
        const existing = state.favouriteArtists.find((item) => item.id === clean.id);
        if (!existing || (existing.name === clean.name && existing.artwork === clean.artwork)) return state;
        return {
          favouriteArtists: state.favouriteArtists.map((item) => item.id === clean.id
            ? { id: item.id, name: clean.name || item.name, artwork: clean.artwork || item.artwork }
            : item)
        };
      });
    },
    backfillArtists: (known) => set((state) => {
      const all = [...known, ...state.likedTracks, ...state.recentTracks, ...state.localTracks,
        ...state.playlists.flatMap((playlist) => playlist.tracks)];
      // Heal only — unhealed rows remain stored and quarantined.
      const likedTracks = backfillTrackArtists(state.likedTracks, all);
      const recentTracks = backfillTrackArtists(state.recentTracks, all);
      const localTracks = backfillTrackArtists(state.localTracks, all);
      const playlists = state.playlists.map((playlist) => ({ ...playlist, tracks: backfillTrackArtists(playlist.tracks, all) }));
      const changed = [likedTracks, recentTracks, localTracks].some((list, i) =>
        list.some((track, j) => track !== [state.likedTracks, state.recentTracks, state.localTracks][i][j]))
        || playlists.some((playlist, i) => playlist.tracks.some((track, j) => track !== state.playlists[i].tracks[j]));
      return changed ? { likedTracks, recentTracks, localTracks, playlists } : state;
    })
  }), {
    name: "lumamusic-library",
    storage: persistedJSONStorage("lumamusic-library", STORE_MAX_BYTES.library, undefined, LIBRARY_SHARD_BYTES),
    version: 1,
    migrate: (persisted) => sanitizeLibrary(persisted),
    merge: (persisted, current) => ({ ...current, ...sanitizeLibrary(persisted) }),
    partialize: (state) => ({
      likedTracks: state.likedTracks, recentTracks: state.recentTracks,
      localTracks: state.localTracks, playlists: state.playlists,
      favouriteArtists: state.favouriteArtists
    }),
    onRehydrateStorage: () => () => {
      // One-time merge of the legacy bare-id favourite-artists key into the
      // persisted library, then remove it. Union (never overwrite) so a
      // favourite added in the meantime survives; the star stays disabled
      // until this settles either way.
      const generation = getDataGeneration();
      void (async () => {
        try {
          const raw = await AsyncStorage.getItem(LEGACY_FAVOURITE_ARTISTS_KEY);
          // Cleared while the legacy key was being read: merging now
          // would resurrect favourites the user just deleted.
          if (!isCurrentDataGeneration(generation)) return;
          if (raw) {
            const legacy = sanitizeFavouriteArtists(JSON.parse(raw) as unknown);
            if (legacy.length > 0) {
              useLibraryStore.setState((state) => {
                const known = new Set(state.favouriteArtists.map((artist) => artist.id));
                const additions = legacy.filter((artist) => !known.has(artist.id));
                return additions.length > 0
                  ? { favouriteArtists: [...state.favouriteArtists, ...additions].slice(0, LIMITS.favouriteArtists) }
                  : state;
              });
            }
            await AsyncStorage.removeItem(LEGACY_FAVOURITE_ARTISTS_KEY).catch(() => undefined);
          }
        } catch {
          // A corrupt legacy value must not block the star forever; the key
          // is also removed by clear-local-data.
        } finally {
          useLibraryStore.setState({ favouriteArtistsReady: true });
        }
      })();
    }
  })
);
