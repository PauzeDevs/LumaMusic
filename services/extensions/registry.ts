import {
  validateLumaExtensionManifest,
  type LumaExtensionKind,
  type LumaExtensionManifest,
  type LumaExtensionPermission
} from "./types";

export type ExtensionTrackContext = { id: string; title: string; artist: string; durationMs: number };
export type LyricsExtensionResult = { lines: Array<{ time: number | null; text: string; words?: Array<{ time: number; text: string }> }>; synced: boolean; attribution: { text: string; url?: string } };
export type LyricsProviderExtension = {
  manifest: LumaExtensionManifest;
  searchLyrics: (track: ExtensionTrackContext, signal: AbortSignal) => Promise<LyricsExtensionResult | null>;
};

const registered = new Map<string, LumaExtensionManifest>();
const lyricsProviders = new Map<string, LyricsProviderExtension>();

/**
 * Runtime registration is intentionally code-owned in this phase: remote
 * JS is never evaluated. Manifests still go through the same validator
 * as untrusted data (with only the built-in: entrypoint scheme allowed),
 * so a first-party manifest cannot smuggle in a remote entrypoint or
 * permissions its kind may not hold.
 */
export function registerBuiltInExtension(manifest: LumaExtensionManifest): LumaExtensionManifest {
  const validation = validateLumaExtensionManifest(manifest, { allowBuiltInEntrypoint: true });
  if (!validation.valid) {
    throw new Error(`Invalid extension manifest: ${validation.errors.join(" ")}`);
  }
  const validated = validation.manifest;
  if (!validated.entrypoint.startsWith("built-in:")) {
    throw new Error("Built-in extensions must use a built-in: entrypoint.");
  }
  const existing = registered.get(validated.id);
  if (existing && existing.version !== validated.version) {
    throw new Error(`Conflicting extension registration: ${validated.id}`);
  }
  registered.set(validated.id, validated);
  return validated;
}

export function registerBuiltInLyricsProvider(extension: LyricsProviderExtension): void {
  if (extension.manifest.kind !== "lyrics-provider") throw new Error("A lyrics provider must declare kind=lyrics-provider.");
  if (!extension.manifest.permissions.includes("lyrics:provide") || !extension.manifest.permissions.includes("lyrics:read-track-metadata")) {
    throw new Error("Lyrics providers must declare lyrics:provide and lyrics:read-track-metadata.");
  }
  const validated = registerBuiltInExtension(extension.manifest);
  lyricsProviders.set(validated.id, { ...extension, manifest: validated });
}

export function listRegisteredExtensions(kind?: LumaExtensionKind): LumaExtensionManifest[] {
  return [...registered.values()].filter((manifest) => !kind || manifest.kind === kind);
}

export function listLyricsProviders(): LyricsProviderExtension[] {
  return [...lyricsProviders.values()];
}

export function hasExtensionPermission(manifest: LumaExtensionManifest, permission: LumaExtensionPermission): boolean {
  return Array.isArray(manifest?.permissions) && manifest.permissions.includes(permission);
}
