/**
 * Honest audio-quality badge labelling.
 *
 * The badge names the actual codec/container the resolver reported
 * (AAC, Opus, MP3, Vorbis, FLAC, WAV, ALAC, Ogg, WebM, Streaming) and
 * only shows bitrate / bit depth / sample rate when stream metadata
 * really provided them. "Lossless" is reserved for a verified Muzo
 * FLAC stream (label === "Lossless" from the resolver) — never for a
 * preference, a high bitrate, or a local file extension. Unknown
 * quality shows a generic "Streaming" badge or nothing, never
 * invented numbers.
 */
export type AudioQualityLike = {
  label?: string | null;
  codec?: string | null;
  bitrateKbps?: number | null;
  bitDepth?: number | null;
  sampleRateHz?: number | null;
  note?: string;
};

/** Map a MIME type (with optional codecs parameter) to a display codec. */
export function codecDisplayName(codec: unknown): string | null {
  if (typeof codec !== "string" || !codec.trim()) return null;
  const value = codec.toLocaleLowerCase();
  if (value.includes("flac")) return "FLAC";
  if (value.includes("alac")) return "ALAC";
  if (value.includes("opus")) return "Opus";
  if (value.includes("vorbis")) return "Vorbis";
  if (value.includes("mp4a") || value.includes("aac") || value.includes("audio/mp4") || value.includes("audio/x-m4a") || value.includes("audio/m4a")) return "AAC";
  if (value.includes("mpeg") && !value.includes("mpegurl")) return "MP3";
  if (value.includes("mp3")) return "MP3";
  if (value.includes("wav") || value.includes("wave")) return "WAV";
  if (value.includes("aiff")) return "AIFF";
  if (value.includes("mpegurl") || value.includes("dash+xml")) return "Streaming";
  if (value.includes("ogg")) return "Ogg";
  if (value.includes("webm")) return "WebM";
  return null;
}

function sampleRateLabel(sampleRateHz: unknown): string | null {
  const value = Number(sampleRateHz);
  if (!Number.isFinite(value) || value <= 0) return null;
  const khz = value / 1000;
  return `${Number.isInteger(khz) ? khz.toFixed(0) : khz.toFixed(1)} kHz`;
}

export type AudioQualityBadgeLabel = { text: string; accessibilityLabel: string };

export function formatAudioQualityBadge(
  quality: AudioQualityLike | null | undefined
): AudioQualityBadgeLabel | null {
  if (!quality) return null;
  const bitrate = Number(quality.bitrateKbps);
  const bitrateLabel = Number.isFinite(bitrate) && bitrate > 0 ? `${Math.round(bitrate)} kbps` : null;
  const depthLabel = quality.bitDepth && Number(quality.bitDepth) > 0 ? `${Math.round(Number(quality.bitDepth))}-bit` : null;
  const rateLabel = sampleRateLabel(quality.sampleRateHz);

  if (quality.label === "Lossless") {
    const detail = [depthLabel, rateLabel].filter(Boolean).join(" / ");
    return {
      text: detail ? `Lossless FLAC · ${detail}` : "Lossless FLAC",
      accessibilityLabel: detail ? `Lossless FLAC audio, ${detail}` : "Lossless FLAC audio"
    };
  }

  const codec = codecDisplayName(quality.codec);
  const isLocal = quality.note === "Local file";
  if (!codec && !bitrateLabel) {
    // A resolved stream with no usable metadata: generic, no fake numbers.
    return isLocal ? null : { text: "Streaming", accessibilityLabel: "Streaming audio" };
  }
  const parts = [codec ?? "Streaming", bitrateLabel, depthLabel, rateLabel].filter(Boolean) as string[];
  const text = parts.join(" · ");
  return {
    text,
    accessibilityLabel: `${text} audio${isLocal ? ", local file" : ""}`
  };
}

/** MIME type for a local file extension, for format labelling only. */
export function localFileMimeType(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  const clean = uri.split(/[?#]/)[0].toLocaleLowerCase();
  const ext = clean.includes(".") ? clean.slice(clean.lastIndexOf(".") + 1) : "";
  const map: Record<string, string> = {
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    opus: "audio/opus",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    flac: "audio/flac",
    wav: "audio/wav",
    wave: "audio/wav",
    aiff: "audio/aiff",
    aif: "audio/aiff",
    webm: "audio/webm"
  };
  return map[ext] ?? null;
}
