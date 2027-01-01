import { useEffect, useState } from "react";
import { useCustomizationStore } from "./customization";
import { useLibraryStore } from "./library";
import { useListeningStatsStore } from "./listeningStats";
import { usePreferencesStore } from "./preferences";

/**
 * Hydration gate for the persisted stores.
 *
 * Before this, screens rendered with default state and then flipped when
 * AsyncStorage resolved (light/dark theme flash, empty library flash).
 */

type PersistApi = {
  hasHydrated: () => boolean;
  onFinishHydration: (listener: () => void) => () => void;
};

const persistApis: PersistApi[] = [
  useLibraryStore.persist,
  usePreferencesStore.persist,
  useCustomizationStore.persist,
  useListeningStatsStore.persist
];

// If storage somehow never answers, don't brick the app on a blank screen.
// AsyncStorage is local; this is only a last-resort escape hatch.
const HYDRATION_TIMEOUT_MS = 4_000;

let hydrationPromise: Promise<void> | null = null;
let artistMigrationDone = false;

/**
 * One-time cross-store migration: placeholder-credit tracks ("Unknown
 * Artist") in the library and listening stats heal each other from
 * credited copies of the same song. Runs after every persisted store has
 * hydrated; rows with no credited copy stay placeholder and are excluded
 * from hero/Essentials surfaces.
 */
export function migrateStoredTrackArtists(): void {
  if (artistMigrationDone) return;
  if (!persistApis.every((api) => api.hasHydrated())) {
    // Hydration timed out before storage answered: retry when it does,
    // instead of migrating empty defaults and marking it done.
    const unsubscribes = persistApis.map((api) => api.onFinishHydration(() => {
      if (persistApis.every((item) => item.hasHydrated())) {
        unsubscribes.forEach((unsubscribe) => unsubscribe());
        migrateStoredTrackArtists();
      }
    }));
    return;
  }
  artistMigrationDone = true;
  const library = useLibraryStore.getState();
  const stats = useListeningStatsStore.getState();
  const known = [
    ...library.likedTracks, ...library.recentTracks, ...library.localTracks,
    ...library.playlists.flatMap((playlist) => playlist.tracks),
    ...Object.values(stats.days).flatMap((day) => Object.values(day.tracks))
  ];
  library.backfillArtists(known);
  stats.backfillArtists(known);
}

export function whenPersistedStoresHydrated(): Promise<void> {
  if (!hydrationPromise) {
    hydrationPromise = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        migrateStoredTrackArtists();
        clearTimeout(timer);
        unsubscribes.forEach((unsubscribe) => unsubscribe());
        resolve();
      };
      const check = () => {
        if (persistApis.every((api) => api.hasHydrated())) finish();
      };
      const timer = setTimeout(finish, HYDRATION_TIMEOUT_MS);
      const unsubscribes = persistApis.map((api) => api.onFinishHydration(check));
      check();
    });
  }
  return hydrationPromise;
}

export function usePersistedStoresHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() =>
    persistApis.every((api) => api.hasHydrated())
  );
  useEffect(() => {
    let mounted = true;
    void whenPersistedStoresHydrated().then(() => {
      if (mounted) setHydrated(true);
    });
    return () => {
      mounted = false;
    };
  }, []);
  return hydrated;
}
