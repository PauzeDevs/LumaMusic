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

/** Builds a concise, opt-in share message from the on-device listening summary. */
export function buildListeningRecap(input: ListeningRecapInput): string {
  const totalSeconds = Math.max(0, Math.floor(Number.isFinite(input.seconds) ? input.seconds : 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const duration = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  const tracks = input.topTracks.slice(0, 3);
  return [
    `LumaMusic · ${input.period} Recap`,
    input.label,
    "",
    `${duration} listened`,
    `${Math.max(0, input.plays)} plays · ${Math.max(0, input.songs)} songs · ${Math.max(0, input.artists)} artists · ${Math.max(0, input.albums)} albums`,
    input.topGenre ? `Top genre: ${input.topGenre}` : null,
    tracks.length ? "" : null,
    tracks.length ? "On repeat:" : null,
    ...tracks.map((track, index) => `${index + 1}. ${track.title} — ${track.artist}`),
    "",
    "Made with LumaMusic"
  ].filter((line): line is string => line !== null).join("\n");
}
