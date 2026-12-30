import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistedJSONStorage, STORE_MAX_BYTES } from "./persistedStorage";
import { boundedString, LIMITS, sanitizeCustomization } from "./validation";
import { validateModuleManifest } from "../services/moduleManifest";
import type { AccentTheme, PlayerStyle, SurfaceStyle } from "./preferences";
import type { ModuleManifest, ModulePermission } from "../services/moduleManifest";

export type CustomLook = { id: string; name: string; accent: AccentTheme; surface: SurfaceStyle; playerStyle?: PlayerStyle };
export type UserModule = { id: string; name: string; detail: string; createdAt: number };
export type InstalledExtension = { manifest: ModuleManifest; approvedPermissions: ModulePermission[]; installedAt: number };
type CustomizationState = {
  installedModules: string[];
  customLooks: CustomLook[];
  userModules: UserModule[];
  extensions: InstalledExtension[];
  installModule: (id: string) => void;
  removeModule: (id: string) => void;
  moveModule: (id: string, direction: -1 | 1) => void;
  installExtension: (manifest: ModuleManifest, approvedPermissions: ModulePermission[]) => void;
  updateExtensionPermissions: (id: string, permissions: ModulePermission[]) => void;
  removeExtension: (id: string) => void;
  saveLook: (look: CustomLook) => void;
  deleteLook: (id: string) => void;
  createUserModule: (module: UserModule) => void;
  deleteUserModule: (id: string) => void;
  resetCustomization: () => void;
};
export const useCustomizationStore = create<CustomizationState>()(persist((set) => ({
  installedModules: ["youtube-music", "local-library"],
  customLooks: [],
  userModules: [],
  extensions: [],
  installModule: (id) => set((state) => { const clean = boundedString(id, 200); return !clean || state.installedModules.includes(clean) || state.installedModules.length >= LIMITS.installedModules ? state : { installedModules: [...state.installedModules, clean] }; }),
  removeModule: (id) => set((state) => ({ installedModules: state.installedModules.filter((item) => item !== id) })),
  moveModule: (id, direction) => set((state) => {
    const items = [...state.installedModules];
    const index = items.indexOf(id);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= items.length) return state;
    [items[index], items[next]] = [items[next], items[index]];
    return { installedModules: items };
  }),
  installExtension: (manifest, approvedPermissions) => set((state) => {
    let clean: ModuleManifest;
    try { clean = validateModuleManifest(manifest); } catch { return state; }
    const existing = state.extensions.filter((entry) => entry.manifest.id !== clean.id);
    if (existing.length >= LIMITS.extensions) return state;
    return { extensions: [...existing, { manifest: clean, approvedPermissions: clean.permissions.filter((permission) => approvedPermissions?.includes(permission)), installedAt: Date.now() }] };
  }),
  updateExtensionPermissions: (id, permissions) => set((state) => ({
    extensions: state.extensions.map((entry) => entry.manifest.id === id
      ? { ...entry, approvedPermissions: entry.manifest.permissions.filter((permission) => permissions?.includes(permission)) }
      : entry)
  })),
  removeExtension: (id) => set((state) => ({ extensions: state.extensions.filter((entry) => entry.manifest.id !== id) })),
  saveLook: (look) => set((state) => {
    const clean = sanitizeCustomization({ customLooks: [look] }).customLooks[0];
    if (!clean) return state;
    const rest = state.customLooks.filter((item) => item.id !== clean.id);
    return rest.length >= LIMITS.customLooks ? state : { customLooks: [...rest, clean] };
  }),
  deleteLook: (id) => set((state) => ({ customLooks: state.customLooks.filter((item) => item.id !== id) })),
  createUserModule: (module) => set((state) => {
    const clean = sanitizeCustomization({ userModules: [module] }).userModules[0];
    if (!clean || state.userModules.some((item) => item.id === clean.id) || state.userModules.length >= LIMITS.userModules) return state;
    return { userModules: [...state.userModules, clean], installedModules: state.installedModules.includes(clean.id) || state.installedModules.length >= LIMITS.installedModules ? state.installedModules : [...state.installedModules, clean.id] };
  }),
  deleteUserModule: (id) => set((state) => ({ userModules: state.userModules.filter((item) => item.id !== id), installedModules: state.installedModules.filter((item) => item !== id) })),
  resetCustomization: () => set({ installedModules: ["youtube-music", "local-library"], customLooks: [], userModules: [], extensions: [] })
}), {
  name: "lumamusic-customization",
  storage: persistedJSONStorage("lumamusic-customization", STORE_MAX_BYTES.customization),
  version: 1,
  migrate: (persisted) => sanitizeCustomization(persisted),
  merge: (persisted, current) => ({ ...current, ...sanitizeCustomization(persisted) }),
  partialize: (state) => ({
    installedModules: state.installedModules,
    customLooks: state.customLooks,
    userModules: state.userModules,
    extensions: state.extensions
  })
}));
