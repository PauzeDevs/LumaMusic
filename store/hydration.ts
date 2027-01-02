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
const HYDRATION_TIMEOUT_MS = 700;
const STARTUP_APIS: PersistApi[] = [usePreferencesStore.persist, useCustomizationStore.persist];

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
        // Never block first frame/taps on cross-store migration.
        setTimeout(migrateStoredTrackArtists, 1500);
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
    STARTUP_APIS.every((api) => api.hasHydrated())
  );
  useEffect(() => {
    let mounted = true;
    // Library/stats can be large/sharded; do not gate UI on them.
    void whenPersistedStoresHydrated();
    const timer = setTimeout(() => { if (mounted) setHydrated(true); }, HYDRATION_TIMEOUT_MS);
    const unsubscribes = STARTUP_APIS.map((api) => api.onFinishHydration(() => {
      if (mounted && STARTUP_APIS.every((item) => item.hasHydrated())) setHydrated(true);
    }));
    return () => {
      mounted = false;
      clearTimeout(timer);
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  }, []);
  return hydrated;
}
