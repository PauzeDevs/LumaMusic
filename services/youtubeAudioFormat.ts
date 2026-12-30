export type AudioQualityPreference = "standard" | "high" | "very_high";

export type YouTubeAudioFormat = {
  url?: unknown;
  mimeType?: unknown;
  bitrate?: unknown;
  [key: string]: unknown;
};

/**
 * Bitrate caps per quality preference. These are caps, not floors:
 * previously "standard" had no target (so it picked the best stream,
 * often 256 kbps) and "high" picked the highest stream at or above
 * 160 kbps (also 256 kbps), making Standard = High = Very High and
 * letting Data Saver's primary NewPipe route return 256 kbps.
 */
export const AUDIO_QUALITY_CAPS: Record<AudioQualityPreference, number> = {
  standard: 128_000,
  high: 160_000,
  very_high: 256_000
};

export const DATA_SAVER_CAP = 128_000;

function bitrateOf(format: YouTubeAudioFormat): number {
  const value = Number(format.bitrate || 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function isMp4(format: YouTubeAudioFormat): boolean {
  return String(format.mimeType).includes("audio/mp4");
}

/**
 * Pick the highest-bitrate format at or below `cap`; if every format is
 * above the cap, pick the lowest above it (closest to the preference)
 * rather than the highest. Formats with unknown bitrate are only used
 * when no format reports a bitrate. MP4 breaks ties for compatibility.
 */
export function selectFormatWithinCap(
  formats: readonly YouTubeAudioFormat[],
  cap: number
): YouTubeAudioFormat | undefined {
  const known = formats.filter((format) => bitrateOf(format) > 0);
  if (known.length === 0) {
    return [...formats].sort((a, b) => Number(isMp4(b)) - Number(isMp4(a)))[0];
  }
  const within = known.filter((format) => bitrateOf(format) <= cap);
  if (within.length > 0) {
    return [...within].sort(
      (a, b) => bitrateOf(b) - bitrateOf(a) || Number(isMp4(b)) - Number(isMp4(a))
    )[0];
  }
  return [...known].sort(
    (a, b) => bitrateOf(a) - bitrateOf(b) || Number(isMp4(b)) - Number(isMp4(a))
  )[0];
}

export function selectBestYouTubeAudioFormat(
  formats: readonly YouTubeAudioFormat[] | null | undefined,
  dataSaverEnabled: boolean,
  quality: AudioQualityPreference = "standard"
): YouTubeAudioFormat | undefined {
  if (!Array.isArray(formats)) return undefined;
  const audio = formats.filter(
    (format): format is YouTubeAudioFormat =>
      Boolean(format) &&
      typeof format === "object" &&
      typeof format.url === "string" &&
      format.url.length > 0 &&
      typeof format.mimeType === "string" &&
      format.mimeType.startsWith("audio/")
  );
  if (audio.length === 0) return undefined;
  const cap = dataSaverEnabled
    ? DATA_SAVER_CAP
    : AUDIO_QUALITY_CAPS[quality] ?? AUDIO_QUALITY_CAPS.standard;
  return selectFormatWithinCap(audio, cap);
}
