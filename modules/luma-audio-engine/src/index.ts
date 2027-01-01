import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core";
import type { TransitionPlan } from "../../../services/automix";
import type {
  AudioEngineCapabilities,
  AudioEngineState,
  AudioEngineTrack,
  AudioLabConfiguration,
  AudioSourceKind,
} from "../../../services/audioEngine/types";

/**
 * Media-session transport routed through JS so intent, crossfade state and
 * the queue stay authoritative: lock screen / media card / headset /
 * Android Auto play, pause, seek, stop, next, previous, repeat, shuffle.
 */
export type NativeTransportControlEvent =
  | { action: "next" | "previous" | "play" | "pause" | "stop" }
  | { action: "seek"; positionSeconds: number }
  | { action: "repeat"; repeatMode: "off" | "all" | "one" }
  | { action: "shuffle"; shuffleEnabled: boolean };

type NativeAudioEventMap = {
  onStateChange: AudioEngineState;
  onCrossfadeComplete: { trackId: string; positionSeconds?: number };
  onCrossfadeCancelled: { trackId: string };
  onSleepTimerFired: Record<string, never>;
  onMediaItemRequested: { trackId: string };
  onTransportControlRequested: NativeTransportControlEvent;
};

type NativeAudioEngineModule = {
  getCapabilities(sourceKind: AudioSourceKind): Promise<AudioEngineCapabilities>;
  setLibraryCatalog(catalog: { likedTracks: Record<string, unknown>[]; recentTracks: Record<string, unknown>[]; localTracks: Record<string, unknown>[]; playlists: Record<string, unknown>[] }): Promise<void>;
  clearLibraryCatalog?(): Promise<void>;
  clearWebViewData?(): Promise<void>;
  completeMediaItemRequest(trackId: string): Promise<void>;
  failMediaItemRequest(trackId: string, message: string): Promise<void>;
  getState(): Promise<AudioEngineState>;
  load(track: AudioEngineTrack, startPositionSeconds?: number, autoPlay?: boolean): Promise<void>;
  pauseIfCurrentTrack(trackId: string): Promise<void>;
  prepareNext(track: AudioEngineTrack): Promise<void>;
  startCrossfade(durationSeconds: number, plan?: TransitionPlan | null): Promise<void>;
  cancelCrossfade(): Promise<void>;
  promoteCrossfade?(): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(positionSeconds: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  setAudioLab(configuration: AudioLabConfiguration): Promise<void>;
  setVolume(volume: number): Promise<void>;
  setSleepTimer(delayMs: number | null): Promise<void>;
  release(): Promise<void>;
  addListener<K extends keyof NativeAudioEventMap>(
    eventName: K,
    listener: (event: NativeAudioEventMap[K]) => void
  ): EventSubscription;
};

const nativeModule = requireOptionalNativeModule<NativeAudioEngineModule>("LumaAudioEngine");


export const isNativeAudioEngineAvailable = Boolean(nativeModule);

export async function setNativeAudioLibraryCatalog(catalog: { likedTracks: Record<string, unknown>[]; recentTracks: Record<string, unknown>[]; localTracks: Record<string, unknown>[]; playlists: Record<string, unknown>[] }): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.setLibraryCatalog(catalog);
}

/** Clear-local-data: persisted Android Auto catalog, synchronously. */
export async function clearNativeAudioLibraryCatalog(): Promise<void> {
  if (!nativeModule?.clearLibraryCatalog) return;
  return nativeModule.clearLibraryCatalog();
}

/** Clear-local-data: WebView cookies, DOM storage and cache. */
export async function clearNativeWebViewData(): Promise<void> {
  if (!nativeModule?.clearWebViewData) return;
  return nativeModule.clearWebViewData();
}

export async function completeNativeAudioMediaItemRequest(trackId: string): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.completeMediaItemRequest(trackId);
}

/** Fail a pending Android Auto request immediately instead of letting the
 * native side hang until its timeout when resolution fails / track missing. */
export async function failNativeAudioMediaItemRequest(trackId: string, message: string): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.failMediaItemRequest(trackId, message);
}

export async function getNativeAudioEngineCapabilities(sourceKind: AudioSourceKind): Promise<AudioEngineCapabilities> {
  if (!nativeModule) {
    return { nativePlayback: false, equalizer: false, limiter: false, reverb: false, spatial: false, audioTap: false, sourceKind, reasonUnavailable: "Native audio engine is not installed in this build." };
  }
  return nativeModule.getCapabilities(sourceKind);
}

export async function getNativeAudioEngineState(): Promise<AudioEngineState> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.getState();
}

/**
 * Load a track into the native deck. autoPlay is the JS playback intent at
 * load time: the deck must not arm playWhenReady for a track the user has
 * already paused during stream resolution (audible burst on ready).
 */
export async function loadNativeAudioTrack(track: AudioEngineTrack, startPositionSeconds = 0, autoPlay = true): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.load(track, startPositionSeconds, autoPlay);
}

/**
 * Pause the native deck only if it still holds `trackId`. A superseded
 * load request uses this so its armed deck cannot burst audibly, without
 * pausing a newer track that has already replaced it.
 */
export async function pauseNativeAudioIfCurrentTrack(trackId: string): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.pauseIfCurrentTrack(trackId);
}

export async function prepareNativeNextTrack(track: AudioEngineTrack): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.prepareNext(track);
}

export async function startNativeAudioCrossfade(durationSeconds: number, plan?: TransitionPlan | null): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.startCrossfade(durationSeconds, plan ?? null);
}

export async function cancelNativeAudioCrossfade(): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.cancelCrossfade();
}

/**
 * Finish an in-flight crossfade immediately by promoting the incoming
 * deck. Seek/Previous during Automix use this so they act on the track
 * the UI is showing instead of the outgoing deck.
 */
export async function promoteNativeAudioCrossfade(): Promise<void> {
  if (!nativeModule?.promoteCrossfade) throw new Error("Native crossfade promotion is not available in this build.");
  return nativeModule.promoteCrossfade();
}

export async function playNativeAudio(): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.play();
}

export async function pauseNativeAudio(): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.pause();
}

export async function seekNativeAudio(positionSeconds: number): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.seekTo(positionSeconds);
}

export async function setNativeAudioPlaybackRate(rate: number): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.setPlaybackRate(rate);
}

export async function setNativeAudioLab(configuration: AudioLabConfiguration): Promise<void> {
  if (!nativeModule) throw new Error("Native audio engine is not installed in this build.");
  return nativeModule.setAudioLab(configuration);
}

export async function setNativeAudioVolume(volume: number): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.setVolume(volume);
}

export async function setNativeSleepTimer(delayMs: number | null): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.setSleepTimer(delayMs);
}

export async function releaseNativeAudioEngine(): Promise<void> {
  if (nativeModule) await nativeModule.release();
}

export function addNativeAudioStateListener(listener: (state: AudioEngineState) => void): EventSubscription | null {
  if (!nativeModule) return null;
  return nativeModule.addListener("onStateChange", listener);
}

export function addNativeAudioCrossfadeCompleteListener(listener: (event: { trackId: string; positionSeconds?: number }) => void): EventSubscription | null {
  if (!nativeModule) return null;
  return nativeModule.addListener("onCrossfadeComplete", listener);
}

export function addNativeAudioCrossfadeCancelledListener(listener: (event: { trackId: string }) => void): EventSubscription | null {
  if (!nativeModule) return null;
  return nativeModule.addListener("onCrossfadeCancelled", listener);
}

export function addNativeAudioSleepTimerFiredListener(listener: () => void): EventSubscription | null {
  if (!nativeModule) return null;
  return nativeModule.addListener("onSleepTimerFired", listener);
}

export function addNativeAudioMediaItemRequestedListener(listener: (event: { trackId: string }) => void): EventSubscription | null {
  if (!nativeModule) return null;
  return nativeModule.addListener("onMediaItemRequested", listener);
}

export function addNativeAudioTransportControlListener(listener: (event: NativeTransportControlEvent) => void): EventSubscription | null {
  if (!nativeModule) return null;
  return nativeModule.addListener("onTransportControlRequested", listener);
}
