import AsyncStorage from "@react-native-async-storage/async-storage";
import { sanitizeBpm, sanitizeEnergy, toCamelot } from "./automix";
import type { MusicTrack } from "../types/music";

/**
 * On-device catalogue of measured track audio features.
 *
 * The YouTube Music catalogue provides no BPM/key/energy, so Automix used
 * to plan every transition with null features and beatmatching never
 * happened. Features are now measured from decoded PCM (outgoing deck
 * while it plays, incoming deck during muted pre-analysis) and remembered
 * here, keyed by track id and video id, so a song analysed once is known
 * on every later play. Musical key is only stored when a source actually
 * provides one — there is no key detector, and none is invented.
 * The key is in PERSISTED_STORE_KEYS so "clear local data" wipes it too.
 */
export const TRACK_AUDIO_FEATURES_KEY = "lumamusic-track-audio-features-v1";
export const MAX_TRACK_AUDIO_FEATURES = 500;

export type StoredTrackAudioFeatures = {
  bpm?: number;
  musicalKey?: string;
  energy?: number;
  updatedAt: number;
};

export type MeasuredTrackAudioFeatures = {
  bpm?: number | null;
  musicalKey?: string | null;
  energy?: number | null;
};

function sanitizeEntry(value: unknown): StoredTrackAudioFeatures | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const bpm = sanitizeBpm(typeof record.bpm === "number" ? record.bpm : null);
  const energy = sanitizeEnergy(typeof record.energy === "number" ? record.energy : null);
  const musicalKey = typeof record.musicalKey === "string" && toCamelot(record.musicalKey)
    ? record.musicalKey.trim().slice(0, 24)
    : null;
  if (bpm === null && energy === null && !musicalKey) return null;
  const updatedAt = Number(record.updatedAt);
  return {
    ...(bpm !== null ? { bpm } : {}),
    ...(musicalKey ? { musicalKey } : {}),
    ...(energy !== null ? { energy } : {}),
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0
  };
}

/** Validate a persisted catalogue; newest entries win the size cap. */
export function sanitizeTrackAudioFeaturesCatalogue(
  value: unknown
): Record<string, StoredTrackAudioFeatures> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries: [string, StoredTrackAudioFeatures][] = [];
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!key || key.length > 200) continue;
    const entry = sanitizeEntry(raw);
    if (entry) entries.push([key, entry]);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const catalogue: Record<string, StoredTrackAudioFeatures> = {};
  for (const [key, entry] of entries.slice(0, MAX_TRACK_AUDIO_FEATURES)) catalogue[key] = entry;
  return catalogue;
}

/**
 * Merge a fresh measurement into a stored entry. Returns null when the
 * measurement adds nothing material (same BPM within 1, same energy
 * within 0.02), so the 4x/sec native state ticks do not rewrite storage.
 */
export function mergeMeasuredTrackAudioFeatures(
  existing: StoredTrackAudioFeatures | null | undefined,
  measured: MeasuredTrackAudioFeatures,
  nowMs: number
): StoredTrackAudioFeatures | null {
  const bpm = sanitizeBpm(measured.bpm);
  const energy = sanitizeEnergy(measured.energy);
  const musicalKey = measured.musicalKey && toCamelot(measured.musicalKey)
    ? measured.musicalKey.trim().slice(0, 24)
    : null;
  if (bpm === null && energy === null && !musicalKey) return null;
  const bpmChanged = bpm !== null && (existing?.bpm === undefined || Math.abs(existing.bpm - bpm) >= 1);
  const energyChanged = energy !== null &&
    (existing?.energy === undefined || Math.abs(existing.energy - energy) >= 0.02);
  const keyChanged = Boolean(musicalKey && existing?.musicalKey !== musicalKey);
  if (existing && !bpmChanged && !energyChanged && !keyChanged) return null;
  return {
    ...(existing?.bpm !== undefined || bpm !== null ? { bpm: bpm ?? existing?.bpm } : {}),
    ...(musicalKey || existing?.musicalKey ? { musicalKey: musicalKey ?? existing?.musicalKey } : {}),
    ...(existing?.energy !== undefined || energy !== null ? { energy: energy ?? existing?.energy } : {}),
    updatedAt: nowMs
  };
}

/** Every id a track may be catalogued under (queue id, video id, source id). */
export function trackAudioFeatureKeys(track: Pick<MusicTrack, "id" | "youtubeVideoId" | "sourceTrackId">): string[] {
  const keys = [track.id, track.youtubeVideoId, track.sourceTrackId?.replace(/^youtube:/i, "")]
    .filter((key): key is string => typeof key === "string" && key.length > 0 && key.length <= 200);
  return [...new Set(keys)];
}

let catalogue: Record<string, StoredTrackAudioFeatures> = {};
let loadPromise: Promise<void> | null = null;
let persistPromise: Promise<void> = Promise.resolve();

export function loadTrackAudioFeatures(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const raw = await AsyncStorage.getItem(TRACK_AUDIO_FEATURES_KEY);
        const stored = raw ? sanitizeTrackAudioFeaturesCatalogue(JSON.parse(raw) as unknown) : {};
        // Measurements recorded before the load finished are newer; keep them.
        catalogue = { ...stored, ...catalogue };
      } catch {
        // A corrupt catalogue must never block playback or Automix.
      }
    })();
  }
  return loadPromise;
}

/** Synchronous lookup for the planner; call loadTrackAudioFeatures() early. */
export function getCachedTrackAudioFeatures(
  track: Pick<MusicTrack, "id" | "youtubeVideoId" | "sourceTrackId">
): StoredTrackAudioFeatures | null {
  for (const key of trackAudioFeatureKeys(track)) {
    const entry = catalogue[key];
    if (entry) return entry;
  }
  return null;
}

/**
 * Remember measured features for a track (first play or muted incoming
 * analysis). Best-effort: storage failures never surface to playback.
 */
export function recordMeasuredTrackAudioFeatures(
  track: Pick<MusicTrack, "id" | "youtubeVideoId" | "sourceTrackId">,
  measured: MeasuredTrackAudioFeatures,
  nowMs: number = Date.now()
): StoredTrackAudioFeatures | null {
  const keys = trackAudioFeatureKeys(track);
  if (keys.length === 0) return null;
  const merged = mergeMeasuredTrackAudioFeatures(getCachedTrackAudioFeatures(track), measured, nowMs);
  if (!merged) return getCachedTrackAudioFeatures(track);
  for (const key of keys) catalogue[key] = merged;
  catalogue = sanitizeTrackAudioFeaturesCatalogue(catalogue);
  const snapshot = catalogue;
  persistPromise = persistPromise.then(async () => {
    try {
      await AsyncStorage.setItem(TRACK_AUDIO_FEATURES_KEY, JSON.stringify(snapshot));
    } catch {
      // Remembering features is a convenience; playback comes first.
    }
  });
  return merged;
}

export async function clearTrackAudioFeatures(): Promise<void> {
  catalogue = {};
  loadPromise = null;
  try {
    await AsyncStorage.removeItem(TRACK_AUDIO_FEATURES_KEY);
  } catch {
    // Clear-local-data also removes the key via PERSISTED_STORE_KEYS.
  }
}
