import { toRelativeManagedPath } from "../services/localStorage";
import { validateModuleManifest, type ModuleManifest, type ModulePermission } from "../services/moduleManifest";
import type { MusicTrack } from "../types/music";
import { backfillTrackArtists, buildArtistIndex, backfillTrackArtist } from "../services/artistBackfill";
import { isCreditableArtistName } from "../services/artistCredits";

/**
 * Shape validation for everything read back from AsyncStorage.
 *
 * Persisted JSON is untrusted input: it can be truncated, hand-edited,
 * restored from another app version, or written by an older build with a
 * different shape. Every persisted store runs its state through one of these
 * sanitizers on rehydrate (and on migration), so a corrupt or hostile payload
 * degrades to defaults/clamped values instead of crashing screens or
 * resurrecting values the setters would never accept (NaN, unknown enums,
 * unbounded arrays, absolute container paths, ...).
 *
 * All functions are pure and total: they never throw.
 */

export const LIMITS = {
  likedTracks: 2_000,
  recentTracks: 30,
  localTracks: 2_000,
  playlists: 200,
  tracksPerPlaylist: 1_000,
  customLooks: 50,
  userModules: 100,
  extensions: 50,
  installedModules: 100,
  statsDays: 365,
  statsTracksPerDay: 500,
  queueTracks: 500,
  favouriteArtists: 200
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function boundedString(value: unknown, maxLength: number, fallback = ""): string {
  return typeof value === "string" ? value.slice(0, maxLength) : fallback;
}

export function clampedNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

const TRACK_SOURCES = ["youtube_music", "local"] as const;
// Dead sources from older builds: no playback route exists for them, so a
// persisted entry carrying one is dropped rather than relabelled as a
// playable YouTube Music track.
const DEAD_TRACK_SOURCES = new Set(["mock", "audius"]);

function safeArtwork(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048) return "";
  if (value === "") return "";
  if (/^https:\/\//i.test(value)) return value;
  // Playlist covers chosen from the device are managed relative paths.
  return toRelativeManagedPath(value) ?? "";
}

/** Returns a clean track, or null when the entry is not usable at all. */
export function sanitizeTrack(value: unknown): MusicTrack | null {
  if (!isRecord(value)) return null;
  const id = boundedString(value.id, 300);
  if (!id) return null;
  if (typeof value.source === "string" && DEAD_TRACK_SOURCES.has(value.source)) return null;
  const source = oneOf(value.source, TRACK_SOURCES, "youtube_music");
  const track: MusicTrack = {
    id,
    title: boundedString(value.title, 300, "Unknown title") || "Unknown title",
    artist: boundedString(value.artist, 300, "Unknown artist") || "Unknown artist",
    artwork: safeArtwork(value.artwork),
    durationMs: Math.round(clampedNumber(value.durationMs, 0, 24 * 60 * 60 * 1000, 0)),
    source
  };
  const sourceTrackId = boundedString(value.sourceTrackId, 300);
  if (sourceTrackId) track.sourceTrackId = sourceTrackId;
  const youtubeVideoId = boundedString(value.youtubeVideoId, 64);
  if (/^[A-Za-z0-9_-]{6,64}$/.test(youtubeVideoId)) track.youtubeVideoId = youtubeVideoId;
  const youtubeUrl = boundedString(value.youtubeUrl, 2048);
  if (/^https:\/\/(www\.|music\.)?youtube\.com\//i.test(youtubeUrl)) track.youtubeUrl = youtubeUrl;
  if (typeof value.isStreamable === "boolean") track.isStreamable = value.isStreamable;
  const permalink = boundedString(value.permalink, 2048);
  if (/^https:\/\//i.test(permalink)) track.permalink = permalink;
  const genre = boundedString(value.genre, 120);
  if (genre) track.genre = genre;
  const artistId = boundedString(value.artistId, 64);
  if (/^UC[A-Za-z0-9_-]{10,}$/.test(artistId)) track.artistId = artistId;
  const artistArtwork = safeArtwork(value.artistArtwork);
  if (/^https:\/\//i.test(artistArtwork)) track.artistArtwork = artistArtwork;
  const album = boundedString(value.album ?? value.albumTitle, 300);
  if (album) track.album = album;
  if (typeof value.bpm === "number" && Number.isFinite(value.bpm) && value.bpm >= 40 && value.bpm <= 240) track.bpm = value.bpm;
  const musicalKey = boundedString(value.musicalKey, 24);
  if (musicalKey) track.musicalKey = musicalKey;
  if (typeof value.energy === "number" && Number.isFinite(value.energy)) track.energy = Math.max(0, Math.min(1, value.energy));
  if (typeof value.playCount === "number" && Number.isFinite(value.playCount)) {
    track.playCount = Math.max(0, Math.min(1e12, Math.round(value.playCount)));
  }
  if (source === "local") {
    // Only managed relative paths survive; absolute container URIs from older
    // builds are normalized, everything else makes the entry unplayable.
    const localUri = toRelativeManagedPath(value.localUri);
    if (!localUri || !localUri.startsWith("music/")) return null;
    track.localUri = localUri;
  }
  return track;
}

export function sanitizeTrackList(
  value: unknown,
  limit: number,
  options?: { allowDuplicates?: boolean }
): MusicTrack[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tracks: MusicTrack[] = [];
  for (const entry of value) {
    if (tracks.length >= limit) break;
    const track = sanitizeTrack(entry);
    if (!track) continue;
    // Playlists and queues may intentionally contain the same track more
    // than once; liked/local/recent lists are sets and stay deduped.
    if (!options?.allowDuplicates) {
      if (seen.has(track.id)) continue;
      seen.add(track.id);
    }
    tracks.push(track);
  }
  return tracks;
}

export type SanitizedFavouriteArtist = { id: string; name: string; artwork: string };

export function sanitizeFavouriteArtists(value: unknown): SanitizedFavouriteArtist[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const artists: SanitizedFavouriteArtist[] = [];
  for (const entry of value) {
    if (artists.length >= LIMITS.favouriteArtists) break;
    // Legacy builds stored bare artist-id strings; accept them so the
    // one-time migration can merge them instead of dropping favourites.
    const record = typeof entry === "string" ? { id: entry } : entry;
    if (!isRecord(record)) continue;
    const id = boundedString(record.id, 300).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    artists.push({
      id,
      name: boundedString(record.name, 300).trim(),
      artwork: safeArtwork(record.artwork)
    });
  }
  return artists;
}

export type SanitizedPlaylist = {
  id: string;
  name: string;
  tracks: MusicTrack[];
  createdAt: number;
  description?: string;
  coverUri?: string;
};

export function sanitizePlaylists(value: unknown): SanitizedPlaylist[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const playlists: SanitizedPlaylist[] = [];
  for (const entry of value) {
    if (playlists.length >= LIMITS.playlists) break;
    if (!isRecord(entry)) continue;
    const id = boundedString(entry.id, 200);
    const name = boundedString(entry.name, 120).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const playlist: SanitizedPlaylist = {
      id,
      name,
      tracks: sanitizeTrackList(entry.tracks, LIMITS.tracksPerPlaylist, { allowDuplicates: true }),
      createdAt: clampedNumber(entry.createdAt, 0, Date.now() + 86_400_000, 0)
    };
    const description = boundedString(entry.description, 100);
    if (description) playlist.description = description;
    const cover = typeof entry.coverUri === "string" ? safeArtwork(entry.coverUri) : "";
    if (cover) playlist.coverUri = cover;
    playlists.push(playlist);
  }
  return playlists;
}

export function sanitizeLibrary(value: unknown) {
  const state = isRecord(value) ? value : {};
  const likedTracks = sanitizeTrackList(state.likedTracks, LIMITS.likedTracks);
  const recentTracks = sanitizeTrackList(state.recentTracks, LIMITS.recentTracks);
  const localTracks = sanitizeTrackList(state.localTracks, LIMITS.localTracks).filter(
    (track) => track.source === "local"
  );
  const playlists = sanitizePlaylists(state.playlists);
  // Migration: heal placeholder credits ("Unknown Artist") from a credited
  // copy of the same song stored anywhere in the library, so stored rows
  // stop surfacing as an artist on Home (hero/Essentials).
  const known = [...likedTracks, ...recentTracks, ...localTracks, ...playlists.flatMap((pl) => pl.tracks)];
  // Backfill first, then drop: unrepairable placeholder catalogue tracks
  // do not stay in history/likes/playlists. Local files are exempt.
  const credited = (tracks: MusicTrack[]) =>
    backfillTrackArtists(tracks, known).filter((t) => t.source === "local" || isCreditableArtistName(t.artist));
  return {
    likedTracks: credited(likedTracks),
    recentTracks: credited(recentTracks),
    localTracks: backfillTrackArtists(localTracks, known),
    playlists: playlists.map((playlist) => ({ ...playlist, tracks: credited(playlist.tracks) })),
    favouriteArtists: sanitizeFavouriteArtists(state.favouriteArtists).filter(
      (artist) => !artist.name || isCreditableArtistName(artist.name)
    )
  };
}

export const PREFERENCE_ENUMS = {
  progressBarStyle: ["apple", "classic", "waveform"],
  reverbPreset: ["off", "room", "studio", "hall"],
  accentTheme: ["red", "violet", "blue", "green", "amber", "rose", "arctic", "mono"],
  appearanceMode: ["system", "light", "dark"],
  motionStyle: ["full", "subtle", "off"],
  playerStyle: ["standard", "vinyl", "poster", "compact"],
  surfaceStyle: ["liquid", "frosted", "clear", "matte"],
  themeModule: ["default", "vitroglass", "kanso", "bitglass"],
  audioQuality: ["standard", "high", "very_high", "lossless"],
  lyricsProvider: ["auto", "lrclib", "lyrics-ovh"]
} as const;

export function sanitizePreferences(value: unknown) {
  const state = isRecord(value) ? value : {};
  const bands = Array.isArray(state.equalizerBands) ? state.equalizerBands : [];
  return {
    progressBarStyle: oneOf(state.progressBarStyle, PREFERENCE_ENUMS.progressBarStyle, "apple"),
    spatialBalance: clampedNumber(state.spatialBalance, -1, 1, 0),
    reverbPreset: oneOf(state.reverbPreset, PREFERENCE_ENUMS.reverbPreset, "off"),
    equalizerEnabled: state.equalizerEnabled === true,
    equalizerBands: [0, 1, 2, 3, 4].map((index) => clampedNumber(bands[index], -12, 12, 0)),
    preampDb: clampedNumber(state.preampDb, -12, 6, 0),
    limiterEnabled: state.limiterEnabled === true,
    spatialAudioEnabled: state.spatialAudioEnabled === true,
    accentTheme: oneOf(state.accentTheme, PREFERENCE_ENUMS.accentTheme, "red"),
    appearanceMode: oneOf(state.appearanceMode, PREFERENCE_ENUMS.appearanceMode, "dark"),
    motionStyle: oneOf(state.motionStyle, PREFERENCE_ENUMS.motionStyle, "full"),
    compactRows: state.compactRows === true,
    playerStyle: oneOf(state.playerStyle, PREFERENCE_ENUMS.playerStyle, "standard"),
    surfaceStyle: oneOf(state.surfaceStyle, PREFERENCE_ENUMS.surfaceStyle, "matte"),
    themeModule: oneOf(state.themeModule, PREFERENCE_ENUMS.themeModule, "default"),
    animationIntensity: clampedNumber(state.animationIntensity, 0, 100, 65),
    autoCrossfadeEnabled: state.autoCrossfadeEnabled === true,
    crossfadeDurationSeconds: clampedNumber(state.crossfadeDurationSeconds, 1, 12, 5),
    dataSaverEnabled: state.dataSaverEnabled === true,
    audioQuality: oneOf(state.audioQuality, PREFERENCE_ENUMS.audioQuality, "standard"),
    lyricsProvider: oneOf(state.lyricsProvider, PREFERENCE_ENUMS.lyricsProvider, "auto"),
    lyricsSyncOffsetMs: Math.round(clampedNumber(state.lyricsSyncOffsetMs, -10_000, 10_000, 0) / 250) * 250,
    profileName: boundedString(state.profileName, 40).trim(),
    // Feature modules default on; only an explicit stored false turns one off.
    lyricsEnabled: state.lyricsEnabled !== false,
    musicVideoEnabled: state.musicVideoEnabled !== false,
    statsEnabled: state.statsEnabled !== false,
    // Muzo lossless is opt-in (needs the user's own API key): only an
    // explicit stored true enables it. The key itself is never persisted
    // here — it lives in the platform keystore (services/muzoKeyStore).
    muzoEnabled: state.muzoEnabled === true,
    muzoWifiOnly: state.muzoWifiOnly === true,
    automixEnabled: state.automixEnabled === true,
    automixDurationSeconds: clampedNumber(state.automixDurationSeconds, 6, 12, 8),
    automixAiEnabled: state.automixAiEnabled === true,
    automixAiModel: boundedString(state.automixAiModel, 120).trim() || "openai/gpt-4o-mini",
    // Autoplay defaults ON (existing Up Next behaviour); explicit false stops it.
    autoplayEnabled: state.autoplayEnabled !== false
  };
}


export type SanitizedCustomLook = {
  id: string;
  name: string;
  accent: (typeof PREFERENCE_ENUMS.accentTheme)[number];
  surface: (typeof PREFERENCE_ENUMS.surfaceStyle)[number];
  playerStyle?: (typeof PREFERENCE_ENUMS.playerStyle)[number];
};
export type SanitizedUserModule = { id: string; name: string; detail: string; createdAt: number };
export type SanitizedExtension = {
  manifest: ModuleManifest;
  approvedPermissions: ModulePermission[];
  installedAt: number;
};

export function sanitizeCustomization(value: unknown) {
  const state = isRecord(value) ? value : {};
  const installedModules: string[] = [];
  if (Array.isArray(state.installedModules)) {
    for (const entry of state.installedModules) {
      const id = boundedString(entry, 200);
      if (id && !installedModules.includes(id) && installedModules.length < LIMITS.installedModules) {
        installedModules.push(id);
      }
    }
  }
  const customLooks: SanitizedCustomLook[] = [];
  if (Array.isArray(state.customLooks)) {
    const seen = new Set<string>();
    for (const entry of state.customLooks) {
      if (customLooks.length >= LIMITS.customLooks || !isRecord(entry)) continue;
      const id = boundedString(entry.id, 200);
      const name = boundedString(entry.name, 80).trim();
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const look: SanitizedCustomLook = {
        id,
        name,
        accent: oneOf(entry.accent, PREFERENCE_ENUMS.accentTheme, "red"),
        surface: oneOf(entry.surface, PREFERENCE_ENUMS.surfaceStyle, "matte")
      };
      if (entry.playerStyle !== undefined) {
        look.playerStyle = oneOf(entry.playerStyle, PREFERENCE_ENUMS.playerStyle, "standard");
      }
      customLooks.push(look);
    }
  }
  const userModules: SanitizedUserModule[] = [];
  if (Array.isArray(state.userModules)) {
    const seen = new Set<string>();
    for (const entry of state.userModules) {
      if (userModules.length >= LIMITS.userModules || !isRecord(entry)) continue;
      const id = boundedString(entry.id, 200);
      const name = boundedString(entry.name, 80).trim();
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      userModules.push({
        id,
        name,
        detail: boundedString(entry.detail, 300),
        createdAt: clampedNumber(entry.createdAt, 0, Date.now() + 86_400_000, 0)
      });
    }
  }
  const extensions: SanitizedExtension[] = [];
  if (Array.isArray(state.extensions)) {
    const seen = new Set<string>();
    for (const entry of state.extensions) {
      if (extensions.length >= LIMITS.extensions || !isRecord(entry)) continue;
      let manifest: ModuleManifest;
      try {
        // Declarative modules can no longer request library/queue/network
        // permissions (nothing enforces them). A module installed by an
        // older build that requested them survives rehydration with those
        // legacy permissions stripped — and therefore unapproved below —
        // instead of vanishing; new installs are still rejected outright
        // by validateModuleManifest at install time.
        const persisted = isRecord(entry.manifest)
          ? { ...entry.manifest, permissions: [] }
          : entry.manifest;
        manifest = validateModuleManifest(persisted);
      } catch {
        continue; // A tampered manifest loses the extension, not the app.
      }
      if (seen.has(manifest.id)) continue;
      seen.add(manifest.id);
      const approved = Array.isArray(entry.approvedPermissions) ? entry.approvedPermissions : [];
      extensions.push({
        manifest,
        // Approved permissions can never exceed what the manifest requests.
        approvedPermissions: manifest.permissions.filter((permission) => approved.includes(permission)),
        installedAt: clampedNumber(entry.installedAt, 0, Date.now() + 86_400_000, 0)
      });
    }
  }
  return { installedModules, customLooks, userModules, extensions };
}

export type SanitizedTrackStat = {
  id: string;
  title: string;
  artist: string;
  artwork: string;
  /** Artist channel id / photo captured with the stat; "" for rows recorded before they existed. */
  artistId: string;
  artistArtwork: string;
  genre: string;
  album: string;
  seconds: number;
  plays: number;
};
export type SanitizedDay = { seconds: number; plays: number; tracks: Record<string, SanitizedTrackStat> };

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateKey(key: string, now = new Date()): boolean {
  if (!DATE_KEY.test(key)) return false;
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return false;
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (LIMITS.statsDays - 1));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return date >= cutoff && date <= today;
}

export function sanitizeStatsDays(value: unknown, now = new Date()): Record<string, SanitizedDay> {
  if (!isRecord(value)) return {};
  const days: Record<string, SanitizedDay> = {};
  for (const key of Object.keys(value).sort()) {
    if (!isValidDateKey(key, now)) continue;
    const rawDay = value[key];
    if (!isRecord(rawDay) || !isRecord(rawDay.tracks)) continue;
    const tracks: Record<string, SanitizedTrackStat> = {};
    for (const [trackId, rawTrack] of Object.entries(rawDay.tracks)) {
      if (Object.keys(tracks).length >= LIMITS.statsTracksPerDay) break;
      if (!isRecord(rawTrack)) continue;
      const id = boundedString(rawTrack.id, 300) || boundedString(trackId, 300);
      if (!id || tracks[id]) continue;
      tracks[id] = {
        id,
        title: boundedString(rawTrack.title, 300, "Unknown title") || "Unknown title",
        artist: boundedString(rawTrack.artist, 300, "Unknown artist") || "Unknown artist",
        artwork: safeArtwork(rawTrack.artwork),
        artistId: /^UC[A-Za-z0-9_-]{10,}$/.test(boundedString(rawTrack.artistId, 64)) ? boundedString(rawTrack.artistId, 64) : "",
        artistArtwork: /^https:\/\//i.test(safeArtwork(rawTrack.artistArtwork)) ? safeArtwork(rawTrack.artistArtwork) : "",
        genre: boundedString(rawTrack.genre, 120),
        album: boundedString(rawTrack.album, 300),
        // A day cannot contain more than 24h of listening per track.
        seconds: clampedNumber(rawTrack.seconds, 0, 86_400, 0),
        plays: Math.round(clampedNumber(rawTrack.plays, 0, 10_000, 0))
      };
    }
    if (Object.keys(tracks).length === 0) continue;
    // Day totals are recomputed from the per-track rows so a corrupted or
    // double-counted total cannot disagree with its own breakdown.
    days[key] = {
      seconds: Math.min(86_400, Object.values(tracks).reduce((sum, track) => sum + track.seconds, 0)),
      plays: Object.values(tracks).reduce((sum, track) => sum + track.plays, 0),
      tracks
    };
  }
  // Migration: a placeholder-credit row ("Unknown Artist" — Luxury) is
  // healed from a credited copy of the same song on any day, so stats
  // stop crowning a placeholder as the Home hero artist.
  const index = buildArtistIndex(Object.values(days).flatMap((day) => Object.values(day.tracks)));
  for (const [key, day] of Object.entries(days)) {
    const repaired = Object.values(day.tracks)
      .map((row) => backfillTrackArtist(row, index))
      .filter((row) => isCreditableArtistName(row.artist));
    if (!repaired.length) { delete days[key]; continue; }
    day.tracks = Object.fromEntries(repaired.map((row) => [row.id, row]));
    day.seconds = Math.min(86_400, repaired.reduce((sum, row) => sum + row.seconds, 0));
    day.plays = repaired.reduce((sum, row) => sum + row.plays, 0);
  }
  return days;
}
