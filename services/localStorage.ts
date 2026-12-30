export type LocalAudioSizeEntry = { uri: string; sizeBytes: number | null };

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** unitIndex;
  return `${unitIndex === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIndex]}`;
}

export function totalLocalAudioBytes(entries: LocalAudioSizeEntry[]): number {
  const seen = new Set<string>();
  return entries.reduce((total, entry) => {
    if (!entry.uri || seen.has(entry.uri)) return total;
    seen.add(entry.uri);
    return total + (typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) ? Math.max(0, entry.sizeBytes) : 0);
  }, 0);
}

/** Folders inside the app document directory that LumaMusic manages itself. */
export const MANAGED_FOLDERS = ["music", "playlist-covers"] as const;
export type ManagedFolder = (typeof MANAGED_FOLDERS)[number];

/**
 * A managed filename is a single path segment: no separators, no traversal,
 * no percent-encoding tricks, no control characters. Anything else is never
 * written to, read from, or deleted by LumaMusic.
 */
export function isSafeManagedFilename(filename: unknown): filename is string {
  return (
    typeof filename === "string" &&
    filename.length > 0 &&
    filename.length <= 180 &&
    filename !== "." &&
    filename !== ".." &&
    !filename.startsWith(".") &&
    !/[/\\%\u0000-\u001f\u007f]/.test(filename)
  );
}

/**
 * Normalizes a stored local-file reference to a relative managed path such as
 * "music/<file>" or "playlist-covers/<file>".
 *
 * Older builds persisted absolute file:// URIs containing the app container
 * path, which changes across reinstalls/restores and breaks every imported
 * track. Only the managed folder + filename are kept, so the reference can be
 * re-resolved against the current document directory. Anything that is not
 * provably inside a managed folder returns null.
 */
export function toRelativeManagedPath(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length === 0 || uri.length > 2048) return null;
  const clean = uri.split(/[?#]/)[0];
  for (const folder of MANAGED_FOLDERS) {
    if (clean.startsWith(folder + "/")) {
      const filename = clean.slice(folder.length + 1);
      return isSafeManagedFilename(filename) ? folder + "/" + filename : null;
    }
    const marker = "/" + folder + "/";
    const index = clean.lastIndexOf(marker);
    if (index >= 0) {
      const filename = clean.slice(index + marker.length);
      const prefix = clean.slice(0, index);
      if (!/^(file:\/\/)?\//.test(prefix)) return null;
      return isSafeManagedFilename(filename) ? folder + "/" + filename : null;
    }
  }
  return null;
}

/** Resolves a relative (or legacy absolute) managed path for actual file IO. */
export function resolveManagedUri(uri: string, documentDirectory: string | null): string | null {
  const relative = toRelativeManagedPath(uri);
  if (!relative || !documentDirectory) return null;
  const base = documentDirectory.endsWith("/") ? documentDirectory : documentDirectory + "/";
  return base + relative;
}

export function isManagedLocalAudioUri(uri: string, documentDirectory: string | null): boolean {
  if (!documentDirectory) return false;
  const resolved = resolveManagedUri(uri, documentDirectory);
  if (!resolved) return false;
  const base = documentDirectory.endsWith("/") ? documentDirectory : documentDirectory + "/";
  return resolved.startsWith(base + "music/");
}

const AUDIO_EXTENSIONS = new Set([
  ".mp3", ".m4a", ".aac", ".flac", ".wav", ".wave", ".aiff", ".aif", ".ogg", ".oga",
  ".opus", ".wma", ".ape", ".wv", ".tta", ".dsf", ".dff", ".mp4", ".caf", ".amr"
]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".avif"]);

/**
 * Extracts an allow-listed extension from a picker-supplied filename. The raw
 * name is user controlled: "x./../../evil" must never become part of a
 * destination path, so anything not on the allow-list yields "".
 */
export function safeFileExtension(filename: unknown, kind: "audio" | "image"): string {
  if (typeof filename !== "string") return "";
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(filename.trim());
  if (!match) return "";
  const extension = "." + match[1].toLowerCase();
  return (kind === "audio" ? AUDIO_EXTENSIONS : IMAGE_EXTENSIONS).has(extension) ? extension : "";
}

/** Filenames in a managed folder that no library entry references any more. */
export function findOrphanedManagedFiles(folderFiles: string[], referencedUris: Iterable<string>, folder: ManagedFolder): string[] {
  const referenced = new Set<string>();
  for (const uri of referencedUris) {
    const relative = toRelativeManagedPath(uri);
    if (relative?.startsWith(folder + "/")) referenced.add(relative.slice(folder.length + 1));
  }
  return folderFiles.filter((filename) => isSafeManagedFilename(filename) && !referenced.has(filename));
}
