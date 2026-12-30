export const MAX_SHARED_LYRIC_LINES = 6;
/** Contiguous selection between anchor and tapped line, capped for a share card. */
export function contiguousSelection(anchor: number, tapped: number, total: number): number[] {
  if (!Number.isInteger(anchor) || !Number.isInteger(tapped) || total <= 0) return [];
  const clamp = (n: number) => Math.max(0, Math.min(total - 1, n));
  let start = clamp(Math.min(anchor, tapped));
  let end = clamp(Math.max(anchor, tapped));
  if (end - start + 1 > MAX_SHARED_LYRIC_LINES) {
    // Keep the anchor end, trim the far end.
    if (tapped >= anchor) end = start + MAX_SHARED_LYRIC_LINES - 1;
    else start = end - MAX_SHARED_LYRIC_LINES + 1;
  }
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
export function buildLyricShareText(lines: string[], title: string, artist: string): string {
  const clean = lines.map((l) => l.trim()).filter(Boolean).slice(0, MAX_SHARED_LYRIC_LINES);
  return [...clean, "", `${title} — ${artist}`, "Shared from LumaMusic"].join("\n");
}
