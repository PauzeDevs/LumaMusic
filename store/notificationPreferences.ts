import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistedJSONStorage, STORE_MAX_BYTES } from "./persistedStorage";
import { sanitizeNotificationPreferences } from "./validation";

type NotificationPreferencesState = {
  newMusic: boolean;
  artistReleases: boolean;
  appAnnouncements: boolean;
  setNewMusic: (enabled: boolean) => void;
  setArtistReleases: (enabled: boolean) => void;
  setAppAnnouncements: (enabled: boolean) => void;
  /** Turn every category off (used by "clear local data"; never re-opts-in). */
  disableAll: () => void;
};

export const useNotificationPreferences = create<NotificationPreferencesState>()(
  persist((set) => ({
    newMusic: true,
    // Followed-artist alerts do not exist yet (no artist following), so this
    // must never default on or sync to the server as opted-in.
    artistReleases: false,
    appAnnouncements: true,
    setNewMusic: (newMusic) => set({ newMusic: newMusic === true }),
    setArtistReleases: () => set({ artistReleases: false }),
    setAppAnnouncements: (appAnnouncements) => set({ appAnnouncements: appAnnouncements === true }),
    disableAll: () => set({ newMusic: false, artistReleases: false, appAnnouncements: false })
  }), {
    name: "lumamusic-notification-preferences",
    storage: persistedJSONStorage("lumamusic-notification-preferences", STORE_MAX_BYTES.notificationPreferences),
    version: 1,
    migrate: (persisted) => sanitizeNotificationPreferences(persisted),
    merge: (persisted, current) => ({ ...current, ...sanitizeNotificationPreferences(persisted) }),
    partialize: (state) => ({
      newMusic: state.newMusic,
      artistReleases: state.artistReleases,
      appAnnouncements: state.appAnnouncements
    })
  })
);
