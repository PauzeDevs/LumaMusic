import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { MusicTrack } from "../types/music";
import { persistedJSONStorage, STORE_MAX_BYTES } from "./persistedStorage";
import { boundedString, LIMITS, sanitizeStatsDays, type SanitizedDay, type SanitizedTrackStat } from "./validation";
import { usePreferencesStore } from "./preferences";
import { backfillTrackArtist, buildArtistIndex, type ArtistBearingTrack } from "../services/artistBackfill";
import { isCreditableArtistName } from "../services/artistCredits";

export type ListeningTrackStat = SanitizedTrackStat;
export type ListeningDay = SanitizedDay;
type StatsState = {
  days: Record<string, ListeningDay>;
  beginTrack: () => void;
  /** nowMs is injectable for tests; production callers omit it. */
  recordProgress: (track: MusicTrack, position: number, playing: boolean, nowMs?: number) => void;
  /** Heal placeholder-credit rows from credited copies (cross-store migration). */
  backfillArtists: (known: readonly ArtistBearingTrack[]) => void;
  clearStats: () => void;
};

/**
 * A "play" is counted only after real listening: 30s, or half the track for
 * short tracks. Instant skips, buffering starts and accidental taps no longer
 * inflate play counts, and pause/resume of the same session never recounts.
 */
export function playCountThresholdSeconds(durationMs: number): number {
  const durationSeconds = Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : 0;
  if (durationSeconds <= 0) return 30;
  return Math.min(30, Math.max(5, durationSeconds / 2));
}

let lastSample: { id: string; position: number; atMs: number } | null = null;
let pendingSeconds = 0;
let pendingTrack: MusicTrack | null = null;
let pendingDateKey: string | null = null;
let sessionTrackId: string | null = null;
let sessionSeconds = 0;
let sessionPlayCounted = false;
let suppressedTrackId: string | null = null;
// Batch state writes (and therefore persisted JSON writes): flushing every
// ~2s of playback rewrote the whole stats blob constantly.
const FLUSH_AFTER_SECONDS = 15;

const dateKey = (date = new Date()) => {
  const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, "0"), d = String(date.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
};

function trackMeta(track: MusicTrack): ListeningTrackStat {
  const extended = track as MusicTrack & { album?: string; albumTitle?: string };
  return {
    id: boundedString(track.id, 300),
    title: boundedString(track.title, 300, "Unknown title") || "Unknown title",
    artist: boundedString(track.artist, 300, "Unknown artist") || "Unknown artist",
    artwork: /^https:\/\//i.test(track.artwork ?? "") ? boundedString(track.artwork, 2048) : "",
    artistId: /^UC[A-Za-z0-9_-]{10,}$/.test(track.artistId ?? "") ? (track.artistId as string) : "",
    artistArtwork: /^https:\/\//i.test(track.artistArtwork ?? "") ? boundedString(track.artistArtwork, 2048) : "",
    genre: boundedString(track.genre, 120).trim(),
    album: boundedString(extended.albumTitle || extended.album, 300),
    seconds: 0,
    plays: 0
  };
}

type SetStats = (fn: (state: StatsState) => Partial<StatsState>) => void;

function applyDelta(set: SetStats, track: MusicTrack, key: string, seconds: number, countPlay: boolean) {
  if (!track.id || (seconds <= 0 && !countPlay)) return;
  set((state) => {
    const day = state.days[key] ?? { seconds: 0, plays: 0, tracks: {} };
    const existing = day.tracks[track.id];
    if (!existing && Object.keys(day.tracks).length >= LIMITS.statsTracksPerDay) return state;
    const row = existing ?? trackMeta(track);
    // Backfill artist identity onto rows recorded before it was captured,
    // so old stats gain the artist photo on their next play.
    const meta = existing ? trackMeta(track) : row;
    const nextRow = {
      ...row,
      // A credited replay heals a placeholder row ("Unknown Artist").
      artist: isCreditableArtistName(row.artist) ? row.artist : meta.artist,
      artistId: row.artistId || meta.artistId,
      artistArtwork: row.artistArtwork || meta.artistArtwork,
      seconds: Math.min(86_400, row.seconds + seconds),
      plays: row.plays + (countPlay ? 1 : 0)
    };
    const tracks = { ...day.tracks, [track.id]: nextRow };
    const nextDay: ListeningDay = {
      seconds: Math.min(86_400, Object.values(tracks).reduce((sum, item) => sum + item.seconds, 0)),
      plays: Object.values(tracks).reduce((sum, item) => sum + item.plays, 0),
      tracks
    };
    // Prune outside the retention window on every write.
    return { days: sanitizeStatsDays({ ...state.days, [key]: nextDay }) };
  });
}

function flushPending(set: SetStats) {
  if (!pendingTrack || pendingSeconds <= 0) return;
  const track = pendingTrack, seconds = pendingSeconds, key = pendingDateKey ?? dateKey();
  pendingTrack = null; pendingSeconds = 0; pendingDateKey = null;
  applyDelta(set, track, key, seconds, false);
}

export const useListeningStatsStore = create<StatsState>()(persist((set) => ({
  days: {},
  beginTrack: () => {
    flushPending(set);
    lastSample = null;
    sessionTrackId = null;
    sessionSeconds = 0;
    sessionPlayCounted = false;
    suppressedTrackId = null;
  },
  recordProgress: (track, position, playing, nowMs = Date.now()) => {
    // Stats/Re'cap module off: record nothing (existing history is kept).
    if (!usePreferencesStore.getState().statsEnabled) { lastSample = null; return; }
    if (!track || typeof track.id !== "string" || !track.id) return;
    if (!playing || !Number.isFinite(position) || position < 0) {
      flushPending(set);
      lastSample = null;
      // A real pause ends a clear-stats suppression, so a later resume of the
      // same track can be counted again. The session itself (and whether its
      // play was already counted) survives the pause.
      if (suppressedTrackId === track.id) suppressedTrackId = null;
      return;
    }
    if (suppressedTrackId === track.id) return;
    if (sessionTrackId !== track.id) {
      flushPending(set);
      sessionTrackId = track.id;
      sessionSeconds = 0;
      sessionPlayCounted = false;
      lastSample = null;
    }
    if (lastSample?.id === track.id) {
      const positionDelta = position - lastSample.position;
      const wallDelta = (nowMs - lastSample.atMs) / 1000;
      // Listening time is wall-clock time, cross-checked against position:
      // - 2x playback advances position 2s per wall second but is 1s of
      //   listening (position-seconds used to double-count it);
      // - background gaps between status ticks still count (a >2.5s
      //   position jump used to credit zero);
      // - seeks (position jump, little wall time), buffering (position
      //   frozen) and clock jumps credit ~nothing.
      // min(wall, 2*position) covers 0.5x-2x rates exactly.
      const credited = positionDelta > 0 && wallDelta > 0
        ? Math.min(wallDelta, positionDelta * 2)
        : 0;
      if (credited > 0) {
        const sampleDate = dateKey();
        if (pendingDateKey && pendingDateKey !== sampleDate) flushPending(set);
        pendingSeconds += credited;
        pendingTrack = track;
        pendingDateKey = sampleDate;
        sessionSeconds += credited;
        if (!sessionPlayCounted && sessionSeconds >= playCountThresholdSeconds(track.durationMs)) {
          sessionPlayCounted = true;
          applyDelta(set, track, sampleDate, 0, true);
        }
        if (pendingSeconds >= FLUSH_AFTER_SECONDS) flushPending(set);
      }
    }
    lastSample = { id: track.id, position, atMs: nowMs };
  },
  backfillArtists: (known) => {
    const index = buildArtistIndex(known);
    set((state) => {
      let changed = false;
      const days: Record<string, ListeningDay> = {};
      for (const [key, day] of Object.entries(state.days)) {
        const tracks: Record<string, ListeningTrackStat> = {};
        for (const [id, row] of Object.entries(day.tracks)) {
          const healed = backfillTrackArtist(row, index);
          if (healed !== row) changed = true;
          tracks[id] = healed;
        }
        days[key] = { ...day, tracks };
      }
      return changed ? { days } : state;
    });
  },
  clearStats: () => {
    // Suppress the currently playing track so the next status tick does not
    // immediately recreate the stats the user just cleared.
    suppressedTrackId = sessionTrackId;
    lastSample = null;
    pendingSeconds = 0;
    pendingTrack = null;
    pendingDateKey = null;
    sessionTrackId = null;
    sessionSeconds = 0;
    sessionPlayCounted = false;
    set({ days: {} });
  }
}), {
  name: "lumamusic-listening-stats-v1",
  storage: persistedJSONStorage("lumamusic-listening-stats-v1", STORE_MAX_BYTES.listeningStats),
  version: 1,
  migrate: (persisted) => ({ days: sanitizeStatsDays((persisted as { days?: unknown } | null)?.days) }),
  merge: (persisted, current) => ({
    ...current,
    days: sanitizeStatsDays((persisted as { days?: unknown } | null)?.days)
  }),
  partialize: (state) => ({ days: state.days })
}));
