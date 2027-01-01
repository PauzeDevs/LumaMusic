import type { MusicTrack } from "../types/music";
// Lazy requires: static imports would pull React Native / SecureStore into
// unit tests and the prefetch queue must stay loadable anywhere.
/* eslint-disable @typescript-eslint/no-require-imports */
const loadResolver = (): PrefetchResolver =>
  (track) => require("./youtubePlayback").resolveYouTubeMusicAudio(track);
const dataSaverEnabled = (): boolean => {
  try {
    return require("../store/preferences").usePreferencesStore.getState().dataSaverEnabled === true;
  } catch {
    return false;
  }
};

/**
 * Stream-URL prefetch for likely taps: visible rows, press-in, queue next.
 * Resolution coalesces with the foreground tap (same in-flight promise) and
 * lands in the TTL stream cache, so a prefetched tap skips extraction
 * entirely — that is the <0.5s tap-to-sound path. Bounded concurrency and
 * queue so scrolling a list never floods the extractor or the network;
 * Data Saver disables prefetch (it exists to avoid exactly this traffic).
 */

const MAX_CONCURRENT = 2;
const MAX_QUEUED = 12;

type Job = { track: MusicTrack; priority: number };

const queued: Job[] = [];
const queuedIds = new Set<string>();
const activeIds = new Set<string>();
let running = 0;

/** Injectable for tests. */
export type PrefetchResolver = (track: MusicTrack) => Promise<unknown>;
let resolver: PrefetchResolver = loadResolver();
export function setPrefetchResolverForTests(next: PrefetchResolver | null): void {
  resolver = next ?? loadResolver();
}

function pump(): void {
  while (running < MAX_CONCURRENT && queued.length > 0) {
    queued.sort((a, b) => b.priority - a.priority);
    const job = queued.shift() as Job;
    queuedIds.delete(job.track.id);
    activeIds.add(job.track.id);
    running += 1;
    void Promise.resolve()
      .then(() => resolver(job.track))
      .catch(() => undefined) // prefetch failure is silent; tap retries live
      .finally(() => {
        activeIds.delete(job.track.id);
        running -= 1;
        pump();
      });
  }
}

/**
 * Queue a track's stream resolution. Higher priority runs first
 * (press-in > queue-next > visible row). Returns false when skipped
 * (local track, Data Saver, duplicate, queue full).
 */
export function prefetchTrackStream(track: MusicTrack | null | undefined, priority = 0): boolean {
  if (!track || track.source !== "youtube_music") return false;
  if (dataSaverEnabled()) return false;
  if (queuedIds.has(track.id) || activeIds.has(track.id)) return false;
  if (queued.length >= MAX_QUEUED) {
    // Keep the most likely taps: drop the lowest-priority queued job only
    // if this one outranks it.
    const lowest = queued.reduce((min, job) => Math.min(min, job.priority), Number.POSITIVE_INFINITY);
    if (priority <= lowest) return false;
    const dropIndex = queued.findIndex((job) => job.priority === lowest);
    queuedIds.delete(queued[dropIndex].track.id);
    queued.splice(dropIndex, 1);
  }
  queued.push({ track, priority });
  queuedIds.add(track.id);
  pump();
  return true;
}

export function prefetchVisibleTracks(tracks: readonly MusicTrack[], limit = 6): number {
  let accepted = 0;
  for (const track of tracks.slice(0, Math.max(0, limit))) {
    if (prefetchTrackStream(track, 1)) accepted += 1;
  }
  return accepted;
}

/** Test/diagnostic snapshot. */
export function prefetchQueueState(): { queued: number; running: number } {
  return { queued: queued.length, running };
}

export function clearPrefetchQueue(): void {
  queued.length = 0;
  queuedIds.clear();
}
