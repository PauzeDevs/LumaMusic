export type ListeningRecapTrack = { title: string; artist: string };

export type ListeningRecapInput = {
  period: "Monthly" | "Yearly";
  label: string;
  seconds: number;
  plays: number;
  songs: number;
  artists: number;
  albums: number;
  topGenre?: string;
  topTracks: ListeningRecapTrack[];
};

function safeCount(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function safeText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

/** Builds a concise, opt-in share message from the on-device listening summary. */
export function buildListeningRecap(input: ListeningRecapInput): string {
  const totalSeconds = safeCount(input?.seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const duration = hours > 0 ? `${hours}h ${minutes}m` : minutes > 0 ? `${minutes}m` : `${totalSeconds}s`;
  const tracks = (Array.isArray(input?.topTracks) ? input.topTracks : [])
    .filter((track) => track && typeof track.title === "string" && track.title.trim())
    .slice(0, 3);
  const topGenre = typeof input?.topGenre === "string" && input.topGenre.trim()
    ? input.topGenre.trim()
    : null;
  return [
    `LumaMusic · ${input?.period === "Yearly" ? "Yearly" : "Monthly"} Recap`,
    safeText(input?.label, ""),
    "",
    `${duration} listened`,
    `${safeCount(input?.plays)} plays · ${safeCount(input?.songs)} songs · ${safeCount(input?.artists)} artists · ${safeCount(input?.albums)} albums`,
    topGenre ? `Top genre: ${topGenre}` : null,
    tracks.length ? "" : null,
    tracks.length ? "On repeat:" : null,
    ...tracks.map((track, index) => `${index + 1}. ${track.title.trim()} — ${safeText(track.artist, "Unknown Artist")}`),
    "",
    "Made with LumaMusic"
  ].filter((line): line is string => line !== null && line !== undefined).join("\n");
}
