/** Cross-platform contract for the native LumaMusic audio engine. */
export type AudioSourceKind = "local" | "youtube_music" | "other";

export type AudioEngineCapabilities = {
  nativePlayback: boolean;
  equalizer: boolean;
  limiter: boolean;
  reverb: boolean;
  spatial: boolean;
  audioTap: boolean;
  sourceKind: AudioSourceKind;
  reasonUnavailable?: string;
};

export type AudioEngineTrack = {
  id: string;
  uri: string;
  title: string;
  artist?: string;
  artworkUri?: string;
  mimeType?: string;
  headers?: Record<string, string>;
  durationSeconds?: number;
  sourceKind: AudioSourceKind;
  /**
   * Automix only: play the prepared incoming deck muted so its PCM
   * processor can measure BPM/energy before the transition. The deck is
   * seeked back to the plan's start offset when the fade begins, so the
   * analysed intro is not consumed.
   */
  analyseMuted?: boolean;
};

export type DecodedAudioFormat = {
  sampleRateHz: number;
  channelCount: number;
  pcmEncoding: "PCM_16BIT" | "PCM_FLOAT";
  bitDepth: 16 | 32;
};

export type AudioEngineState = {
  trackId: string | null;
  isPlaying: boolean;
  /**
   * The player's playWhenReady: false only after an actual pause command
   * (in-app, media session, headset, becoming-noisy). Audio-focus
   * suppression leaves it true while isPlaying is false, which is how JS
   * tells an external pause from a transient focus loss.
   */
  playWhenReady?: boolean;
  /** ExoPlayer playbackSuppressionReason (0 = NONE, 1 = transient focus). */
  playbackSuppressionReason?: number;
  isBuffering: boolean;
  positionSeconds: number;
  durationSeconds: number;
  bufferedSeconds: number;
  playbackRate: number;
  error: string | null;
  isEnded: boolean;
  decodedAudioFormat?: DecodedAudioFormat | null;
  /** Conservative PCM-derived tempo estimate; null until enough signal is observed. */
  estimatedBpm?: number | null;
  /** Incoming deck tempo; available after its decoder has processed enough audio. */
  incomingEstimatedBpm?: number | null;
  /** 0..1 RMS-derived energy estimate; null until enough signal is observed. */
  estimatedEnergy?: number | null;
  /** Incoming deck energy from muted pre-analysis. */
  incomingEstimatedEnergy?: number | null;
  incomingTrackId?: string | null;
  incomingPositionSeconds?: number;
  incomingDurationSeconds?: number;
};

export type AudioLabConfiguration = {
  enabled: boolean;
  /** Five fixed bands: 60, 250, 1000, 4000, 12000 Hz. */
  equalizerDb: readonly [number, number, number, number, number];
  preampDb: number;
  limiterEnabled: boolean;
  reverbPreset: "off" | "room" | "studio" | "hall";
  spatialBalance: number;
  /** 3D spatial: stereo widening / virtual surround (not Dolby Atmos). */
  spatialAudioEnabled: boolean;
};

export interface NativeAudioEngine {
  getCapabilities(sourceKind: AudioSourceKind): Promise<AudioEngineCapabilities>;
  getState(): Promise<AudioEngineState>;
  load(track: AudioEngineTrack, startPositionSeconds?: number, autoPlay?: boolean): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(positionSeconds: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  setAudioLab(configuration: AudioLabConfiguration): Promise<void>;
  release(): Promise<void>;
}
