import { Audio, AudioContext, PlaybackNotificationManager, useAudioTagContext, type AudioTagHandle, type ConvolverNode, type GainNode, type MediaElementAudioSourceNode, type StereoPannerNode } from "react-native-audio-api";
import { useAudioPlayer, useAudioPlayerStatus, setAudioModeAsync } from "expo-audio";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";
import { AppState, PermissionsAndroid, Platform, View } from "react-native";
import { isStreamSourceFailed, markStreamSourceFailed, resolveYouTubeMusicAudio, type ResolvedYouTubeAudio } from "../services/youtubePlayback";
import { extractYouTubeVideoId } from "../services/youtubeMusicParsing";
import { localFileMimeType } from "../services/audioQualityBadge";
import {
  addNativeAudioStateListener,
  addNativeAudioCrossfadeCompleteListener,
  addNativeAudioCrossfadeCancelledListener,
  addNativeAudioSleepTimerFiredListener,
  setNativeSleepTimer,
  addNativeAudioMediaItemRequestedListener,
  addNativeAudioTransportControlListener,
  completeNativeAudioMediaItemRequest,
  failNativeAudioMediaItemRequest,
  setNativeAudioLibraryCatalog,
  cancelNativeAudioCrossfade,
  promoteNativeAudioCrossfade,
  isNativeAudioEngineAvailable,
  loadNativeAudioTrack,
  pauseNativeAudioIfCurrentTrack,
  prepareNativeNextTrack,
  startNativeAudioCrossfade,
  pauseNativeAudio,
  playNativeAudio,
  seekNativeAudio,
  setNativeAudioLab,
  setNativeAudioVolume,
  setNativeAudioPlaybackRate
} from "../modules/luma-audio-engine/src";
import { createCoalescedCall } from "../services/coalescedCall";
import { getYouTubeMusicUpNextTracks, searchYouTubeMusicTracks } from "../services/youtubeMusic";
import { planTransition } from "../services/automixAi";
import { automixTriggerDurationSeconds, planTransitionWithRules, sanitizeBpm, type TrackAudioFeatures, type TransitionPlan } from "../services/automix";
import {
  getCachedTrackAudioFeatures,
  loadTrackAudioFeatures,
  recordMeasuredTrackAudioFeatures
} from "../services/trackAudioFeatures";
import { detectLanguageHint, rankAutoplayCandidates, shouldRefillAutoplay } from "../services/autoplay";
import { useLibraryStore } from "../store/library";
import { useListeningStatsStore } from "../store/listeningStats";
import { usePlayerStore } from "../store/player";
import { usePreferencesStore, type ReverbPreset } from "../store/preferences";
import type { MusicTrack } from "../types/music";
import * as FileSystem from "expo-file-system/legacy";
import { resolveManagedUri } from "../services/localStorage";
import { sanitizeSleepTimerMinutes } from "../store/player";
import {
  consumePendingSeek,
  crossfadeNextSelection,
  earlyEndInfo,
  emptyRecoveryWindow,
  isCachedNextValid,
  manualRetryPlan,
  noteHealthyPlayback,
  noteUnhealthyPlayback,
  radioFetchOutcome,
  reconcileNativeIntent,
  shouldShowRnaaNotification,
  shouldStartupFallback,
  popPlaybackHistory,
  pushPlaybackHistory,
  resolveNextTrack,
  resolvePreviousTrack,
  shouldPreloadNextTrack,
  shouldStartCrossfade,
  advanceWhileRefilling,
  canAttemptCrossfadePreload,
  crossfadePreloadKey,
  elementErrorOutcome,
  isCrossfadeInFlight,
  noteCrossfadePreloadFailure,
  trackChangeIntent,
  type CrossfadePreloadFailure,
  isRetryableCrossfadeStartError,
  MAX_CROSSFADE_START_ATTEMPTS,
  spendRecoveryAttempt,
  toggleAction,
  type PendingSeek,
  type RecoveryWindow
} from "../services/playbackLogic";
import { buildMediaCatalog, mediaCatalogFingerprint } from "../services/mediaCatalog";

/** Stored localUri values are relative managed paths; resolve before IO. */
const resolveLocalTrackUri = (track: LocalMusicTrack): string =>
  resolveManagedUri(track.localUri, FileSystem.documentDirectory) ?? track.localUri;

type AudioEngineValue = {
  playTrack: (track: MusicTrack, queue?: MusicTrack[], queueIndex?: number) => Promise<void>;
  togglePlayback: () => void;
  playNext: () => Promise<void>;
  playPrevious: () => Promise<void>;
  seekTo: (seconds: number) => Promise<void>;
  setPlaybackRate: (rate: number) => void;
  setVolume: (volume: number) => void;
  setSleepTimer: (minutes: number | null) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
};
const AudioEngineContext = createContext<AudioEngineValue | null>(null);
const useNativeExternalPlayback = Platform.OS === "android" && isNativeAudioEngineAvailable;
type ExternalMusicTrack = MusicTrack & { source: "youtube_music" };
type LocalMusicTrack = MusicTrack & { source: "local"; localUri: string };
type AudioGraph = { source: MediaElementAudioSourceNode; panner: StereoPannerNode; convolver: ConvolverNode; dry: GainNode; wet: GainNode; filters: ReturnType<AudioContext["createBiquadFilter"]>[] };

function isExternalTrack(track: MusicTrack | null | undefined): track is ExternalMusicTrack {
  return Boolean(
    track?.source === "youtube_music" &&
      ((typeof track.youtubeVideoId === "string" && track.youtubeVideoId.length > 0) ||
        (typeof track.sourceTrackId === "string" && track.sourceTrackId.length > 0) ||
        (typeof track.youtubeUrl === "string" && track.youtubeUrl.length > 0))
  );
}
function isLocalTrack(track: MusicTrack | null | undefined): track is LocalMusicTrack {
  return Boolean(track?.source === "local" && typeof track.localUri === "string" && track.localUri.length > 0);
}
function isPlayable(track: MusicTrack | undefined): track is ExternalMusicTrack | LocalMusicTrack {
  return isExternalTrack(track) || isLocalTrack(track);
}
type PlayerStoreState = ReturnType<typeof usePlayerStore.getState>;

/** Fire-and-forget a transport promise without leaking an unhandled rejection. */
function ignoreRejection(value: unknown): void {
  void Promise.resolve(value as Promise<unknown> | undefined).catch(() => undefined);
}

/**
 * Headers for a resolved stream. Lossless (Muzo) streams must carry their
 * Authorization header and must NOT get YouTube Origin/Referer — the
 * crossfade preload used to hardcode the YouTube headers and drop Muzo
 * auth, so a crossfaded FLAC track could 403. One helper, every route.
 */
/**
 * Planner features for a track: live native measurement first, then the
 * persisted measured catalogue (filled by first play / muted incoming
 * analysis), then any metadata the catalogue source provided. Before the
 * measured catalogue existed every value here was null for streamed
 * tracks, so Automix could never beatmatch.
 */
function automixFeatures(
  item: MusicTrack,
  nativeBpm: number | null | undefined,
  nativeEnergy: number | null | undefined,
  durationSeconds?: number | null
): TrackAudioFeatures {
  const cached = getCachedTrackAudioFeatures(item);
  return {
    title: item.title, artist: item.artist, genre: item.genre,
    durationSeconds: durationSeconds ?? (item.durationMs > 0 ? item.durationMs / 1000 : null),
    bpm: sanitizeBpm(nativeBpm) ?? cached?.bpm ?? item.bpm ?? null,
    musicalKey: cached?.musicalKey ?? item.musicalKey ?? null,
    energy: nativeEnergy ?? cached?.energy ?? item.energy ?? null
  };
}

function streamHeadersFor(stream: ResolvedYouTubeAudio): Record<string, string> {
  return stream.isLossless
    ? { "User-Agent": stream.userAgent, ...(stream.headers ?? {}) }
    : {
        "User-Agent": stream.userAgent,
        Origin: "https://www.youtube.com",
        Referer: "https://www.youtube.com/"
      };
}

/** Honest quality label: Lossless only for a real Muzo FLAC stream. */
function streamQualityFor(stream: ResolvedYouTubeAudio) {
  const bitrateKbps = stream.bitrate && stream.bitrate > 0 ? Math.round(stream.bitrate / 1000) : null;
  return {
    label: stream.isLossless ? "Lossless" as const
      : bitrateKbps !== null && bitrateKbps >= 256 ? "HD" as const
      : bitrateKbps !== null ? "Standard" as const : "Unknown" as const,
    bitrateKbps: stream.isLossless ? null : bitrateKbps,
    // Keep the full MIME type incl. codecs="..." so the badge can tell
    // AAC (mp4a) from Opus/Vorbis instead of guessing from container.
    codec: stream.mimeType?.trim() || null,
    note: stream.fallbackNote,
    bitDepth: stream.bitDepth,
    sampleRateHz: stream.sampleRateHz
  };
}

/** Current Audio Lab settings, read imperatively so EQ drags do not change playTrack's identity. */
function nativeLabConfig() {
  const prefs = usePreferencesStore.getState();
  return {
    enabled: prefs.equalizerEnabled,
    equalizerDb: [
      prefs.equalizerBands[0] ?? 0,
      prefs.equalizerBands[1] ?? 0,
      prefs.equalizerBands[2] ?? 0,
      prefs.equalizerBands[3] ?? 0,
      prefs.equalizerBands[4] ?? 0
    ] as [number, number, number, number, number],
    preampDb: prefs.preampDb,
    limiterEnabled: prefs.limiterEnabled,
    reverbPreset: prefs.reverbPreset,
    spatialBalance: prefs.spatialBalance,
    spatialAudioEnabled: prefs.spatialAudioEnabled
  };
}

function makeImpulseResponse(context: AudioContext, preset: Exclude<ReverbPreset, "off">) {
  const settings = {
    room: { seconds: 0.42, decay: 3.8, level: 0.65 },
    studio: { seconds: 0.72, decay: 3.1, level: 0.72 },
    hall: { seconds: 1.65, decay: 2.2, level: 0.8 }
  }[preset];
  const length = Math.max(1, Math.floor(context.sampleRate * settings.seconds));
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const samples = impulse.getChannelData(channel);
    for (let index = 0; index < length; index += 1) {
      const progress = index / length;
      samples[index] = (Math.random() * 2 - 1) * Math.pow(1 - progress, settings.decay) * (progress < 0.08 ? 1.12 : 1) * settings.level;
    }
  }
  return impulse;
}
function AudioStatusBridge({ onStatus, sourceInstance, trackId }: {
  onStatus: (position: number, duration: number, state: string, sourceInstance: number, trackId: string) => void;
  sourceInstance: number;
  trackId: string;
}) {
  const status = useAudioTagContext();
  useEffect(() => onStatus(status.currentTime, status.duration, status.playbackState, sourceInstance, trackId),
    [status.currentTime, status.duration, status.playbackState, sourceInstance, trackId, onStatus]);
  return null;
}

export function AudioPlayerProvider({ children }: PropsWithChildren) {
  const player = useAudioPlayer(null, { updateInterval: 500 });
  const status = useAudioPlayerStatus(player);
  const [localSource, setLocalSource] = useState<{ uri: string; instance: number; headers?: Record<string, string> } | null>(null);
  const localSourceSequence = useRef(0);
  const pendingResumePositionRef = useRef<number | null>(null);
  const playbackRequestSequence = useRef(0);
  const androidAutoSessionActive = useRef(false);
  const handledFinishedState = useRef(false);
  const fetchingAutoplayQueue = useRef(false);
  // Next / track-end advance that arrived while an autoplay refill was in
  // flight and the queue was already exhausted: run it when the refill
  // lands instead of swallowing it (stall at queue end). Dropped if the
  // user explicitly selects another track meanwhile.
  const pendingAdvance = useRef<{ manual: boolean; explicitSelectionCount: number } | null>(null);
  const explicitSelectionCount = useRef(0);
  // Bounded crossfade-preload failures: max 2 attempts per (from,to),
  // >=10s apart, instead of re-extracting on every 250ms status tick.
  const crossfadePreloadFailure = useRef<CrossfadePreloadFailure | null>(null);
  const automaticRecovery = useRef<RecoveryWindow>(emptyRecoveryWindow());
  // Seek tapped while a stream is still resolving; consumed as the start
  // position when a source loads instead of being silently dropped.
  const pendingSeek = useRef<PendingSeek | null>(null);
  const earlyEndRecovery = useRef<{ trackId: string | null; attempts: number }>({ trackId: null, attempts: 0 });
  const audioRef = useRef<AudioTagHandle>(null);
  const nativePlaybackActive = useRef(false);
  const nativeEndedHandled = useRef(false);
  const preloadedNativeNextTrack = useRef<{ track: MusicTrack; fromTrackId: string; requestId: number; ready: boolean; starting: boolean; streamDurationSeconds?: number; streamQuality?: ReturnType<typeof streamQualityFor>; automixPlan?: TransitionPlan | null; automixPlanIncomingBpm?: number | null; automixPlanOutgoingBpm?: number | null; automixPlanning?: boolean; startAttempts?: number } | null>(null);
  const latestNativeBpm = useRef<{ outgoing: number | null; incoming: number | null; outgoingEnergy: number | null; incomingEnergy: number | null; incomingTrackId: string | null }>({ outgoing: null, incoming: null, outgoingEnergy: null, incomingEnergy: null, incomingTrackId: null });
  // Tap-to-sound instrumentation: set at playTrack, logged (dev) when the
  // native deck first reports isPlaying for that track.
  const tapToSoundRef = useRef<{ trackId: string; startedAt: number } | null>(null);
  const notificationPermissionRequested = useRef(false);
  const crossfadeTriggeredForTrack = useRef<string | null>(null);
  // Shuffle "next" is rolled once and cached until the track, queue or
  // shuffle setting invalidates it; re-rolling on every 250ms native status
  // event churned crossfade preloads (each prepare buffers a whole song).
  const cachedNextTrackId = useRef<string | null>(null);
  // Ids actually played, most recent last: shuffle Previous returns the real
  // previous track and shuffle Next avoids repeats until the cycle ends.
  const playbackHistory = useRef<string[]>([]);
  // Tracks stepped back from via Previous; Next returns to them first
  // (browser-style forward stack) instead of rolling a new shuffle pick.
  const forwardHistory = useRef<string[]>([]);
  // Whether a playable source is loaded for the current track. A pause
  // during stream resolution leaves intent off with nothing loaded, so the
  // next Play must re-resolve instead of resuming a dead element.
  const sourceReady = useRef(false);
  // The stream's own duration (not the catalogue's, which can be wrong),
  // used to tell a truncated stream from a mislabelled catalogue duration.
  const streamDuration = useRef<{ trackId: string; seconds: number } | null>(null);
  // When JS last changed playback intent. Native snapshots emitted before
  // that change reached the player must not reconcile intent straight back.
  const lastIntentChangeAt = useRef(0);
  // Generation guards for superseded native loads: which request last
  // issued a load / activated the native route, so a stale continuation
  // can silence its own armed deck without pausing a newer track.
  const lastNativeLoadRequest = useRef(0);
  const nativeActivationRequest = useRef(0);
  // Track id currently playing through the element fallback after the
  // native route failed/was unavailable: RNAA owns its media card then.
  const elementFallbackTrackId = useRef<string | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const impulseCacheRef = useRef<Map<Exclude<ReverbPreset, "off">, ReturnType<AudioContext["createBuffer"]>>>(new Map());
  const graphRef = useRef<AudioGraph | null>(null);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startupTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setIntent = useCallback((intent: boolean) => {
    lastIntentChangeAt.current = Date.now();
    usePlayerStore.getState().setPlaybackIntent(intent);
  }, []);

  /**
   * The RNAA notification is only for the element fallback route. While
   * the native Media3 session owns playback (or is about to, for an
   * external/Auto track still resolving), showing it too creates a second
   * competing media session/notification with its own transport state.
   */
  const rnaaNotificationAllowed = useCallback(() => {
    const track = usePlayerStore.getState().currentTrack;
    return shouldShowRnaaNotification({
      nativeEngineAvailable: useNativeExternalPlayback,
      nativePlaybackActive: nativePlaybackActive.current,
      nativeRouteTrack: (isExternalTrack(track) ||
        (androidAutoSessionActive.current && isLocalTrack(track))) &&
        elementFallbackTrackId.current !== track?.id
    });
  }, []);
  const hideRnaaNotification = useCallback(() => {
    ignoreRejection(PlaybackNotificationManager.hide());
  }, []);

  /**
   * Discard any prepared/starting crossfade. The native cancel restores the
   * outgoing player's volume to 1 and releases the incoming player, so it is
   * safe (and necessary) even mid-fade when the next track is removed from
   * the queue, the queue is cleared, or playback intent is withdrawn.
   */
  const cancelCrossfadePreload = useCallback(() => {
    const hadPreload = preloadedNativeNextTrack.current !== null || crossfadeTriggeredForTrack.current !== null;
    preloadedNativeNextTrack.current = null;
    crossfadeTriggeredForTrack.current = null;
    usePlayerStore.getState().setDisplayTrack(null);
    if (hadPreload) ignoreRejection(cancelNativeAudioCrossfade());
  }, []);

  /**
   * The next track, rolled once and cached. Status ticks, preload checks and
   * a manual Next all see the same choice until it is invalidated.
   */
  // Always the TRUE next track (local tracks included). Crossfade used to
  // ask for the next *external* track, scanning past locals and poisoning
  // the shared cached-next so manual Next/shuffle skipped them too; now
  // crossfade simply does not happen when the true next is local
  // (crossfadeNextSelection at the call site).
  const chosenNext = useCallback((state: PlayerStoreState, manual: boolean) => {
    const playable = isPlayable;
    while (forwardHistory.current.length > 0) {
      const forwardId = forwardHistory.current[forwardHistory.current.length - 1];
      const forwardIndex = state.queue.findIndex((track) => track.id === forwardId);
      if (forwardId === state.currentTrack?.id || forwardIndex < 0) {
        forwardHistory.current.pop();
        continue;
      }
      if (!playable(state.queue[forwardIndex])) {
        forwardHistory.current.pop();
        continue;
      }
      cachedNextTrackId.current = forwardId;
      return { track: state.queue[forwardIndex], index: forwardIndex };
    }
    if (isCachedNextValid({
      cachedTrackId: cachedNextTrackId.current,
      queue: state.queue,
      currentIndex: state.currentQueueIndex,
      currentTrackId: state.currentTrack?.id,
      isShuffled: state.isShuffled,
      repeatMode: state.repeatMode,
      isPlayable: playable
    })) {
      const index = state.queue.findIndex((track) => track.id === cachedNextTrackId.current);
      return { track: state.queue[index], index };
    }
    cachedNextTrackId.current = null;
    const selection = resolveNextTrack({
      queue: state.queue,
      currentIndex: state.currentQueueIndex,
      isShuffled: state.isShuffled,
      repeatMode: state.repeatMode,
      manual,
      historyIds: playbackHistory.current,
      isPlayable: playable
    });
    if (!selection) return null;
    if (selection.resetHistory) playbackHistory.current = [];
    if (selection.track.id !== state.currentTrack?.id) cachedNextTrackId.current = selection.track.id;
    return { track: selection.track, index: selection.index };
  }, []);

  /** Drop the cached next / prepared crossfade if queue edits made it stale. */
  const invalidateStaleNext = useCallback((state: PlayerStoreState = usePlayerStore.getState()) => {
    if (cachedNextTrackId.current && !isCachedNextValid({
      cachedTrackId: cachedNextTrackId.current,
      queue: state.queue,
      currentIndex: state.currentQueueIndex,
      currentTrackId: state.currentTrack?.id,
      isShuffled: state.isShuffled,
      repeatMode: state.repeatMode,
      isPlayable
    })) {
      cachedNextTrackId.current = null;
    }
    const preload = preloadedNativeNextTrack.current;
    if (!preload) return;
    const stillValid =
      (usePreferencesStore.getState().autoCrossfadeEnabled || usePreferencesStore.getState().automixEnabled) &&
      state.playbackIntent &&
      state.sleepTimerMinutes !== -1 &&
      state.repeatMode !== "one" &&
      preload.fromTrackId === state.currentTrack?.id &&
      preload.track.id !== state.currentTrack?.id &&
      state.queue.some((track) => track.id === preload.track.id) &&
      (!cachedNextTrackId.current || preload.track.id === cachedNextTrackId.current) &&
      (forwardHistory.current[forwardHistory.current.length - 1] === preload.track.id ||
        isCachedNextValid({
          cachedTrackId: preload.track.id,
          queue: state.queue,
          currentIndex: state.currentQueueIndex,
          currentTrackId: state.currentTrack?.id,
          isShuffled: state.isShuffled,
          repeatMode: state.repeatMode,
          isPlayable
        }));
    if (!stillValid) cancelCrossfadePreload();
  }, [cancelCrossfadePreload]);

  // Queue edits, shuffle/repeat/sleep changes and withdrawn intent must
  // cancel a prepared or in-flight crossfade immediately, not on the next
  // native status tick (which may never come while paused).
  useEffect(() => usePlayerStore.subscribe((state, previous) => {
    if (state.isShuffled !== previous.isShuffled) {
      cachedNextTrackId.current = null;
      forwardHistory.current = [];
      if (state.isShuffled) playbackHistory.current = [];
    }
    if (
      state.queue !== previous.queue ||
      state.currentTrack?.id !== previous.currentTrack?.id ||
      state.currentQueueIndex !== previous.currentQueueIndex ||
      state.isShuffled !== previous.isShuffled ||
      state.repeatMode !== previous.repeatMode ||
      state.sleepTimerMinutes !== previous.sleepTimerMinutes ||
      state.playbackIntent !== previous.playbackIntent
    ) {
      invalidateStaleNext(state);
    }
  }), [invalidateStaleNext]);

  const ensureAudioContext = useCallback(() => {
    if (!audioContextRef.current) audioContextRef.current = new AudioContext({ latencyHint: "playback" });
    return audioContextRef.current;
  }, []);

  const setPlaybackStatus = usePlayerStore((state) => state.setPlaybackStatus);
  const setPlaybackError = usePlayerStore((state) => state.setPlaybackError);
  const setPlaybackRateState = usePlayerStore((state) => state.setPlaybackRate);
  const setSleepTimerMinutesState = usePlayerStore((state) => state.setSleepTimerMinutes);
  const toggleShuffleState = usePlayerStore((state) => state.toggleShuffle);
  const cycleRepeatState = usePlayerStore((state) => state.cycleRepeat);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const storeIsBuffering = usePlayerStore((state) => state.isBuffering);
  const playbackRate = usePlayerStore((state) => state.playbackRate);
  const volume = usePlayerStore((state) => state.volume);
  const spatialBalance = usePreferencesStore((state) => state.spatialBalance);
  const reverbPreset = usePreferencesStore((state) => state.reverbPreset);
  const equalizerEnabled = usePreferencesStore((state) => state.equalizerEnabled);
  const equalizerBands = usePreferencesStore((state) => state.equalizerBands);
  const autoCrossfadeEnabled = usePreferencesStore((state) => state.autoCrossfadeEnabled);
  const automixEnabled = usePreferencesStore((state) => state.automixEnabled);
  const preampDb = usePreferencesStore((state) => state.preampDb);
  const limiterEnabled = usePreferencesStore((state) => state.limiterEnabled);
  const spatialAudioEnabled = usePreferencesStore((state) => state.spatialAudioEnabled);

  const bypassEffectsGraph = useCallback(() => {
    const graph = graphRef.current;
    const context = audioContextRef.current;
    if (!graph || !context) return;
    // Disconnect nodes independently so one native failure cannot prevent the
    // direct source-to-output fallback from being attempted.
    try { graph.source.disconnect(); } catch { /* Continue to the direct route. */ }
    try { graph.source.connect(context.destination); } catch { /* Native engine may already be unavailable. */ }
    try { graph.panner.disconnect(); } catch { /* Best-effort cleanup. */ }
    try { graph.convolver.disconnect(); } catch { /* Best-effort cleanup. */ }
    try { graph.dry.disconnect(); } catch { /* Best-effort cleanup. */ }
    try { graph.wet.disconnect(); } catch { /* Best-effort cleanup. */ }
    graph.filters.forEach((filter) => {
      try { filter.disconnect(); } catch { /* Best-effort cleanup. */ }
    });
    graphRef.current = null;
  }, []);

  const applyEffects = useCallback((balance: number, preset: ReverbPreset) => {
    const graph = graphRef.current;
    const context = audioContextRef.current;
    if (!graph || !context) return;
    try {
      graph.panner.pan.setValueAtTime(Math.max(-1, Math.min(1, balance)), context.currentTime);
      if (preset === "off") {
        graph.convolver.buffer = null;
        impulseCacheRef.current.clear();
        graph.wet.gain.setValueAtTime(0, context.currentTime);
        graph.dry.gain.setValueAtTime(1, context.currentTime);
      } else {
        let impulse = impulseCacheRef.current.get(preset);
        if (!impulse) {
          // Keep only the active reverb impulse. Caching every preset retains
          // multiple stereo Float32 buffers for the lifetime of the player.
          impulseCacheRef.current.clear();
          impulse = makeImpulseResponse(context, preset);
          impulseCacheRef.current.set(preset, impulse);
        }
        graph.convolver.buffer = impulse;
        const wetLevel = preset === "room" ? 0.16 : preset === "studio" ? 0.22 : 0.34;
        graph.wet.gain.setValueAtTime(wetLevel, context.currentTime);
        graph.dry.gain.setValueAtTime(1 - wetLevel * 0.35, context.currentTime);
      }
      if (context.state !== "running") void context.resume().catch(() => undefined);
    } catch {
      // A failed parameter update must not disconnect the live media source.
      // Keep transport running; the last successfully applied effect values remain active.
    }
  }, []);

  useEffect(() => {
    // Measured BPM/energy catalogue for Automix/Autoplay planning.
    ignoreRejection(loadTrackAudioFeatures());
  }, []);

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" })
      .catch((error: unknown) => setPlaybackError(error instanceof Error ? error.message : "Could not configure audio playback."));
  }, [setPlaybackError]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;
      const latest = usePlayerStore.getState();
      // Intent, not the lagging isPlaying flag: never resurrect an explicit
      // pause, but do resume buffering playback the user still wants.
      if (!latest.playbackIntent || (!isExternalTrack(latest.currentTrack) && !isLocalTrack(latest.currentTrack))) return;

      if (nativePlaybackActive.current) {
        ignoreRejection(playNativeAudio());
        return;
      }

      // Android may leave the custom AudioContext suspended after another app
      // takes foreground. Resume only when the store still considers playback
      // active, so returning to the app never overrides an intentional pause.
      ignoreRejection(audioContextRef.current?.resume().then(() => {
        const current = usePlayerStore.getState();
        if (current.playbackIntent && current.currentTrack?.id === latest.currentTrack?.id) {
          ignoreRejection(audioRef.current?.play());
        }
      }));
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (isLocalTrack(currentTrack) || isExternalTrack(currentTrack)) return;
    setPlaybackStatus({
      isPlaying: status.playing, isBuffering: status.isBuffering,
      playbackPosition: status.currentTime, playbackDuration: status.duration,
      playbackError: status.error ?? null
    });
    if (currentTrack) useListeningStatsStore.getState().recordProgress(currentTrack, status.currentTime, status.playing);
  }, [status.playing, status.isBuffering, status.currentTime, status.duration, status.error, setPlaybackStatus, currentTrack?.id]);

  const applyEqualizer = useCallback((enabled: boolean, bands: number[]) => {
    const graph = graphRef.current;
    const context = audioContextRef.current;
    if (!graph || !context) return;
    try {
      graph.filters.forEach((filter, index) => {
        filter.gain.setValueAtTime(enabled ? (bands[index] ?? 0) : 0, context.currentTime);
      });
      if (context.state !== "running") void context.resume().catch(() => undefined);
    } catch {
      // Never tear down the active playback graph because a slider update failed.
    }
  }, []);

  useEffect(() => applyEffects(spatialBalance, reverbPreset), [spatialBalance, reverbPreset, applyEffects]);
  useEffect(() => {
    if (autoCrossfadeEnabled || automixEnabled) return;
    cachedNextTrackId.current = null;
    cancelCrossfadePreload();
  }, [autoCrossfadeEnabled, automixEnabled, cancelCrossfadePreload]);

  useEffect(() => applyEqualizer(equalizerEnabled, equalizerBands), [equalizerEnabled, equalizerBands, applyEqualizer]);

  // Coalesce DSP updates: a slider drag fires 60-120 store changes/sec and
  // forwarding each across the bridge flooded the Android main thread during
  // playback (Audio Lab crash reports). Latest value wins, max ~12/sec.
  const nativeLabCallRef = useRef<ReturnType<typeof createCoalescedCall<ReturnType<typeof nativeLabConfig>>> | null>(null);
  if (!nativeLabCallRef.current) {
    nativeLabCallRef.current = createCoalescedCall<ReturnType<typeof nativeLabConfig>>((config) => {
      if (!nativePlaybackActive.current) return;
      void setNativeAudioLab(config).catch(() => undefined);
    }, 80);
  }
  useEffect(() => {
    if (!nativePlaybackActive.current) return;
    nativeLabCallRef.current?.push(nativeLabConfig());
  }, [equalizerEnabled, equalizerBands, preampDb, limiterEnabled, reverbPreset, spatialBalance, spatialAudioEnabled]);
  useEffect(() => () => nativeLabCallRef.current?.cancel(), []);

  useEffect(() => () => {
    if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current);
    if (startupTimeoutRef.current) clearTimeout(startupTimeoutRef.current);
    const graph = graphRef.current;
    if (graph) {
      try { graph.source.disconnect(); } catch { /* Best-effort native cleanup. */ }
      try { graph.panner.disconnect(); } catch { /* Best-effort native cleanup. */ }
      try { graph.convolver.disconnect(); } catch { /* Best-effort native cleanup. */ }
      try { graph.dry.disconnect(); } catch { /* Best-effort native cleanup. */ }
      try { graph.wet.disconnect(); } catch { /* Best-effort native cleanup. */ }
      graph.filters.forEach((filter) => {
        try { filter.disconnect(); } catch { /* Best-effort native cleanup. */ }
      });
      graphRef.current = null;
    }
    impulseCacheRef.current.clear();
    if (nativePlaybackActive.current) void pauseNativeAudio().catch(() => undefined);
    void audioContextRef.current?.close().catch(() => undefined);
  }, []);

  const onLocalAudioLoad = useCallback((sourceInstance: number, trackId: string) => {
    const context = audioContextRef.current;
    const element = audioRef.current;
    const latestTrack = usePlayerStore.getState().currentTrack;
    if (sourceInstance !== localSourceSequence.current || latestTrack?.id !== trackId) return;
    // Stored volume applies to the element route too (it used to be
    // native-only and dropped entirely when native was not active).
    try { element?.setVolume(usePlayerStore.getState().volume); } catch { /* volume prop also set */ }
    if (!context || !element || graphRef.current) return;

    let source: MediaElementAudioSourceNode | null = null;
    const partialNodes: Array<{ disconnect: () => void }> = [];
    const resumePosition = pendingResumePositionRef.current;
    pendingResumePositionRef.current = null;
    const isCurrentSource = () =>
      sourceInstance === localSourceSequence.current &&
      usePlayerStore.getState().currentTrack?.id === trackId;
    // Keep remote YouTube streams on the Audio element direct-output path.
    // The native MediaElementAudioSourceNode DSP route can interrupt streaming
    // on Android, so Audio Lab processing is reserved for imported local files.
    if (isExternalTrack(latestTrack)) {
      try {
        if (resumePosition !== null && Number.isFinite(resumePosition) && resumePosition > 0) {
          element.seekToTime(resumePosition);
        }
        sourceReady.current = true;
        // A pause tapped while the stream was resolving wins over autoplay.
        if (usePlayerStore.getState().playbackIntent) ignoreRejection(element.play());
      } catch (error) {
        setPlaybackError(error instanceof Error ? error.message : "Could not start this audio stream.");
      }
      return;
    }

    const startElement = () => {
      // AudioContext.resume() can settle after the user has selected another
      // track. Never let an old load callback start or seek the new element.
      if (!isCurrentSource()) return;
      if (resumePosition !== null && Number.isFinite(resumePosition) && resumePosition > 0) element.seekToTime(resumePosition);
      if (!isCurrentSource()) return;
      sourceReady.current = true;
      if (usePlayerStore.getState().playbackIntent) ignoreRejection(element.play());
    };
    const startWithoutEffects = (cause: unknown) => {
      // A partially-created graph must never strand the media element without
      // an output route. Disconnect partial nodes and route its source directly.
      partialNodes.reverse().forEach((node) => {
        try { node.disconnect(); } catch { /* Best-effort native cleanup. */ }
      });
      if (source) {
        try { source.disconnect(); } catch { /* Reconnect below regardless. */ }
        try { source.connect(context.destination); } catch { /* Report only if playback also fails. */ }
      }
      void context.resume().catch(() => undefined).then(() => {
        if (!isCurrentSource()) return;
        try {
          startElement();
        } catch (playError) {
          setPlaybackError(
            playError instanceof Error
              ? playError.message
              : cause instanceof Error
                ? cause.message
                : "Could not start this audio stream."
          );
        }
      });
    };

    try {
      source = context.createMediaElementSource(element);
      const panner = context.createStereoPanner();
      partialNodes.push(panner);
      const convolver = context.createConvolver();
      partialNodes.push(convolver);
      const dry = context.createGain();
      partialNodes.push(dry);
      const wet = context.createGain();
      partialNodes.push(wet);
      const frequencies = [60, 250, 1000, 4000, 12000];
      const filters = frequencies.map((frequency, index) => {
        const filter = context.createBiquadFilter();
        partialNodes.push(filter);
        filter.type = index === 0 ? "lowshelf" : index === frequencies.length - 1 ? "highshelf" : "peaking";
        filter.frequency.setValueAtTime(frequency, context.currentTime);
        filter.Q.setValueAtTime(1, context.currentTime);
        filter.gain.setValueAtTime(0, context.currentTime);
        return filter;
      });
      let previous: MediaElementAudioSourceNode | ReturnType<AudioContext["createBiquadFilter"]> = source;
      filters.forEach((filter) => { previous.connect(filter); previous = filter; });
      previous.connect(panner);
      panner.connect(dry);
      dry.connect(context.destination);
      panner.connect(convolver);
      convolver.connect(wet);
      wet.connect(context.destination);
      graphRef.current = { source, panner, convolver, dry, wet, filters };
      applyEffects(usePreferencesStore.getState().spatialBalance, usePreferencesStore.getState().reverbPreset);
      applyEqualizer(usePreferencesStore.getState().equalizerEnabled, usePreferencesStore.getState().equalizerBands);
      void context.resume().then(() => {
        if (!isCurrentSource()) return;
        if (context.state !== "running") bypassEffectsGraph();
        startElement();
      }).catch((error: unknown) => {
        if (!isCurrentSource()) return;
        bypassEffectsGraph();
        try {
          startElement();
        } catch (playError) {
          setPlaybackError(playError instanceof Error ? playError.message :
            error instanceof Error ? error.message : "Could not start this audio stream.");
        }
      });
    } catch (error) {
      startWithoutEffects(error);
    }
  }, [applyEffects, applyEqualizer, bypassEffectsGraph, setPlaybackError]);

  const onLocalAudioStatus = useCallback((position: number, duration: number, playbackState: string, sourceInstance: number, trackId: string) => {
    const latestTrack = usePlayerStore.getState().currentTrack;
    // Ignore late status events from an audio element that has already been replaced.
    if (sourceInstance !== localSourceSequence.current || latestTrack?.id !== trackId) return;
    const active = playbackState === "playing";
    if (active) {
      automaticRecovery.current = noteHealthyPlayback(automaticRecovery.current, trackId, Date.now());
    }
    if (active && startupTimeoutRef.current) {
      clearTimeout(startupTimeoutRef.current);
      startupTimeoutRef.current = null;
    }
    const previousError = usePlayerStore.getState().playbackError;
    setPlaybackStatus({
      isPlaying: active,
      isBuffering: playbackState === "buffering",
      playbackPosition: Math.max(0, Number.isFinite(position) ? position : 0),
      playbackDuration: Math.max(0, Number.isFinite(duration) ? duration : 0),
      // A paused/metadata status event must not erase a real playback failure.
      playbackError: active ? null : previousError
    });
    const track = usePlayerStore.getState().currentTrack;
    if (track && Number.isFinite(duration) && duration > 0) {
      streamDuration.current = { trackId: track.id, seconds: duration };
    }
    if (track) useListeningStatsStore.getState().recordProgress(track, position, active);
    if (track && rnaaNotificationAllowed()) {
      void PlaybackNotificationManager.show({
        state: active ? "playing" : "paused",
        elapsedTime: Math.max(0, position || 0),
        duration: Math.max(0, duration || 0)
      }).catch(() => undefined);
    }
  }, [rnaaNotificationAllowed, setPlaybackStatus]);

  const disconnectGraph = useCallback(() => {
    const graph = graphRef.current;
    if (!graph) return;
    try { graph.source.disconnect(); } catch { /* Best-effort native cleanup. */ }
    try { graph.panner.disconnect(); } catch { /* Best-effort native cleanup. */ }
    try { graph.convolver.disconnect(); } catch { /* Best-effort native cleanup. */ }
    try { graph.dry.disconnect(); } catch { /* Best-effort native cleanup. */ }
    try { graph.wet.disconnect(); } catch { /* Best-effort native cleanup. */ }
    graph.filters.forEach((filter) => {
      try { filter.disconnect(); } catch { /* Best-effort native cleanup. */ }
    });
    graphRef.current = null;
  }, []);

  const playTrack = useCallback(async (track: MusicTrack, nextQueue?: MusicTrack[], queueIndex?: number, resumePosition?: number, forceStreamRefresh = false, androidAutoRequest = false, preferAlternateSource = false, preserveIntent = false) => {
    if (androidAutoRequest) androidAutoSessionActive.current = true;
    pendingSeek.current = null;
    pendingResumePositionRef.current = Number.isFinite(resumePosition) && resumePosition !== undefined && resumePosition > 0 ? resumePosition : null;
    if (!isExternalTrack(track) && !isLocalTrack(track)) throw new Error("This track has no supported playback source.");
    tapToSoundRef.current = { trackId: track.id, startedAt: Date.now() };
    const requestId = ++playbackRequestSequence.current;
    const isCurrentRequest = () => requestId === playbackRequestSequence.current && usePlayerStore.getState().currentTrack?.id === track.id;
    cancelCrossfadePreload();
    cachedNextTrackId.current = null;
    elementFallbackTrackId.current = null;
    sourceReady.current = false;
    streamDuration.current = null;
    // Invalidate any pending load/resume callbacks from the previous source
    // immediately, including when replaying the same track ID.
    localSourceSequence.current += 1;
    if (startupTimeoutRef.current) {
      clearTimeout(startupTimeoutRef.current);
      startupTimeoutRef.current = null;
    }
    const intentBefore = usePlayerStore.getState().playbackIntent;
    const queue = nextQueue?.length ? nextQueue : [track];
    if (isLocalTrack(usePlayerStore.getState().currentTrack) || isExternalTrack(usePlayerStore.getState().currentTrack)) audioRef.current?.pause();
    nativePlaybackActive.current = false;
    nativeEndedHandled.current = false;
    if (useNativeExternalPlayback) {
      // Always silence the native deck, not only when the active flag was
      // set: a superseded load may have armed it (playWhenReady) without
      // ever setting the flag, and it would burst audibly under the new
      // selection while its stream resolves.
      void pauseNativeAudio().catch(() => undefined);
    }
    // Stop the previous stream immediately; don't let it play underneath a new selection.
    player.pause();
    disconnectGraph();
    usePlayerStore.getState().setTrack(track, queue, queueIndex);
    // setTrack forces intent on (tap = play). Queue navigation (Next /
    // Previous / automatic advance) preserves intent instead: skipping
    // while paused must stay paused on the new track.
    if (!trackChangeIntent({ preserveIntent, intentBefore })) {
      setIntent(false);
      usePlayerStore.getState().setPlaybackStatus({
        isPlaying: false, isBuffering: false, playbackPosition: 0,
        playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: null
      });
    }
    useLibraryStore.getState().addRecentTrack(track);
    useListeningStatsStore.getState().beginTrack();

    // Android 13+ media controls need POST_NOTIFICATIONS granted at
    // runtime; it was declared but never requested, so the media card
    // could not show. Fire-and-forget on first play — never block audio.
    if (Platform.OS === "android" && !notificationPermissionRequested.current) {
      notificationPermissionRequested.current = true;
      void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
        .catch(() => undefined);
    }

    if (isExternalTrack(track)) {
      if (!usePlayerStore.getState().playbackIntent) {
        // Paused queue navigation: land on the track paused without
        // extracting a stream nobody asked to hear yet. Play re-resolves
        // (sourceReady stays false, so toggle takes the retry path).
        setLocalSource(null);
        usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: 0, playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: null });
        return;
      }
      setLocalSource(null);
      usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: true, playbackPosition: 0, playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: null });
      try {
        const stream = await resolveYouTubeMusicAudio(track, forceStreamRefresh, { preferAlternate: preferAlternateSource });
        // Ignore stale resolver results before they can update metadata for a newer selection.
        if (requestId !== playbackRequestSequence.current) return;
        // A seek tapped while resolving wins over the original resume
        // position; it used to be dropped and playback started from 0.
        const seek = consumePendingSeek(pendingSeek.current, track.id, resumePosition);
        pendingSeek.current = seek.pending;
        const startPosition = seek.startSeconds;
        pendingResumePositionRef.current = startPosition > 0 ? startPosition : null;
        streamDuration.current = { trackId: track.id, seconds: stream.durationSeconds };
        if (!usePlayerStore.getState().playbackIntent) {
          // Paused while resolving: stay paused with nothing loaded. The
          // next Play re-resolves (URL cache makes this cheap).
          usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: startPosition, playbackDuration: stream.durationSeconds, playbackError: null });
          return;
        }
        usePlayerStore.getState().setStreamQuality(streamQualityFor(stream));
        const streamHeaders = streamHeadersFor(stream);
        let usingNativePlayback = false;
        if (useNativeExternalPlayback) {
          // A superseded request must silence the deck it armed, unless a
          // newer request has already issued its own load (then the deck
          // belongs to that track and pausing would kill the new song).
          const abandonStaleNativeLoad = () => {
            if (lastNativeLoadRequest.current === requestId) {
              ignoreRejection(pauseNativeAudioIfCurrentTrack(track.id));
            }
            if (nativeActivationRequest.current === requestId) {
              nativePlaybackActive.current = false;
            }
          };
          try {
            lastNativeLoadRequest.current = requestId;
            await loadNativeAudioTrack({
              id: track.id,
              uri: stream.url,
              title: track.title,
              artist: track.artist,
              ...(track.artwork ? { artworkUri: track.artwork } : {}),
              mimeType: stream.mimeType,
              headers: streamHeaders,
              durationSeconds: stream.durationSeconds,
              sourceKind: "youtube_music"
              // Intent at load time arms (or not) the deck: a pause during
              // resolution must not burst audibly when the stream is ready.
              // startPosition folds in any seek tapped while resolving.
            }, startPosition, usePlayerStore.getState().playbackIntent);
            if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
            // DSP preferences must never be a prerequisite for starting audio.
            // If the native effect bridge is unavailable on a device/build, keep
            // the decoded stream playable and let the normal fallback handle errors.
            await setNativeAudioLab(nativeLabConfig()).catch(() => undefined);
            if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
            await setNativeAudioPlaybackRate(usePlayerStore.getState().playbackRate).catch(() => undefined);
            if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
            await setNativeAudioVolume(usePlayerStore.getState().volume).catch(() => undefined);
            if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
            nativePlaybackActive.current = true;
            nativeActivationRequest.current = requestId;
            nativeEndedHandled.current = false;
            usePlayerStore.getState().setPlaybackStatus({
              isPlaying: false,
              isBuffering: true,
              playbackPosition: startPosition,
              playbackDuration: stream.durationSeconds,
              playbackError: null
            });
            if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
            sourceReady.current = true;
            if (usePlayerStore.getState().playbackIntent) {
              await playNativeAudio();
            } else {
              // Explicit pause during load wins over the armed deck.
              await pauseNativeAudio().catch(() => undefined);
              usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: startPosition, playbackDuration: stream.durationSeconds, playbackError: null });
            }
            if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
            usingNativePlayback = true;
            // Media3 session owns the media card now; drop any RNAA
            // notification left over from an element-route track.
            hideRnaaNotification();
          } catch {
            if (!isCurrentRequest()) return;
            nativePlaybackActive.current = false;
            void pauseNativeAudio().catch(() => undefined);
          }
        }
        if (!usingNativePlayback) {
          // Keep the existing audio-element route as a safe fallback and for iOS.
          // RNAA owns the media card for this track now.
          elementFallbackTrackId.current = track.id;
          ensureAudioContext();
          setLocalSource({
            uri: stream.url,
            headers: streamHeaders,
            instance: ++localSourceSequence.current
          });
        }
        // A native player can accept a stream without ever transitioning to
        // isPlaying (for example, when a device decoder or HTTP source stalls).
        // Give Media3 a bounded startup window, then fall back to the direct
        // Audio element route so a selected song is not left silently paused.
        startupTimeoutRef.current = setTimeout(() => {
          startupTimeoutRef.current = null;
          const latest = usePlayerStore.getState();
          // Only a genuinely stalled start (buffering, intent on, never
          // played) falls back. A pause from the media card inside the
          // startup window is not buffering and intent is reconciled off:
          // switching routes then would resurrect the paused track.
          if (requestId !== playbackRequestSequence.current || latest.currentTrack?.id !== track.id ||
              !shouldStartupFallback({ intentPlaying: latest.playbackIntent, isPlaying: latest.isPlaying, isBuffering: latest.isBuffering })) return;

          if (nativePlaybackActive.current) {
            nativePlaybackActive.current = false;
            nativeEndedHandled.current = false;
            // Element route from here: RNAA owns the media card again.
            elementFallbackTrackId.current = track.id;
            void pauseNativeAudio().catch(() => undefined);
            const resumeAt = Math.max(startPosition, latest.playbackPosition);
            pendingResumePositionRef.current = resumeAt;
            ensureAudioContext();
            latest.setPlaybackStatus({
              isPlaying: false,
              isBuffering: true,
              playbackPosition: resumeAt,
              playbackDuration: stream.durationSeconds,
              playbackError: null
            });
            setLocalSource({
              uri: stream.url,
              headers: streamHeaders,
              instance: ++localSourceSequence.current
            });
            startupTimeoutRef.current = setTimeout(() => {
              startupTimeoutRef.current = null;
              const fallbackState = usePlayerStore.getState();
              if (
                requestId !== playbackRequestSequence.current ||
                fallbackState.currentTrack?.id !== track.id ||
                !shouldStartupFallback({ intentPlaying: fallbackState.playbackIntent, isPlaying: fallbackState.isPlaying, isBuffering: fallbackState.isBuffering })
              ) return;
              audioRef.current?.pause();
              fallbackState.setPlaybackError("Audio stream did not start. The stream may be unavailable or blocked. Tap Play to retry.");
            }, 20_000);
            return;
          }

          audioRef.current?.pause();
          latest.setPlaybackError("Audio stream did not start. The stream may be unavailable or blocked. Tap Play to retry.");
        }, 12_000);
        // Warm the (cached, shuffle-aware) next stream's URL while this song
        // plays; selecting it later reuses the in-memory cache. This only
        // resolves a URL, and data saver skips even that.
        if (usePlayerStore.getState().playbackIntent && !usePreferencesStore.getState().dataSaverEnabled) {
          const next = chosenNext(usePlayerStore.getState(), true);
          if (next && next.track.id !== track.id && isExternalTrack(next.track)) {
            ignoreRejection(resolveYouTubeMusicAudio(next.track));
          }
        }
        // Media3 and the Audio API bridge now own their respective status updates.
        return;
      } catch (error) {
        if (!isCurrentRequest()) return;
        if (!usePlayerStore.getState().playbackIntent) {
          usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: Math.max(resumePosition ?? 0, usePlayerStore.getState().playbackPosition), playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: null });
          return;
        }
        nativePlaybackActive.current = false;
        void pauseNativeAudio().catch(() => undefined);
        if (startupTimeoutRef.current) {
          clearTimeout(startupTimeoutRef.current);
          startupTimeoutRef.current = null;
        }
        if (requestId !== playbackRequestSequence.current) return;
        const errorMessage = error instanceof Error ? error.message : "Could not stream this track.";
        usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: Math.max(0, resumePosition ?? 0), playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: errorMessage });
        setPlaybackError(errorMessage);
        throw error;
      }
    }

    if (isLocalTrack(track)) {
      // Format badge from the file extension only; no bitrate/sample-rate
      // is known for local files, so none is shown.
      usePlayerStore.getState().setStreamQuality({
        label: "Unknown",
        bitrateKbps: null,
        codec: localFileMimeType(track.localUri),
        note: "Local file"
      });
      if (useNativeExternalPlayback && androidAutoSessionActive.current) {
        setLocalSource(null);
        usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: true, playbackPosition: 0, playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: null });
        const abandonStaleNativeLoad = () => {
          if (lastNativeLoadRequest.current === requestId) {
            ignoreRejection(pauseNativeAudioIfCurrentTrack(track.id));
          }
          if (nativeActivationRequest.current === requestId) {
            nativePlaybackActive.current = false;
          }
        };
        try {
          lastNativeLoadRequest.current = requestId;
          await loadNativeAudioTrack({
            id: track.id,
            uri: resolveLocalTrackUri(track),
            title: track.title,
            artist: track.artist,
            ...(track.artwork ? { artworkUri: track.artwork } : {}),
            durationSeconds: Math.max(0, track.durationMs / 1000),
            sourceKind: "local"
          }, resumePosition ?? 0, usePlayerStore.getState().playbackIntent);
          if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
          await setNativeAudioLab(nativeLabConfig()).catch(() => undefined);
          if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
          await setNativeAudioPlaybackRate(usePlayerStore.getState().playbackRate).catch(() => undefined);
          if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
          await setNativeAudioVolume(usePlayerStore.getState().volume).catch(() => undefined);
          // Seek tapped while the local file was loading.
          const localSeek = consumePendingSeek(pendingSeek.current, track.id, undefined);
          pendingSeek.current = localSeek.pending;
          if (localSeek.startSeconds > 0) await seekNativeAudio(localSeek.startSeconds).catch(() => undefined);
          if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
          nativePlaybackActive.current = true;
          nativeActivationRequest.current = requestId;
          nativeEndedHandled.current = false;
          sourceReady.current = true;
          streamDuration.current = { trackId: track.id, seconds: Math.max(0, track.durationMs / 1000) };
          if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
          if (usePlayerStore.getState().playbackIntent) await playNativeAudio();
          else await pauseNativeAudio().catch(() => undefined);
          if (!isCurrentRequest()) { abandonStaleNativeLoad(); return; }
          hideRnaaNotification();
          return;
        } catch (error) {
          if (!isCurrentRequest()) return;
          nativePlaybackActive.current = false;
          const message = error instanceof Error ? error.message : "Could not play this local track in Android Auto.";
          usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: Math.max(0, resumePosition ?? 0), playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: message });
          setPlaybackError(message);
          throw error;
        }
      }
      player.pause();
      ensureAudioContext();
      setLocalSource({ uri: resolveLocalTrackUri(track), instance: ++localSourceSequence.current });
      usePlayerStore.getState().setPlaybackStatus({ isPlaying: false, isBuffering: true, playbackPosition: 0, playbackDuration: Math.max(0, track.durationMs / 1000), playbackError: null });
      return;
    }

    throw new Error("This track has no supported playback source.");
    // EQ/rate/lab preferences are read imperatively (nativeLabConfig /
    // getState) so dragging a slider never changes playTrack's identity and
    // therefore never re-syncs the Android Auto catalog.
  }, [cancelCrossfadePreload, chosenNext, disconnectGraph, ensureAudioContext, hideRnaaNotification, player, setIntent, setPlaybackError]);

  const playTrackSafely = useCallback(async (track: MusicTrack, queue: MusicTrack[], queueIndex?: number, resumePosition?: number, forceStreamRefresh = false, androidAutoRequest = false, preferAlternateSource = false, preserveIntent = false) => {
    try { await playTrack(track, queue, queueIndex, resumePosition, forceStreamRefresh, androidAutoRequest, preferAlternateSource, preserveIntent); }
    catch (error) { setPlaybackError(error instanceof Error ? error.message : "Unable to open this track."); }
  }, [playTrack, setPlaybackError]);

  const playTrackFromApp = useCallback((track: MusicTrack, queue?: MusicTrack[], queueIndex?: number) => {
    explicitSelectionCount.current += 1;
    pendingAdvance.current = null;
    androidAutoSessionActive.current = false;
    const previousId = usePlayerStore.getState().currentTrack?.id;
    if (previousId && previousId !== track.id) {
      playbackHistory.current = pushPlaybackHistory(playbackHistory.current, previousId);
    }
    forwardHistory.current = [];
    return playTrack(track, queue, queueIndex);
  }, [playTrack]);

  useEffect(() => {
    const track = currentTrack;
    if (!status.error || !isExternalTrack(track) || status.isBuffering || storeIsBuffering) return;
    if (!usePlayerStore.getState().playbackIntent) return;

    // Two bounded strategies per recovery window, then stop (no infinite
    // loop): first a forced fresh resolve of the same source (dead/403
    // URL), then a verified alternate upload — retrying the same
    // blocked/age-restricted source again is what left 505/18+ tracks
    // stuck on a source error. The budget only refills after ~30s of
    // sustained playback (or a long quiet window), so a stream that
    // plays 1s and errors cannot loop recovery forever.
    const spent = spendRecoveryAttempt(automaticRecovery.current, track.id, Date.now());
    if (!spent) return;
    automaticRecovery.current = spent.window;
    const preferAlternate = spent.attempt >= 2;
    if (preferAlternate) markStreamSourceFailed(extractYouTubeVideoId(track));
    ignoreRejection(playTrackSafely(track, usePlayerStore.getState().queue, usePlayerStore.getState().currentQueueIndex, usePlayerStore.getState().playbackPosition, true, false, preferAlternate));
  }, [status.error, status.isBuffering, storeIsBuffering, currentTrack?.id, playTrackSafely]);

  useEffect(() => {
    if (Platform.OS !== "android" || !isNativeAudioEngineAvailable) return;

    // Catalog sync only on a real catalog change: build (deduped/capped),
    // fingerprint, and skip the native call when nothing catalog-visible
    // changed. Previously the whole library was bridge-serialized and
    // natively JSON-persisted on the main thread ~750ms after every track
    // start (addRecentTrack touches the library store).
    let lastCatalogFingerprint: string | null = null;
    const syncCatalog = () => {
      const library = useLibraryStore.getState();
      const catalog = buildMediaCatalog({
        likedTracks: library.likedTracks,
        recentTracks: library.recentTracks,
        localTracks: library.localTracks,
        playlists: library.playlists,
        isPlayable,
        isLocal: isLocalTrack,
        resolveLocalUri: (track) => isLocalTrack(track) ? resolveLocalTrackUri(track) : "",
        resolveCoverUri: (coverUri) => resolveManagedUri(coverUri, FileSystem.documentDirectory) ?? ""
      });
      const fingerprint = mediaCatalogFingerprint(catalog);
      if (fingerprint === lastCatalogFingerprint) return;
      lastCatalogFingerprint = fingerprint;
      void setNativeAudioLibraryCatalog(catalog).catch(() => {
        // Allow a later change to retry the sync that failed.
        lastCatalogFingerprint = null;
      });
    };

    syncCatalog();
    let catalogTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleCatalogSync = (delayMs: number) => {
      if (catalogTimer) clearTimeout(catalogTimer);
      catalogTimer = setTimeout(() => { catalogTimer = null; syncCatalog(); }, delayMs);
    };
    const unsubscribeLibrary = useLibraryStore.subscribe((state, previous) => {
      const structuralChange =
        state.likedTracks !== previous.likedTracks ||
        state.localTracks !== previous.localTracks ||
        state.playlists !== previous.playlists;
      const recentChange = state.recentTracks !== previous.recentTracks;
      if (!structuralChange && !recentChange) return;
      // Recent-only changes happen on every track start; coalesce them
      // over a longer window (skipping through tracks = one sync, and
      // Android Auto's Recently Played lagging a few seconds is fine).
      // Structural changes (like/import/playlist edit) sync promptly.
      scheduleCatalogSync(structuralChange ? 750 : 10_000);
    });
    const requestSubscription = addNativeAudioMediaItemRequestedListener(({ trackId }) => {
      const library = useLibraryStore.getState();
      const playerState = usePlayerStore.getState();
      const playlist = library.playlists.find((item) => item.tracks.some((track) => track.id === trackId));
      const isAutoPlayable = (track: MusicTrack) => isExternalTrack(track) || isLocalTrack(track);
      const collection = playlist?.tracks ??
        (library.localTracks.some((track) => track.id === trackId) ? library.localTracks :
          library.likedTracks.some((track) => track.id === trackId) ? library.likedTracks :
            library.recentTracks.some((track) => track.id === trackId) ? library.recentTracks : playerState.queue);
      const queue = collection.filter(isAutoPlayable);
      const candidates = [
        ...queue,
        ...library.likedTracks,
        ...library.recentTracks,
        ...library.localTracks,
        ...library.playlists.flatMap((item) => item.tracks)
      ];
      const track = candidates.find((item) => item.id === trackId && isAutoPlayable(item));
      if (!track) {
        // Every non-success path must complete the pending native future;
        // returning silently left Android Auto hanging until its timeout.
        ignoreRejection(failNativeAudioMediaItemRequest(trackId, "This track is no longer in your LumaMusic library."));
        return;
      }
      explicitSelectionCount.current += 1;
      pendingAdvance.current = null;
      const previousId = playerState.currentTrack?.id;
      if (previousId && previousId !== track.id) {
        playbackHistory.current = pushPlaybackHistory(playbackHistory.current, previousId);
      }
      forwardHistory.current = [];
      const selectedQueue = queue.some((item) => item.id === trackId) ? queue : [track];
      const queueIndex = Math.max(0, selectedQueue.findIndex((item) => item.id === trackId));
      void playTrack(track, selectedQueue, queueIndex, undefined, false, true)
        .then(() => completeNativeAudioMediaItemRequest(track.id))
        .catch((error: unknown) => failNativeAudioMediaItemRequest(
          track.id,
          error instanceof Error ? error.message : "LumaMusic could not play this track."
        ))
        .catch(() => undefined);
    });

    return () => {
      if (catalogTimer) clearTimeout(catalogTimer);
      unsubscribeLibrary();
      requestSubscription?.remove();
    };
    // playTrack is identity-stable across EQ/rate drags, so this effect (and
    // its catalog sync) does not re-run while sliders move.
  }, [playTrack]);

  /** Explicit pause: withdraw intent first so no async path can restart playback. */
  const pausePlayback = useCallback(() => {
    const state = usePlayerStore.getState();
    setIntent(false);
    cancelCrossfadePreload();
    if (startupTimeoutRef.current) {
      clearTimeout(startupTimeoutRef.current);
      startupTimeoutRef.current = null;
    }
    state.setPlaybackStatus({
      isPlaying: false,
      isBuffering: false,
      playbackPosition: state.playbackPosition,
      playbackDuration: state.playbackDuration,
      playbackError: state.playbackError
    });
    // Pause the native deck even while a load is still in flight
    // (nativePlaybackActive is only set after load + lab + rate): gating
    // on the flag let pause-during-load miss the armed deck, which then
    // burst audibly when the stream became ready.
    if (useNativeExternalPlayback) ignoreRejection(pauseNativeAudio());
    if (isLocalTrack(state.currentTrack) || isExternalTrack(state.currentTrack)) audioRef.current?.pause();
    else player.pause();
  }, [cancelCrossfadePreload, player, setIntent]);

  /**
   * Manual Play retry. After an error this forces a fresh stream resolve
   * (never the same dead cached URL), resets the spent recovery counters
   * and prefers a verified alternate when the source is marked failed.
   */
  const retryCurrentTrackManually = useCallback((state: PlayerStoreState) => {
    if (!state.currentTrack) return;
    const plan = manualRetryPlan({
      hasError: Boolean(state.playbackError),
      sourceMarkedFailed: isExternalTrack(state.currentTrack)
        ? isStreamSourceFailed(extractYouTubeVideoId(state.currentTrack))
        : false
    });
    if (plan.resetRecoveryCounters) {
      automaticRecovery.current = emptyRecoveryWindow(state.currentTrack.id);
      earlyEndRecovery.current = { trackId: state.currentTrack.id, attempts: 0 };
    }
    ignoreRejection(playTrackSafely(
      state.currentTrack, state.queue, state.currentQueueIndex,
      state.playbackPosition, plan.forceStreamRefresh, false, plan.preferAlternateSource
    ));
  }, [playTrackSafely]);

  /**
   * Play from outside the app UI (media card, lock screen, headset, RNAA
   * notification): intent on, then resume the loaded source or retry.
   * Routing session play through here (instead of the raw ExoPlayer) is
   * what keeps intent, recovery and track-end advance in agreement.
   */
  const playFromExternalControl = useCallback(() => {
    const state = usePlayerStore.getState();
    if (!state.currentTrack) return;
    setIntent(true);
    if (state.playbackError || !sourceReady.current) {
      retryCurrentTrackManually(state);
    } else if (nativePlaybackActive.current) {
      ignoreRejection(playNativeAudio());
    } else if (isLocalTrack(state.currentTrack) || isExternalTrack(state.currentTrack)) {
      ignoreRejection(audioContextRef.current?.resume().then(() => {
        if (usePlayerStore.getState().playbackIntent) ignoreRejection(audioRef.current?.play());
      }));
    } else {
      player.play();
    }
  }, [player, retryCurrentTrackManually, setIntent]);

  const togglePlayback = useCallback(() => {
    const state = usePlayerStore.getState();
    if (!state.currentTrack) return;
    // Key off intent, not isPlaying: buffering playback (isPlaying still
    // false) can be paused, and a double-tap toggles twice.
    const legacySource = !isExternalTrack(state.currentTrack) && !isLocalTrack(state.currentTrack);
    const action = toggleAction({
      intentPlaying: state.playbackIntent,
      hasError: Boolean(state.playbackError),
      sourceReady: legacySource || (sourceReady.current && (nativePlaybackActive.current || Boolean(audioRef.current)))
    });
    if (action === "pause") {
      pausePlayback();
      return;
    }
    setIntent(true);
    if (action === "retry") {
      // Expired streams / a pause during resolution are resolved again
      // instead of trying to resume a dead or never-loaded source. After
      // an error the retry forces a fresh resolve (see manualRetryPlan).
      retryCurrentTrackManually(state);
      return;
    }
    state.setPlaybackStatus({
      isPlaying: true,
      isBuffering: false,
      playbackPosition: state.playbackPosition,
      playbackDuration: state.playbackDuration,
      playbackError: null
    });
    if (nativePlaybackActive.current) {
      ignoreRejection(playNativeAudio());
    } else if (isLocalTrack(state.currentTrack) || isExternalTrack(state.currentTrack)) {
      ignoreRejection(audioContextRef.current?.resume().then(() => {
        if (usePlayerStore.getState().playbackIntent) ignoreRejection(audioRef.current?.play());
      }));
    } else {
      player.play();
    }
  }, [pausePlayback, player, retryCurrentTrackManually, setIntent]);

  const restartCurrentTrack = useCallback(async (state: PlayerStoreState, play: boolean) => {
    // A restart (repeat-one, single-track repeat-all, Previous >3s) is a
    // new listening session: without beginTrack, repeat-one replays never
    // counted as plays and their seconds merged into the first session.
    useListeningStatsStore.getState().beginTrack();
    // Restart the already-loaded source instead of resolving the stream
    // again. Re-resolving at the end of every song can fail or leave
    // repeat-one silent.
    try {
      if (isLocalTrack(state.currentTrack) || isExternalTrack(state.currentTrack)) {
        if (nativePlaybackActive.current) {
          await seekNativeAudio(0);
          if (play && usePlayerStore.getState().playbackIntent) await playNativeAudio();
        } else if (audioRef.current) {
          audioRef.current.seekToTime(0);
          if (play && usePlayerStore.getState().playbackIntent) {
            await audioContextRef.current?.resume().catch(() => undefined);
            if (usePlayerStore.getState().playbackIntent) ignoreRejection(audioRef.current?.play());
          }
        } else if (play && isExternalTrack(state.currentTrack)) {
          await playTrackSafely(state.currentTrack, state.queue, state.currentQueueIndex);
        } else {
          state.setPlaybackStatus({ isPlaying: false, isBuffering: false, playbackPosition: 0, playbackDuration: state.playbackDuration, playbackError: state.playbackError });
        }
        return;
      }
      await player.seekTo(0);
      if (play) player.play();
    } catch {
      // Transport actions must never surface as unhandled rejections.
    }
  }, [playTrackSafely, player]);

  const advanceNext = useCallback(async (manual: boolean) => {
    try {
      const state = usePlayerStore.getState();
      if (state.queue.length === 0 || !state.currentTrack) return;
      if (!manual && !state.playbackIntent) return;
      if (!manual && state.repeatMode === "one") {
        await restartCurrentTrack(state, true);
        return;
      }
      // Manual skips ignore repeat-one and use the same cached choice the
      // crossfade preload (if any) was prepared for.
      const selection = chosenNext(state, manual);
      if (selection && selection.track.id !== state.currentTrack.id) {
        playbackHistory.current = pushPlaybackHistory(playbackHistory.current, state.currentTrack.id);
        if (forwardHistory.current[forwardHistory.current.length - 1] === selection.track.id) forwardHistory.current.pop();
        cachedNextTrackId.current = null;
        // Queue navigation preserves intent: Next while paused lands paused.
        await playTrackSafely(selection.track, state.queue, selection.index, undefined, false, false, false, true);
        return;
      }
      if (selection && !manual) {
        // Single playable track under repeat-all: restart it.
        await restartCurrentTrack(state, true);
        return;
      }
      if (advanceWhileRefilling({ fetchingAutoplay: fetchingAutoplayQueue.current, hasSelection: false }) === "defer") {
        // Queue exhausted while an autoplay refill (or an earlier Next's
        // radio fetch) is still loading: remember the advance and run it
        // when the fetch lands instead of swallowing Next / stalling at
        // track end. A selection above always proceeds immediately.
        pendingAdvance.current = { manual, explicitSelectionCount: explicitSelectionCount.current };
        return;
      }

      // Autoplay: queue exhausted -> similar songs (catalogue radio +
      // genre/artist search), similarity-ranked, appended for continuous
      // listening. Toggle off means stop at the end, honestly.
      let pendingAdvanceConsumed = false;
      if (usePreferencesStore.getState().autoplayEnabled && isExternalTrack(state.currentTrack)) {
        fetchingAutoplayQueue.current = true;
        try {
          const requestedTrackId = state.currentTrack.id;
          const requestedQueueIndex = state.currentQueueIndex;
          const requestId = playbackRequestSequence.current;
          const videoId = state.currentTrack.youtubeVideoId || state.currentTrack.sourceTrackId?.replace(/^youtube:/i, "") || state.currentTrack.id.replace(/^youtube:/i, "");
          const seedTrack = state.currentTrack;
          const language = detectLanguageHint(seedTrack);
          const [radio, genreSearch] = await Promise.all([
            getYouTubeMusicUpNextTracks(videoId, 30).catch(() => [] as MusicTrack[]),
            searchYouTubeMusicTracks(
              [seedTrack.genre, language, seedTrack.artist].filter(Boolean).join(" ") || seedTrack.artist,
              20
            ).catch(() => [] as MusicTrack[])
          ]);
          const library = useLibraryStore.getState();
          const recommendations = rankAutoplayCandidates({
            seed: { track: seedTrack, bpm: latestNativeBpm.current.outgoing },
            candidates: [...radio, ...genreSearch].filter(isPlayable),
            queueIds: state.queue.map((item) => item.id),
            recentIds: [...playbackHistory.current, ...library.recentTracks.slice(0, 30).map((item) => item.id)],
            historyArtists: library.recentTracks.map((item) => item.artist),
            historyGenres: library.recentTracks.map((item) => item.genre ?? "").filter(Boolean),
            limit: 20
          });
          const latest = usePlayerStore.getState();
          // The user may have selected another track while recommendations were loading.
          // Never let a stale radio response override a newer explicit selection.
          if (requestId !== playbackRequestSequence.current ||
              latest.currentTrack?.id !== requestedTrackId ||
              latest.currentQueueIndex !== requestedQueueIndex) return;
          const existingIds = new Set(latest.queue.map((item) => item.id));
          const freshTracks = recommendations.filter((item) => isPlayable(item) && item.id !== requestedTrackId && !existingIds.has(item.id));
          if (freshTracks.length > 0) {
            if (radioFetchOutcome({ intentPlaying: latest.playbackIntent, freshTrackCount: freshTracks.length }) === "queue") {
              // Paused while fetching (including manual Next then pause,
              // or the sleep timer): keep the recommendations queued for
              // the next manual Next instead of autoplaying over the pause.
              latest.addTracksToQueue(freshTracks);
              return;
            }
            playbackHistory.current = pushPlaybackHistory(playbackHistory.current, requestedTrackId);
            const expandedQueue = [...latest.queue, ...freshTracks];
            const firstIndex = latest.queue.length;
            await playTrackSafely(freshTracks[0], expandedQueue, firstIndex, undefined, false, false, false, true);
            return;
          }
        } catch {
          // Recommendation lookup is best-effort. Keep playback errors quiet at track end.
        } finally {
          fetchingAutoplayQueue.current = false;
          const pending = pendingAdvance.current;
          if (pending && pending.explicitSelectionCount === explicitSelectionCount.current) {
            pendingAdvance.current = null;
            pendingAdvanceConsumed = true;
            // A second Next during the fetch advances once more from
            // wherever the first advance landed (or into the queued
            // recommendations when paused). If the queue is still
            // exhausted this re-enters the fetch/stop path once, bounded
            // by the pending slot being consumed first.
            if (usePlayerStore.getState().currentTrack) {
              ignoreRejection(advanceNext(pending.manual));
            }
          } else if (pending) {
            pendingAdvance.current = null;
          }
        }
      }

      // Queue exhausted with nothing to autoplay: stop, intent off. Not
      // when a pending advance was just handed off above — it owns the
      // next step and pausing here would cancel it.
      if (!pendingAdvanceConsumed && usePlayerStore.getState().currentTrack?.id === state.currentTrack.id) pausePlayback();
    } catch {
      // Transport actions must never surface as unhandled rejections.
    }
  }, [chosenNext, pausePlayback, playTrackSafely, restartCurrentTrack]);

  const playNext = useCallback(() => advanceNext(true), [advanceNext]);

  /** Incoming track if an Automix/crossfade fade is actually in flight. */
  const fadeInFlightTrack = useCallback((): MusicTrack | null => {
    const state = usePlayerStore.getState();
    return isCrossfadeInFlight({
      displayTrackId: state.displayTrack?.id,
      currentTrackId: state.currentTrack?.id,
      triggeredForTrackId: crossfadeTriggeredForTrack.current,
      preloadStarting: Boolean(preloadedNativeNextTrack.current?.starting)
    }) ? state.displayTrack : null;
  }, []);

  /**
   * Promote the incoming crossfade track in the store. Idempotent: the
   * native completion event and a manual promote (seek/previous during
   * the fade) can both arrive, in either order, exactly once counts.
   */
  const promoteCrossfadeInStore = useCallback((promoted: MusicTrack, positionSeconds: number) => {
    const latest = usePlayerStore.getState();
    if (latest.currentTrack?.id === promoted.id) {
      if (latest.displayTrack) latest.setDisplayTrack(null);
      return;
    }
    const preload = preloadedNativeNextTrack.current?.track.id === promoted.id
      ? preloadedNativeNextTrack.current : null;
    const outgoingId = latest.currentTrack?.id;
    if (outgoingId && outgoingId !== promoted.id) {
      playbackHistory.current = pushPlaybackHistory(playbackHistory.current, outgoingId);
    }
    preloadedNativeNextTrack.current = null;
    crossfadeTriggeredForTrack.current = null;
    cachedNextTrackId.current = null;
    if (forwardHistory.current[forwardHistory.current.length - 1] === promoted.id) forwardHistory.current.pop();
    sourceReady.current = true;
    if (preload?.streamDurationSeconds) {
      streamDuration.current = { trackId: promoted.id, seconds: preload.streamDurationSeconds };
    }
    latest.promoteCrossfadeTrack(promoted, positionSeconds);
    if (preload?.streamQuality) usePlayerStore.getState().setStreamQuality(preload.streamQuality);
    useLibraryStore.getState().addRecentTrack(promoted);
    useListeningStatsStore.getState().beginTrack();
    nativeEndedHandled.current = false;
  }, []);

  /**
   * Seek/Previous during a fade act on the song the UI is showing: finish
   * the fade natively (promote the incoming deck) first, then let the
   * caller seek/skip on the promoted track. Acting on the outgoing deck
   * sought/restarted a song the user was no longer looking at.
   */
  const promoteFadeIfInFlight = useCallback(async (): Promise<boolean> => {
    const incoming = fadeInFlightTrack();
    if (!incoming || !nativePlaybackActive.current) return false;
    const positionSeconds = usePlayerStore.getState().playbackPosition;
    try {
      await promoteNativeAudioCrossfade();
    } catch {
      return false;
    }
    promoteCrossfadeInStore(incoming, positionSeconds);
    return true;
  }, [fadeInFlightTrack, promoteCrossfadeInStore]);

  const playPrevious = useCallback(async () => {
    try {
      await promoteFadeIfInFlight();
      const state = usePlayerStore.getState();
      if (state.queue.length === 0 || !state.currentTrack) return;
      // Manual Previous ignores repeat-one; >3s in still restarts the track.
      if (state.playbackPosition > 3) {
        await restartCurrentTrack(state, state.playbackIntent);
        return;
      }
      if (state.isShuffled) {
        const { selection, history } = popPlaybackHistory({
          history: playbackHistory.current,
          queue: state.queue,
          currentTrackId: state.currentTrack.id,
          isPlayable
        });
        playbackHistory.current = history;
        if (selection) {
          forwardHistory.current = pushPlaybackHistory(forwardHistory.current, state.currentTrack.id);
          cachedNextTrackId.current = null;
          await playTrackSafely(selection.track, state.queue, selection.index, undefined, false, false, false, true);
          return;
        }
      }
      const selection = resolvePreviousTrack({
        queue: state.queue,
        currentIndex: state.currentQueueIndex,
        repeatMode: state.repeatMode,
        isPlayable
      });
      if (selection && selection.track.id !== state.currentTrack.id) {
        cachedNextTrackId.current = null;
        await playTrackSafely(selection.track, state.queue, selection.index, undefined, false, false, false, true);
        return;
      }
      await restartCurrentTrack(state, state.playbackIntent);
    } catch {
      // Transport actions must never surface as unhandled rejections.
    }
  }, [playTrackSafely, promoteFadeIfInFlight, restartCurrentTrack]);

  const setPlaybackRate = useCallback((rate: number) => {
    if (!Number.isFinite(rate)) return;
    const safeRate = Math.max(0.5, Math.min(2, rate));
    setPlaybackRateState(safeRate);
    if (nativePlaybackActive.current) void setNativeAudioPlaybackRate(safeRate).catch(() => undefined);
  }, [setPlaybackRateState]);

  const volumeCallRef = useRef<ReturnType<typeof createCoalescedCall<number>> | null>(null);
  const setVolume = useCallback((volume: number) => {
    if (!Number.isFinite(volume)) return;
    const safe = Math.max(0, Math.min(1, volume));
    // Store first: the slider reads it back on remount (it used to reset
    // to 100% while actual volume stayed wherever it was), and every
    // route applies it — native even when not currently active (the
    // native side remembers userVolume for the next load), the Audio
    // element for local/fallback, and the expo player for legacy tracks.
    // It used to be forwarded only if native was active and stored
    // nowhere, so it was silently dropped on other routes.
    usePlayerStore.getState().setVolume(safe);
    try { audioRef.current?.setVolume(safe); } catch { /* applied on load */ }
    try { player.volume = safe; } catch { /* legacy route only */ }
    if (!volumeCallRef.current) {
      volumeCallRef.current = createCoalescedCall<number>((next) => {
        void setNativeAudioVolume(next).catch(() => undefined);
      }, 60);
    }
    volumeCallRef.current.push(safe);
  }, [player]);

  const setSleepTimer = useCallback((minutes: number | null) => {
    const clean = sanitizeSleepTimerMinutes(minutes);
    if (clean === undefined) return;
    minutes = clean;
    if (sleepTimerRef.current) { clearTimeout(sleepTimerRef.current); sleepTimerRef.current = null; }
    setSleepTimerMinutesState(minutes);
    // End-of-track sleep must not be bypassed by a prepared crossfade; the
    // store subscription also cancels it, this makes it immediate/explicit.
    if (minutes === -1) cancelCrossfadePreload();
    // Native timer is authoritative for streaming playback (JS timers can
    // be frozen screen-off); the JS timeout stays as the local-playback path.
    ignoreRejection(setNativeSleepTimer(minutes !== null && minutes > 0 ? minutes * 60_000 : null));
    if (minutes !== null && minutes > 0) {
      sleepTimerRef.current = setTimeout(() => {
        sleepTimerRef.current = null;
        setSleepTimerMinutesState(null);
        pausePlayback();
      }, minutes * 60_000);
    }
  }, [cancelCrossfadePreload, pausePlayback, setSleepTimerMinutesState]);

  const seekTo = useCallback(async (seconds: number) => {
    if (!Number.isFinite(seconds)) return;
    try {
      const state = usePlayerStore.getState();
      const track = state.currentTrack;
      const target = Math.max(0, state.playbackDuration > 0 ? Math.min(seconds, state.playbackDuration) : seconds);
      if ((isLocalTrack(track) || isExternalTrack(track)) && await promoteFadeIfInFlight()) {
        // The fade finished instantly and the incoming deck is now the
        // main deck: seek it (the track the UI was showing), not the
        // outgoing song.
        await seekNativeAudio(target);
        const promoted = usePlayerStore.getState();
        promoted.setPlaybackStatus({
          isPlaying: promoted.isPlaying,
          isBuffering: promoted.isBuffering,
          playbackPosition: target,
          playbackDuration: Math.max(promoted.playbackDuration, target),
          playbackError: promoted.playbackError
        });
        return;
      }
      if (isLocalTrack(track) || isExternalTrack(track)) {
        if (!sourceReady.current) {
          // Still resolving/loading: nothing to seek yet. Keep the target
          // (consumed as the start position on source-ready) and reflect
          // it in the UI instead of silently dropping the seek.
          pendingSeek.current = { trackId: track.id, seconds: target };
          pendingResumePositionRef.current = target > 0 ? target : null;
          state.setPlaybackStatus({
            isPlaying: state.isPlaying,
            isBuffering: state.isBuffering,
            playbackPosition: target,
            playbackDuration: state.playbackDuration,
            playbackError: state.playbackError
          });
          return;
        }
        if (nativePlaybackActive.current) {
          // Seeking invalidates a prepared/starting fade (native seek also
          // cancels it and restores volume); the cached next choice is kept
          // so seeking back near the end re-preloads the same track.
          cancelCrossfadePreload();
          await seekNativeAudio(target);
        } else audioRef.current?.seekToTime(target);
        return;
      }
      await player.seekTo(target);
    } catch {
      // Transport actions must never surface as unhandled rejections.
    }
  }, [cancelCrossfadePreload, player, promoteFadeIfInFlight]);

  // Media-session transport (lock screen / media card / headset / Auto)
  // routes through JS, never the raw ExoPlayer: play/pause keep intent
  // authoritative, seek cancels a crossfade like an in-app seek, stop is
  // a revivable pause, repeat/shuffle update the store the UI reads.
  useEffect(() => {
    if (!useNativeExternalPlayback) return;
    const subscription = addNativeAudioTransportControlListener((event) => {
      switch (event.action) {
        case "next": ignoreRejection(playNext()); break;
        case "previous": ignoreRejection(playPrevious()); break;
        case "play": playFromExternalControl(); break;
        case "pause": pausePlayback(); break;
        case "seek": ignoreRejection(seekTo(event.positionSeconds)); break;
        case "stop":
          // A raw session stop() left a stopped player the in-app Play
          // could not revive. Pause instead and mark the source not
          // ready so Play re-resolves cleanly.
          pausePlayback();
          sourceReady.current = false;
          break;
        case "repeat": usePlayerStore.getState().setRepeatMode(event.repeatMode); break;
        case "shuffle": usePlayerStore.getState().setShuffle(event.shuffleEnabled); break;
      }
    });
    return () => subscription?.remove();
  }, [pausePlayback, playFromExternalControl, playNext, playPrevious, seekTo]);

  const onLocalAudioEnded = useCallback((sourceInstance: number, trackId: string) => {
    const latest = usePlayerStore.getState();
    const track = latest.currentTrack;
    if (sourceInstance !== localSourceSequence.current || track?.id !== trackId) return;
    if (latest.sleepTimerMinutes === -1) {
      setSleepTimerMinutesState(null);
      pausePlayback();
      return;
    }
    if (!latest.playbackIntent) return;

    if (isExternalTrack(track)) {
      if (earlyEndRecovery.current.trackId !== track.id) {
        earlyEndRecovery.current = { trackId: track.id, attempts: 0 };
      }
      const catalogueDuration = Math.max(0, track.durationMs / 1000);
      const currentPosition = Math.max(0, latest.playbackPosition || 0);
      // A native ended event is not proof that a YouTube track completed:
      // a truncated direct URL can end a 3-minute song around 1:50. But the
      // catalogue duration can also simply be wrong (longer than the real
      // stream); trusting max(catalogue, stream) then replayed the tail,
      // ended again and stalled on an error. earlyEndInfo trusts the
      // stream's own duration when the position reached it.
      const { isEarlyEnd, expectedDurationSeconds: expectedDuration } = earlyEndInfo({
        positionSeconds: currentPosition,
        catalogueDurationSeconds: catalogueDuration,
        streamDurationSeconds: streamDuration.current?.trackId === track.id ? streamDuration.current.seconds : 0
      });
      if (isEarlyEnd) {
        if (earlyEndRecovery.current.attempts < 1) {
          earlyEndRecovery.current.attempts += 1;
          const resumeAt = Math.max(0, currentPosition - 2);
          ignoreRejection(playTrackSafely(track, latest.queue, latest.currentQueueIndex, resumeAt, true));
        } else {
          cancelCrossfadePreload();
          if (nativePlaybackActive.current) ignoreRejection(pauseNativeAudio());
          else audioRef.current?.pause();
          const message = "The audio stream ended before the track finished. LumaMusic tried a fresh stream, but it ended early again. Tap Play to retry.";
          setPlaybackStatus({
            isPlaying: false,
            isBuffering: false,
            playbackPosition: currentPosition,
            playbackDuration: expectedDuration,
            playbackError: message
          });
          setPlaybackError(message);
        }
        return;
      }
    }

    if (isExternalTrack(track)) {
      // A confirmed natural completion starts a new recovery window for repeat-one
      // and future replays of the same track.
      earlyEndRecovery.current = { trackId: track.id, attempts: 0 };
    }
    ignoreRejection(advanceNext(false));
  }, [advanceNext, cancelCrossfadePreload, pausePlayback, playTrackSafely, setPlaybackError, setPlaybackStatus, setSleepTimerMinutesState]);

  useEffect(() => {
    if (!useNativeExternalPlayback) return;
    const subscription = addNativeAudioCrossfadeCompleteListener((event) => {
      const latest = usePlayerStore.getState();
      const preload = preloadedNativeNextTrack.current;
      const promoted = latest.queue.find((item) => item.id === event.trackId) ??
        (preload?.track.id === event.trackId ? preload.track : null);
      if (!promoted || !isExternalTrack(promoted)) return;
      // The native player has already switched. If the promoted track was
      // removed from the queue, end-of-track sleep was set, or intent was
      // withdrawn during the fade (the subscription normally cancels the
      // fade first; this covers the race), promote for a coherent UI then
      // stop instead of playing on.
      const shouldStop =
        latest.sleepTimerMinutes === -1 ||
        !latest.playbackIntent ||
        !latest.queue.some((item) => item.id === promoted.id);
      promoteCrossfadeInStore(promoted, event.positionSeconds ?? latest.playbackPosition);
      if (shouldStop) {
        if (latest.sleepTimerMinutes === -1) setSleepTimerMinutesState(null);
        pausePlayback();
      }
    });
    return () => subscription?.remove();
  }, [pausePlayback, promoteCrossfadeInStore, setSleepTimerMinutesState]);

  useEffect(() => {
    if (!useNativeExternalPlayback) return;
    // Incoming deck errored/stalled natively: drop the JS preload it still
    // marks ready so no fade is attempted into a dead deck.
    const cancelled = addNativeAudioCrossfadeCancelledListener((event) => {
      const preload = preloadedNativeNextTrack.current;
      if (preload && preload.track.id === event.trackId) {
        preloadedNativeNextTrack.current = null;
        crossfadeTriggeredForTrack.current = null;
        usePlayerStore.getState().setDisplayTrack(null);
      }
    });
    const sleepFired = addNativeAudioSleepTimerFiredListener(() => {
      if (sleepTimerRef.current) { clearTimeout(sleepTimerRef.current); sleepTimerRef.current = null; }
      setSleepTimerMinutesState(null);
      pausePlayback();
    });
    return () => { cancelled?.remove(); sleepFired?.remove(); };
  }, [pausePlayback, setSleepTimerMinutesState]);

  useEffect(() => {
    if (!useNativeExternalPlayback) return;
    const subscription = addNativeAudioStateListener((nativeState) => {
      const latest = usePlayerStore.getState();
      const track = latest.currentTrack;
      const autoLocalTrack = androidAutoSessionActive.current && isLocalTrack(track);
      if (!nativePlaybackActive.current || (!isExternalTrack(track) && !autoLocalTrack) || nativeState.trackId !== track.id) return;

      // Playback actually started: the startup-fallback timer must not
      // fire 12s after every native load (it was only cleared by the
      // element route, so a card pause inside the window got overridden
      // by the fallback switching routes and resuming).
      if (nativeState.isPlaying && tapToSoundRef.current?.trackId === track.id) {
        if (typeof process === "undefined" || process.env?.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.log(`[LumaMusic] tap-to-sound ${Date.now() - tapToSoundRef.current.startedAt}ms`);
        }
        tapToSoundRef.current = null;
      }
      if (nativeState.isPlaying && startupTimeoutRef.current) {
        clearTimeout(startupTimeoutRef.current);
        startupTimeoutRef.current = null;
      }
      // Adopt external transport that bypassed JS (becoming-noisy pause,
      // session command with no listener): playWhenReady distinguishes a
      // real pause from audio-focus suppression. The guard window ignores
      // snapshots emitted before a JS transport change reached the player.
      if (Date.now() - lastIntentChangeAt.current > 1_500) {
        const reconciledIntent = reconcileNativeIntent({
          intentPlaying: latest.playbackIntent,
          playWhenReady: nativeState.playWhenReady,
          isPlaying: nativeState.isPlaying,
          isBuffering: nativeState.isBuffering,
          isEnded: nativeState.isEnded,
          hasError: Boolean(nativeState.error),
          sourceReady: sourceReady.current,
          playbackSuppressionReason: nativeState.playbackSuppressionReason
        });
        if (reconciledIntent !== null && reconciledIntent !== latest.playbackIntent) {
          setIntent(reconciledIntent);
          if (!reconciledIntent) cancelCrossfadePreload();
        }
      }
      const duration = nativeState.durationSeconds > 0
        ? nativeState.durationSeconds
        : Math.max(0, track.durationMs / 1000);
      latest.setDecodedAudioFormat(nativeState.decodedAudioFormat ?? null);
      const display = latest.displayTrack;
      const showingIncoming = Boolean(display && nativeState.incomingTrackId === display.id);
      setPlaybackStatus({
        isPlaying: nativeState.isPlaying,
        isBuffering: nativeState.isBuffering,
        playbackPosition: showingIncoming
          ? Math.max(0, nativeState.incomingPositionSeconds ?? 0)
          : Math.max(0, nativeState.positionSeconds),
        playbackDuration: showingIncoming && (nativeState.incomingDurationSeconds ?? 0) > 0
          ? nativeState.incomingDurationSeconds as number
          : showingIncoming && display
            ? Math.max(0, display.durationMs / 1000)
            : duration,
        playbackError: nativeState.error ?? null
      });
      if (nativeState.isPlaying && !nativeState.error) {
        // Only *sustained* healthy playback (~30s) earns a fresh recovery
        // budget; resetting on any isPlaying tick let a play-1s-then-error
        // stream loop recovery (and re-extraction) forever.
        automaticRecovery.current = noteHealthyPlayback(automaticRecovery.current, track.id, Date.now());
      } else if (nativeState.error || !nativeState.isPlaying) {
        automaticRecovery.current = noteUnhealthyPlayback(automaticRecovery.current, track.id);
      }
      if (nativeState.error && latest.playbackIntent && !nativeState.isPlaying) {
        // Source error (e.g. Coach, 505, 18+): strategy 1 is a forced
        // fresh resolve (dead/403 URL, all caches invalidated); strategy 2
        // marks this videoId as a failed source and resolves a verified
        // alternate upload instead of re-extracting the same blocked one.
        const spent = spendRecoveryAttempt(automaticRecovery.current, track.id, Date.now());
        if (spent) {
          automaticRecovery.current = spent.window;
          const preferAlternate = spent.attempt >= 2;
          if (preferAlternate) markStreamSourceFailed(extractYouTubeVideoId(track));
          nativePlaybackActive.current = false;
          ignoreRejection(playTrackSafely(track, latest.queue, latest.currentQueueIndex, Math.max(0, nativeState.positionSeconds), true, false, preferAlternate));
          return;
        }
      }
      useListeningStatsStore.getState().recordProgress(track, nativeState.positionSeconds, nativeState.isPlaying);
      if (nativeState.durationSeconds > 0) {
        streamDuration.current = { trackId: track.id, seconds: nativeState.durationSeconds };
      }
      // Latch + persist measured features. The incoming deck is analysed
      // muted before the fade; its detector resets on the seek back to the
      // plan offset, so a null reading must never erase a latched value
      // for the same track. Persisting also means a song measured on
      // first play is known to the planner on every later play.
      const incomingTrackId = nativeState.incomingTrackId ?? null;
      const sameIncoming = latestNativeBpm.current.incomingTrackId === incomingTrackId;
      latestNativeBpm.current = {
        outgoing: nativeState.estimatedBpm ?? getCachedTrackAudioFeatures(track)?.bpm ?? track.bpm ?? null,
        incoming: nativeState.incomingEstimatedBpm ?? (sameIncoming ? latestNativeBpm.current.incoming : null),
        outgoingEnergy: nativeState.estimatedEnergy ?? getCachedTrackAudioFeatures(track)?.energy ?? track.energy ?? null,
        incomingEnergy: nativeState.incomingEstimatedEnergy ?? (sameIncoming ? latestNativeBpm.current.incomingEnergy : null),
        incomingTrackId
      };
      if (nativeState.estimatedBpm != null || nativeState.estimatedEnergy != null) {
        recordMeasuredTrackAudioFeatures(track, {
          bpm: nativeState.estimatedBpm ?? null,
          energy: nativeState.estimatedEnergy ?? null,
          musicalKey: track.musicalKey ?? null
        });
      }
      if (incomingTrackId && (nativeState.incomingEstimatedBpm != null || nativeState.incomingEstimatedEnergy != null)) {
        const incomingTrack = preloadedNativeNextTrack.current?.track.id === incomingTrackId
          ? preloadedNativeNextTrack.current.track
          : latest.queue.find((item) => item.id === incomingTrackId);
        recordMeasuredTrackAudioFeatures(incomingTrack ?? { id: incomingTrackId }, {
          bpm: nativeState.incomingEstimatedBpm ?? null,
          energy: nativeState.incomingEstimatedEnergy ?? null,
          musicalKey: incomingTrack?.musicalKey ?? null
        });
      }
      const crossfadePrefs = usePreferencesStore.getState();
      const transitionEnabled = crossfadePrefs.autoCrossfadeEnabled || crossfadePrefs.automixEnabled;
      const transitionDuration = crossfadePrefs.automixEnabled
        ? crossfadePrefs.automixDurationSeconds
        : crossfadePrefs.crossfadeDurationSeconds;
      // Autoplay endless refill: top up while 2 tracks remain so the next
      // track exists early enough for Automix preload. Best-effort only.
      if (isExternalTrack(track) && shouldRefillAutoplay({
        enabled: crossfadePrefs.autoplayEnabled,
        intentPlaying: latest.playbackIntent,
        repeatMode: latest.repeatMode,
        queueLength: latest.queue.length,
        currentIndex: latest.currentQueueIndex,
        fetching: fetchingAutoplayQueue.current
      })) {
        fetchingAutoplayQueue.current = true;
        const refillSeed = track;
        const refillVideoId = track.youtubeVideoId || track.sourceTrackId?.replace(/^youtube:/i, "") || track.id.replace(/^youtube:/i, "");
        ignoreRejection((async () => {
          try {
            const language = detectLanguageHint(refillSeed);
            const [radio, genreSearch] = await Promise.all([
              getYouTubeMusicUpNextTracks(refillVideoId, 30).catch(() => [] as MusicTrack[]),
              searchYouTubeMusicTracks([refillSeed.genre, language, refillSeed.artist].filter(Boolean).join(" ") || refillSeed.artist, 20).catch(() => [] as MusicTrack[])
            ]);
            const current = usePlayerStore.getState();
            if (!usePreferencesStore.getState().autoplayEnabled) return;
            if (!current.queue.some((item) => item.id === refillSeed.id)) return;
            const library = useLibraryStore.getState();
            const ranked = rankAutoplayCandidates({
              seed: { track: refillSeed, bpm: latestNativeBpm.current.outgoing },
              candidates: [...radio, ...genreSearch].filter(isPlayable),
              queueIds: current.queue.map((item) => item.id),
              recentIds: [...playbackHistory.current, ...library.recentTracks.slice(0, 30).map((item) => item.id)],
              historyArtists: library.recentTracks.map((item) => item.artist),
              historyGenres: library.recentTracks.map((item) => item.genre ?? "").filter(Boolean),
              limit: 20
            });
            if (ranked.length > 0) current.addTracksToQueue(ranked);
          } catch {
            // Refill is best-effort; queue-end advance retries.
          } finally {
            fetchingAutoplayQueue.current = false;
            const pending = pendingAdvance.current;
            if (pending) {
              pendingAdvance.current = null;
              // Next / track-end arrived while the refill loaded and the
              // queue was exhausted: advance now that recommendations
              // have landed (or fall through to the normal fetch/stop
              // path once if the refill added nothing). An explicit
              // selection meanwhile wins and drops the pending advance.
              if (pending.explicitSelectionCount === explicitSelectionCount.current &&
                  usePlayerStore.getState().currentTrack) {
                ignoreRejection(advanceNext(pending.manual));
              }
            }
          }
        })());
      }
      // Queue edits / sleep / repeat / intent changes cancel a stale
      // preload or in-flight fade (native cancel restores volume).
      invalidateStaleNext(latest);
      const next = transitionEnabled &&
          latest.playbackIntent && latest.sleepTimerMinutes !== -1 && latest.repeatMode !== "one"
        ? crossfadeNextSelection(chosenNext(latest, false), isExternalTrack)
        : null;
      const validNext = next && next.track.id !== track.id ? next : null;
      // Delay preloading (which buffers the whole next song) until near the
      // end of the current track; data saver shrinks the window further.
      // The cached next choice means this never re-rolls per status tick.
      if (shouldPreloadNextTrack({
        enabled: transitionEnabled,
        intentPlaying: latest.playbackIntent,
        isPlaying: nativeState.isPlaying,
        sleepTimerMinutes: latest.sleepTimerMinutes,
        repeatMode: latest.repeatMode,
        durationSeconds: duration,
        positionSeconds: nativeState.positionSeconds,
        crossfadeDurationSeconds: transitionDuration,
        dataSaverEnabled: crossfadePrefs.dataSaverEnabled,
        hasNextTrack: Boolean(validNext)
      }) && validNext && canAttemptCrossfadePreload(
        crossfadePreloadFailure.current,
        crossfadePreloadKey(track.id, validNext.track.id),
        Date.now()
      ) && (
        !preloadedNativeNextTrack.current ||
        preloadedNativeNextTrack.current.fromTrackId !== track.id ||
        preloadedNativeNextTrack.current.track.id !== validNext.track.id
      )) {
        const preload = { track: validNext.track, fromTrackId: track.id, requestId: playbackRequestSequence.current, ready: false, starting: false, streamDurationSeconds: undefined as number | undefined, streamQuality: undefined as ReturnType<typeof streamQualityFor> | undefined, automixPlan: undefined as TransitionPlan | null | undefined };
        preloadedNativeNextTrack.current = preload;
        ignoreRejection((async () => {
          try {
            const stream = await resolveYouTubeMusicAudio(validNext.track);
            const current = usePlayerStore.getState();
            if (playbackRequestSequence.current !== preload.requestId ||
              current.currentTrack?.id !== preload.fromTrackId ||
              !current.playbackIntent ||
              current.sleepTimerMinutes === -1 ||
              current.repeatMode === "one" ||
              !(usePreferencesStore.getState().autoCrossfadeEnabled || usePreferencesStore.getState().automixEnabled) ||
              !current.queue.some((item) => item.id === preload.track.id) ||
              cachedNextTrackId.current !== preload.track.id) {
              if (preloadedNativeNextTrack.current === preload) preloadedNativeNextTrack.current = null;
              return;
            }
            await prepareNativeNextTrack({
              id: validNext.track.id,
              uri: stream.url,
              title: validNext.track.title,
              artist: validNext.track.artist,
              artworkUri: validNext.track.artwork,
              mimeType: stream.mimeType,
              headers: streamHeadersFor(stream),
              durationSeconds: stream.durationSeconds,
              sourceKind: "youtube_music",
              // Automix: analyse the incoming deck muted so the planner
              // gets a real incoming BPM/energy before the fade.
              analyseMuted: usePreferencesStore.getState().automixEnabled
            });
            if (preloadedNativeNextTrack.current !== preload) {
              // Cancelled (queue edit / pause / seek) while preparing: the
              // native side may hold the incoming player again, so discard
              // it and restore the outgoing volume -- unless a newer preload
              // has superseded this one, whose prepareNext discards it.
              if (!preloadedNativeNextTrack.current) ignoreRejection(cancelNativeAudioCrossfade());
              return;
            }
            preload.streamDurationSeconds = stream.durationSeconds;
            preload.streamQuality = streamQualityFor(stream);
            preload.ready = true;
            if (crossfadePreloadFailure.current?.key === crossfadePreloadKey(preload.fromTrackId, preload.track.id)) {
              crossfadePreloadFailure.current = null;
            }
            // Automix planning is deferred to the status tick below: the
            // incoming deck is still being analysed muted, and planning
            // now would bake in a null incoming tempo (the old bug — the
            // plan was computed before analysis could ever run, so
            // beatmatching never happened). The tick plans once the
            // incoming BPM is latched/catalogued, or in time for the
            // trigger if analysis produced nothing.
            ignoreRejection(loadTrackAudioFeatures());
          } catch {
            if (preloadedNativeNextTrack.current === preload) {
              preloadedNativeNextTrack.current = null;
              // Bounded: max 2 extraction/prepare attempts per transition,
              // >=10s apart, instead of retrying every 250ms status tick
              // for the whole preload window.
              crossfadePreloadFailure.current = noteCrossfadePreloadFailure(
                crossfadePreloadFailure.current,
                crossfadePreloadKey(preload.fromTrackId, preload.track.id),
                Date.now()
              );
            }
          }
        })());
      }
      const prepared = preloadedNativeNextTrack.current;
      // Automix: plan once the muted incoming analysis has latched a BPM
      // (or the catalogue already knew it), otherwise force a plan in time
      // for the trigger — max blend 12s + beat wait + AI timeout — so the
      // fade never waits on the planner and never plans blind by default.
      if (prepared?.ready && !prepared.starting && prepared.fromTrackId === track.id &&
        crossfadePrefs.automixEnabled && !prepared.automixPlanning) {
        const incomingFeatures = automixFeatures(
          prepared.track,
          latestNativeBpm.current.incomingTrackId === prepared.track.id ? latestNativeBpm.current.incoming : null,
          latestNativeBpm.current.incomingTrackId === prepared.track.id ? latestNativeBpm.current.incomingEnergy : null
        );
        const remainingSeconds = duration - Math.max(0, nativeState.positionSeconds);
        // Analysis landed after a forced blind plan: drop it and replan
        // with the measured tempo while there is still time, so the
        // trigger duration below matches the plan that will execute.
        if (prepared.automixPlan && prepared.automixPlanIncomingBpm == null &&
          incomingFeatures.bpm != null && remainingSeconds > 14) {
          prepared.automixPlan = null;
        }
        if (!prepared.automixPlan && (incomingFeatures.bpm != null || remainingSeconds <= 18)) {
          const outgoingFeatures = automixFeatures(
            track, latestNativeBpm.current.outgoing, latestNativeBpm.current.outgoingEnergy, duration
          );
          prepared.automixPlanning = true;
          ignoreRejection(planTransition({
            outgoing: outgoingFeatures,
            incoming: incomingFeatures,
            preferredDurationSeconds: crossfadePrefs.automixDurationSeconds,
            aiEnabled: crossfadePrefs.automixAiEnabled,
            aiModel: crossfadePrefs.automixAiModel
          }).then((plan) => {
            if (preloadedNativeNextTrack.current === prepared) {
              prepared.automixPlan = plan;
              prepared.automixPlanIncomingBpm = incomingFeatures.bpm ?? null;
              prepared.automixPlanOutgoingBpm = outgoingFeatures.bpm ?? null;
            }
          }).catch(() => undefined).finally(() => {
            if (preloadedNativeNextTrack.current === prepared) prepared.automixPlanning = false;
          }));
        }
      }
      // Trigger on the plan's own duration (+ beat-alignment allowance),
      // not the preferred blend length: a 10s plan triggered at 8s left
      // was truncated by the outgoing track ending mid-fade.
      const triggerDuration = crossfadePrefs.automixEnabled && prepared?.automixPlan
        ? automixTriggerDurationSeconds(prepared.automixPlan, latestNativeBpm.current.outgoing)
        : transitionDuration;
      if (prepared?.ready && !prepared.starting && prepared.fromTrackId === track.id && shouldStartCrossfade({
        enabled: transitionEnabled,
        intentPlaying: latest.playbackIntent,
        isPlaying: nativeState.isPlaying,
        sleepTimerMinutes: latest.sleepTimerMinutes,
        repeatMode: latest.repeatMode,
        durationSeconds: duration,
        positionSeconds: nativeState.positionSeconds,
        crossfadeDurationSeconds: triggerDuration,
        playbackRate: latest.playbackRate,
        preparedTrackId: prepared.track.id,
        nextTrackId: validNext?.track.id,
        nextStillInQueue: latest.queue.some((item) => item.id === prepared.track.id)
      })) {
        prepared.starting = true;
        crossfadeTriggeredForTrack.current = track.id;
        // UI switches to incoming song at fade start (title/artwork/lyrics/queue).
        usePlayerStore.getState().setDisplayTrack(prepared.track);
        // Replan with the rule planner if analysis landed after the plan
        // was made (or no plan exists): a stale null-tempo plan must not
        // throw away a measured beatmatch. No AI call at trigger time.
        const triggerIncoming = automixFeatures(
          prepared.track,
          latestNativeBpm.current.incomingTrackId === prepared.track.id ? latestNativeBpm.current.incoming : null,
          latestNativeBpm.current.incomingTrackId === prepared.track.id ? latestNativeBpm.current.incomingEnergy : null
        );
        const triggerOutgoing = automixFeatures(
          track, latestNativeBpm.current.outgoing, latestNativeBpm.current.outgoingEnergy, duration
        );
        const planStale = !prepared.automixPlan ||
          (triggerIncoming.bpm ?? null) !== (prepared.automixPlanIncomingBpm ?? null) ||
          Math.abs((triggerOutgoing.bpm ?? 0) - (prepared.automixPlanOutgoingBpm ?? 0)) > 2;
        const automixPlan = crossfadePrefs.automixEnabled
          ? planStale
            ? planTransitionWithRules({
                outgoing: triggerOutgoing,
                incoming: triggerIncoming,
                preferredDurationSeconds: crossfadePrefs.automixDurationSeconds
              })
            : prepared.automixPlan
          : null;
        ignoreRejection(startNativeAudioCrossfade(automixPlan?.durationSeconds ?? transitionDuration, automixPlan).catch((error: unknown) => {
          usePlayerStore.getState().setDisplayTrack(null);
          crossfadeTriggeredForTrack.current = null;
          // Native deck still buffering: keep the preload and retry on
          // the next status tick instead of discarding Automix for this
          // transition (the silent no-op behind "Automix doesn't work").
          const message = error instanceof Error ? error.message : String(error ?? "");
          prepared.startAttempts = (prepared.startAttempts ?? 0) + 1;
          if (isRetryableCrossfadeStartError(message) &&
              prepared.startAttempts < MAX_CROSSFADE_START_ATTEMPTS &&
              preloadedNativeNextTrack.current === prepared) {
            prepared.starting = false;
            return;
          }
          if (preloadedNativeNextTrack.current === prepared) preloadedNativeNextTrack.current = null;
          if (!preloadedNativeNextTrack.current) ignoreRejection(cancelNativeAudioCrossfade());
        }));
      }

      // No RNAA notification here: the Media3 session owns the media
      // card on the native route. Showing RNAA too created a second
      // competing session/notification (see rnaaNotificationAllowed).

      if (nativeState.error) {
        if (!latest.playbackIntent) return;
        // Both recovery strategies already ran above; surface the error
        // instead of looping. A manual Play re-resolves from scratch.
        setPlaybackError(nativeState.error);
        return;
      }

      const fadeInFlight = crossfadeTriggeredForTrack.current === track.id ||
        Boolean(preloadedNativeNextTrack.current?.starting);
      if (nativeState.isEnded && !fadeInFlight) {
        if (!nativeEndedHandled.current) {
          nativeEndedHandled.current = true;
          onLocalAudioEnded(localSourceSequence.current, track.id);
        }
      } else {
        nativeEndedHandled.current = false;
      }
    });
    return () => subscription?.remove();
  }, [advanceNext, cancelCrossfadePreload, chosenNext, invalidateStaleNext, onLocalAudioEnded, playTrackSafely, setIntent, setPlaybackError, setPlaybackStatus]);

  useEffect(() => {
    const playListener = PlaybackNotificationManager.addEventListener("playbackNotificationPlay", () => {
      playFromExternalControl();
    });
    const pauseListener = PlaybackNotificationManager.addEventListener("playbackNotificationPause", () => {
      pausePlayback();
    });
    const nextListener = PlaybackNotificationManager.addEventListener("playbackNotificationNextTrack", () => { ignoreRejection(playNext()); });
    const previousListener = PlaybackNotificationManager.addEventListener("playbackNotificationPreviousTrack", () => { ignoreRejection(playPrevious()); });
    const seekListener = PlaybackNotificationManager.addEventListener("playbackNotificationSeekTo", (event) => {
      ignoreRejection(seekTo(event.value));
    });
    const forwardListener = PlaybackNotificationManager.addEventListener("playbackNotificationSkipForward", (event) => {
      ignoreRejection(seekTo(usePlayerStore.getState().playbackPosition + event.value));
    });
    const backwardListener = PlaybackNotificationManager.addEventListener("playbackNotificationSkipBackward", (event) => {
      ignoreRejection(seekTo(Math.max(0, usePlayerStore.getState().playbackPosition - event.value)));
    });
    return () => {
      playListener.remove();
      pauseListener.remove();
      nextListener.remove();
      previousListener.remove();
      seekListener.remove();
      forwardListener.remove();
      backwardListener.remove();
      ignoreRejection(PlaybackNotificationManager.hide());
    };
  }, [pausePlayback, playFromExternalControl, playNext, playPrevious, seekTo]);

  useEffect(() => {
    if (!currentTrack || !rnaaNotificationAllowed()) {
      // Native-route tracks get the Media3 media card; an RNAA
      // notification on top would be a second competing session. Hide
      // also clears a stale RNAA card from a previous element track.
      hideRnaaNotification();
      return;
    }
    void PlaybackNotificationManager.show({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: "LumaMusic",
      ...(currentTrack.artwork ? { artwork: currentTrack.artwork } : {}),
      duration: Math.max(0, currentTrack.durationMs / 1000),
      elapsedTime: 0,
      state: "paused"
    }).catch(() => undefined);
  }, [currentTrack?.id, hideRnaaNotification, rnaaNotificationAllowed]);

  useEffect(() => {
    // Expo Audio can keep didJustFinish=true briefly while the next source is loading.
    // Reacting to currentTrack changes as well causes a cascade that skips through
    // the queue and looks like the app is randomly selecting songs.
    if (!status.didJustFinish) {
      handledFinishedState.current = false;
      return;
    }
    if (handledFinishedState.current || isLocalTrack(currentTrack) || isExternalTrack(currentTrack)) return;
    handledFinishedState.current = true;
    if (usePlayerStore.getState().sleepTimerMinutes === -1) {
      setSleepTimerMinutesState(null);
      pausePlayback();
      return;
    }
    ignoreRejection(advanceNext(false));
  }, [advanceNext, pausePlayback, setSleepTimerMinutesState, status.didJustFinish]);

  const value = useMemo<AudioEngineValue>(() => ({
    playTrack: playTrackFromApp, togglePlayback, playNext, playPrevious, seekTo, setPlaybackRate, setVolume, setSleepTimer,
    toggleShuffle: toggleShuffleState, cycleRepeat: cycleRepeatState
  }), [playTrackFromApp, togglePlayback, playNext, playPrevious, seekTo, setPlaybackRate, setVolume, setSleepTimer, toggleShuffleState, cycleRepeatState]);

  return (
    <AudioEngineContext.Provider value={value}>
      {children}
      {localSource ? (
        <View pointerEvents="none" style={{ width: 0, height: 0, opacity: 0, overflow: "hidden" }}>
          <Audio
            key={localSource.instance}
            ref={audioRef}
            source={{ uri: localSource.uri, ...(localSource.headers ? { headers: localSource.headers } : {}) }}
            context={audioContextRef.current ?? undefined}
            controls={false}
            playbackRate={playbackRate}
            volume={volume}
            onLoad={() => onLocalAudioLoad(localSource.instance, currentTrack?.id ?? "")}
            onError={(error) => {
              const latest = usePlayerStore.getState();
              const track = latest.currentTrack;
              if (localSource.instance !== localSourceSequence.current || !track || track.id !== currentTrack?.id) return;
              sourceReady.current = false;
              // Fallback/local errors used to zero position+duration and
              // give up immediately. Preserve the listener's place and
              // recover within the same bounded budget as the native
              // route: fresh resolve (then verified alternate) for
              // external tracks, a reload at the same position for local
              // files. Only surface the error when intent is off or the
              // budget is spent — still at the preserved position.
              const outcome = elementErrorOutcome({
                intentPlaying: latest.playbackIntent,
                positionSeconds: latest.playbackPosition,
                durationSeconds: latest.playbackDuration,
                catalogueDurationSeconds: Math.max(0, track.durationMs / 1000)
              });
              if (outcome.action === "recover" && (isExternalTrack(track) || isLocalTrack(track))) {
                const spent = spendRecoveryAttempt(automaticRecovery.current, track.id, Date.now());
                if (spent) {
                  automaticRecovery.current = spent.window;
                  const preferAlternate = spent.attempt >= 2 && isExternalTrack(track);
                  if (preferAlternate) markStreamSourceFailed(extractYouTubeVideoId(track));
                  setPlaybackStatus({
                    isPlaying: false, isBuffering: true,
                    playbackPosition: outcome.positionSeconds,
                    playbackDuration: outcome.durationSeconds,
                    playbackError: null
                  });
                  ignoreRejection(playTrackSafely(
                    track, latest.queue, latest.currentQueueIndex,
                    outcome.positionSeconds, isExternalTrack(track), false, preferAlternate
                  ));
                  return;
                }
              }
              setPlaybackStatus({
                isPlaying: false, isBuffering: false,
                playbackPosition: outcome.positionSeconds,
                playbackDuration: outcome.durationSeconds,
                playbackError: error.message
              });
              setPlaybackError(error.message);
            }}
            onEnded={() => onLocalAudioEnded(localSource.instance, currentTrack?.id ?? "")}
          >
            <AudioStatusBridge onStatus={onLocalAudioStatus} sourceInstance={localSource.instance} trackId={currentTrack?.id ?? ""} />
          </Audio>
        </View>
      ) : null}
    </AudioEngineContext.Provider>
  );
}

export function useAudioEngine() {
  const context = useContext(AudioEngineContext);
  if (!context) throw new Error("useAudioEngine must be used inside AudioPlayerProvider.");
  return context;
}

