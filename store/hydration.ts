import { useEffect, useState } from "react";
import { useCustomizationStore } from "./customization";
import { useLibraryStore } from "./library";
import { useListeningStatsStore } from "./listeningStats";
import { useNotificationPreferences } from "./notificationPreferences";
import { usePreferencesStore } from "./preferences";

/**
 * Hydration gate for the five persisted stores.
 *
 * Before this, screens rendered with default state and then flipped when
 * AsyncStorage resolved (light/dark theme flash, empty library flash), and
 * the root layout read notification preferences before hydration — getting
 * the all-`true` defaults and re-registering the device with categories the
 * user had turned off, reversing their opt-out on the server.
 */

type PersistApi = {
  hasHydrated: () => boolean;
  onFinishHydration: (listener: () => void) => () => void;
};

const persistApis: PersistApi[] = [
  useLibraryStore.persist,
  usePreferencesStore.persist,
  useCustomizationStore.persist,
  useListeningStatsStore.persist,
  useNotificationPreferences.persist
];

// If storage somehow never answers, don't brick the app on a blank screen.
// AsyncStorage is local; this is only a last-resort escape hatch.
const HYDRATION_TIMEOUT_MS = 4_000;

let hydrationPromise: Promise<void> | null = null;

export function whenPersistedStoresHydrated(): Promise<void> {
  if (!hydrationPromise) {
    hydrationPromise = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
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
