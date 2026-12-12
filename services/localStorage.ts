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

export function isManagedLocalAudioUri(uri: string, documentDirectory: string | null): boolean {
  if (!documentDirectory || !uri.startsWith(documentDirectory + "music/")) return false;
  const filename = uri.slice((documentDirectory + "music/").length);
  return filename.length > 0 && !filename.includes("/") && filename !== "." && filename !== "..";
}
