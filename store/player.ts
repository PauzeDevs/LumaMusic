import { create } from "zustand";
import { LIMITS, sanitizeTrack, sanitizeTrackList } from "./validation";
import { backfillTrackArtists, isPlaceholderArtistName } from "../services/artistBackfill";

/** Sleep timer: null = off, -1 = end of track, otherwise 1..1440 minutes. */
export function sanitizeSleepTimerMinutes(minutes: number | null): number | null | undefined {
  if (minutes === null || minutes === -1) return minutes;
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return undefined;
  const rounded = Math.round(minutes);
  // 0 used to show an "active" timer that never fired; huge values overflow
  // setTimeout's 32-bit delay and fire immediately.
  return rounded >= 1 && rounded <= 1440 ? rounded : undefined;
}

const safeSeconds = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** Player volume 0–1; non-finite input is rejected, out-of-range clamped. */
export function sanitizeVolume(volume: number): number | undefined {
  if (typeof volume !== "number" || !Number.isFinite(volume)) return undefined;
  return Math.max(0, Math.min(1, volume));
}

/** Largest context sanitised before windowing (liked cap is 2,000). */
const MAX_QUEUE_CONTEXT = 5_000;
/** History kept ahead of the selected track when windowing a long queue. */
const QUEUE_HISTORY_WINDOW = 100;

/**
 * Window a long queue to the queue cap around the selected track, keeping
 * some history for Previous and the rest ahead for Next. Short queues pass
 * through untouched.
 */
export function windowQueue<T>(queue: T[], selectedIndex: number): { queue: T[]; index: number } {
  if (queue.length <= LIMITS.queueTracks) return { queue, index: selectedIndex };
  const start = Math.max(
    0,
    Math.min(selectedIndex - QUEUE_HISTORY_WINDOW, queue.length - LIMITS.queueTracks)
  );
  return {
    queue: queue.slice(start, start + LIMITS.queueTracks),
    index: selectedIndex - start
  };
}
import type { MusicTrack } from "../types/music";
import type { DecodedAudioFormat } from "../services/audioEngine/types";

export type RepeatMode = "off" | "all" | "one";
export type StreamQuality = { label: "Lossless" | "Standard" | "HD" | "Unknown"; bitrateKbps: number | null; codec: string | null; note?: string; bitDepth?: number; sampleRateHz?: number };

type PlayerState = {
  currentTrack: MusicTrack | null;
  /** Incoming Automix track shown in UI from fade start; playback currentTrack promotes at fade end. */
  displayTrack: MusicTrack | null;
  setDisplayTrack: (track: MusicTrack | null) => void;
  currentQueueIndex: number;
  isPlaying: boolean;
  /**
   * The user's playback intent, as opposed to the lagging native isPlaying
   * flag. True from the moment a track is selected / Play is tapped until an
   * explicit pause, sleep-timer stop or playback error. Transport toggles
   * key off this so buffering playback can be paused and a double-tap
   * toggles twice instead of issuing play twice.
   */
  playbackIntent: boolean;
  isBuffering: boolean;
  playbackPosition: number;
  playbackDuration: number;
  playbackError: string | null;
  streamQuality: StreamQuality | null;
  decodedAudioFormat: DecodedAudioFormat | null;
  playbackRate: number;
  /** User volume 0–1, shared by every playback route and the slider. */
  volume: number;
  sleepTimerMinutes: number | null;
  /** Epoch ms when a timed sleep timer fires (null for off/end-of-track),
   *  so UI shows time remaining instead of the originally selected value. */
  sleepTimerEndsAt: number | null;
  queue: MusicTrack[];
  isShuffled: boolean;
  repeatMode: RepeatMode;
  setTrack: (track: MusicTrack, queue?: MusicTrack[], queueIndex?: number) => void;
  promoteCrossfadeTrack: (track: MusicTrack, positionSeconds?: number) => void;
  addTracksToQueue: (tracks: MusicTrack[]) => number;
  setPlaybackStatus: (status: { isPlaying: boolean; isBuffering: boolean; playbackPosition: number; playbackDuration: number; playbackError: string | null }) => void;
  setPlaybackError: (error: string | null) => void;
  setPlaybackIntent: (intent: boolean) => void;
  setStreamQuality: (quality: StreamQuality | null) => void;
  setDecodedAudioFormat: (format: DecodedAudioFormat | null) => void;
  setPlaybackRate: (rate: number) => void;
  setVolume: (volume: number) => void;
  setSleepTimerMinutes: (minutes: number | null) => void;
  removeFromQueue: (trackId: string) => void;
  removeQueueItemAt: (index: number) => void;
  moveQueueTrack: (from: number, to: number) => void;
  clearQueue: () => void;
  /** Full reset for clear-local-data: no track, no queue, no intent. */
  resetPlayer: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  /** Explicit setters for media-session repeat/shuffle commands. */
  setShuffle: (isShuffled: boolean) => void;
  setRepeatMode: (repeatMode: RepeatMode) => void;
};

export const usePlayerStore = create<PlayerState>((set) => ({
  currentTrack: null,
  displayTrack: null,
  setDisplayTrack: (track) => set({ displayTrack: track ? sanitizeTrack(track) : null }),
  currentQueueIndex: 0,
  isPlaying: false,
  playbackIntent: false,
  isBuffering: false,
  playbackPosition: 0,
  playbackDuration: 0,
  playbackError: null,
  streamQuality: null,
  decodedAudioFormat: null,
  playbackRate: 1,
  volume: 1,
  sleepTimerMinutes: null,
  sleepTimerEndsAt: null,
  queue: [],
  isShuffled: false,
  repeatMode: "off",
  setTrack: (track, queue, queueIndex) => {
    const cleanTrack = sanitizeTrack(track);
    if (!cleanTrack) return;
    track = cleanTrack;
    // Sanitise the FULL context first (liked lists run to 2,000 and
    // playlists to 1,000, both past the 500-track queue cap), keeping
    // intentional repeats, then window the queue around the selected
    // track. Truncating to the first 500 first made every track past
    // #500 unreachable in context: tapping #700 unshifted it ahead of
    // #1 and Next played the wrong song.
    // Backfill first, then drop placeholder-artist catalogue tracks from
    // the queue. The selected track itself is kept (repaired when a donor
    // exists) so a legacy stored copy cannot break playback outright.
    const sanitizedQueue = sanitizeTrackList(queue, MAX_QUEUE_CONTEXT, { allowDuplicates: true });
    const repairedQueue = backfillTrackArtists(sanitizedQueue, [track, ...sanitizedQueue]);
    track = backfillTrackArtists([track], repairedQueue)[0];
    const fullQueue = repairedQueue.filter(
      (item) => item.id === track.id || item.source === "local" || !isPlaceholderArtistName(item.artist)
    );
    if (fullQueue.length === 0) fullQueue.push(track);
    let selectedIndex = queueIndex !== undefined && Number.isInteger(queueIndex) &&
      queueIndex >= 0 && queueIndex < fullQueue.length && fullQueue[queueIndex]?.id === track.id
      ? queueIndex
      : fullQueue.findIndex((item) => item.id === track.id);
    if (selectedIndex < 0) {
      fullQueue.unshift(track);
      selectedIndex = 0;
    }
    const { queue: nextQueue, index: resolvedIndex } = windowQueue(fullQueue, selectedIndex);
    return set({
      currentTrack: track,
      displayTrack: null,
      currentQueueIndex: resolvedIndex,
      queue: nextQueue,
      isPlaying: false,
      playbackIntent: true,
      isBuffering: true,
      playbackPosition: 0,
      playbackDuration: safeSeconds(track.durationMs / 1000),
      playbackError: null,
      streamQuality: null,
      decodedAudioFormat: null
    });
  },
  addTracksToQueue: (tracks) => {
    let added = 0;
    set((state) => {
      const queue = [...state.queue];
      const knownIds = new Set(queue.map((track) => track.id));
      for (const rawTrack of tracks ?? []) {
        if (queue.length >= LIMITS.queueTracks) break;
        const raw = sanitizeTrack(rawTrack);
        if (!raw || knownIds.has(raw.id)) continue;
        const track = backfillTrackArtists([raw], [raw, ...queue])[0];
        if (track.source !== "local" && isPlaceholderArtistName(track.artist)) continue;
        queue.push(track);
        knownIds.add(track.id);
        added += 1;
      }
      return added > 0 ? { queue } : state;
    });
    return added;
  },
  promoteCrossfadeTrack: (track, positionSeconds) => set((state) => {
    const clean = sanitizeTrack(track);
    if (!clean) return state;
    track = clean;
    let index = state.queue.findIndex((item) => item.id === track.id);
    const queue = index >= 0 ? state.queue : [...state.queue, track];
    if (index < 0) index = queue.length - 1;
    return {
      currentTrack: track,
      displayTrack: null,
      currentQueueIndex: index,
      queue,
      playbackPosition: safeSeconds(positionSeconds ?? 0),
      playbackDuration: safeSeconds(track.durationMs / 1000),
      playbackError: null,
      streamQuality: null,
      decodedAudioFormat: null,
      isPlaying: true,
      playbackIntent: true,
      isBuffering: false
    };
  }),
  setPlaybackStatus: (status) => set((state) => {
    const playbackDuration = safeSeconds(status?.playbackDuration);
    const rawPosition = safeSeconds(status?.playbackPosition);
    return {
      isPlaying: status?.isPlaying === true,
      isBuffering: status?.isBuffering === true,
      playbackPosition: playbackDuration > 0 ? Math.min(rawPosition, playbackDuration) : rawPosition,
      // Keep a known duration when a status tick briefly reports 0/NaN.
      playbackDuration: playbackDuration > 0 ? playbackDuration : state.playbackDuration,
      playbackError: typeof status?.playbackError === "string" ? status.playbackError.slice(0, 500) : null
    };
  }),
  setPlaybackError: (error) => set({ playbackError: typeof error === "string" ? error.slice(0, 500) : null, isBuffering: false, isPlaying: false, playbackIntent: false }),
  setPlaybackIntent: (playbackIntent) => set({ playbackIntent: playbackIntent === true }),
  setStreamQuality: (streamQuality) => set({ streamQuality }),
  setDecodedAudioFormat: (decodedAudioFormat) => set((state) => {
    const previous = state.decodedAudioFormat;
    if (previous?.sampleRateHz === decodedAudioFormat?.sampleRateHz && previous?.channelCount === decodedAudioFormat?.channelCount && previous?.pcmEncoding === decodedAudioFormat?.pcmEncoding && previous?.bitDepth === decodedAudioFormat?.bitDepth) return state;
    return { decodedAudioFormat };
  }),
  setPlaybackRate: (playbackRate) => {
    if (!Number.isFinite(playbackRate)) return;
    set({ playbackRate: Math.max(0.5, Math.min(2, playbackRate)) });
  },
  setVolume: (volume) => {
    const clean = sanitizeVolume(volume);
    if (clean !== undefined) set({ volume: clean });
  },
  setSleepTimerMinutes: (sleepTimerMinutes) => {
    const clean = sanitizeSleepTimerMinutes(sleepTimerMinutes);
    if (clean !== undefined) {
      set({
        sleepTimerMinutes: clean,
        sleepTimerEndsAt: clean !== null && clean > 0 ? Date.now() + clean * 60_000 : null
      });
    }
  },
  removeFromQueue: (trackId) => set((state) => {
    const removedBeforeCurrent = state.queue.slice(0, state.currentQueueIndex)
      .filter((track) => track.id === trackId && track.id !== state.currentTrack?.id).length;
    const queue = state.queue.filter((track) => track.id !== trackId || track.id === state.currentTrack?.id);
    return {
      queue,
      currentQueueIndex: queue.length === 0 ? 0 : Math.max(0, Math.min(queue.length - 1, state.currentQueueIndex - removedBeforeCurrent))
    };
  }),
  removeQueueItemAt: (index) => set((state) => {
    if (!Number.isInteger(index) || index < 0 || index >= state.queue.length || index === state.currentQueueIndex) return state;
    return {
      queue: state.queue.filter((_, itemIndex) => itemIndex !== index),
      currentQueueIndex: index < state.currentQueueIndex ? state.currentQueueIndex - 1 : state.currentQueueIndex
    };
  }),
  moveQueueTrack: (from, to) => set((state) => {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length || from === to) return state;
    const queue = [...state.queue];
    const [moved] = queue.splice(from, 1);
    queue.splice(to, 0, moved);
    let currentQueueIndex = state.currentQueueIndex;
    if (currentQueueIndex === from) currentQueueIndex = to;
    else if (from < currentQueueIndex && to >= currentQueueIndex) currentQueueIndex -= 1;
    else if (from > currentQueueIndex && to <= currentQueueIndex) currentQueueIndex += 1;
    return { queue, currentQueueIndex };
  }),
  // "Clear" removes everything after the current track only. History
  // (tracks before the current index) stays, so Previous still works and
  // the queue copy ("keeps the current track, removes everything after
  // it") is true.
  clearQueue: () => set((state) => state.queue.length === 0 ? state : {
    queue: state.queue.slice(0, state.currentQueueIndex + 1),
    currentQueueIndex: state.currentQueueIndex
  }),
  resetPlayer: () => set({
    currentTrack: null,
    displayTrack: null,
    currentQueueIndex: 0,
    isPlaying: false,
    playbackIntent: false,
    isBuffering: false,
    playbackPosition: 0,
    playbackDuration: 0,
    playbackError: null,
    streamQuality: null,
    decodedAudioFormat: null,
    sleepTimerMinutes: null,
    sleepTimerEndsAt: null,
    queue: [],
    isShuffled: false,
    repeatMode: "off"
  }),
  toggleShuffle: () => set((state) => ({ isShuffled: !state.isShuffled })),
  cycleRepeat: () => set((state) => ({
    repeatMode: state.repeatMode === "off" ? "all" : state.repeatMode === "all" ? "one" : "off"
  })),
  setShuffle: (isShuffled) => set({ isShuffled: isShuffled === true }),
  setRepeatMode: (repeatMode) => set({
    repeatMode: repeatMode === "all" || repeatMode === "one" ? repeatMode : "off"
  })
}));

/** Whole minutes remaining on a timed sleep timer (ceil, min 1 while live). */
export function sleepTimerRemainingMinutes(endsAt: number | null, now: number = Date.now()): number | null {
  if (endsAt === null || !Number.isFinite(endsAt)) return null;
  const remainingMs = endsAt - now;
  if (remainingMs <= 0) return 0;
  return Math.max(1, Math.ceil(remainingMs / 60_000));
}
