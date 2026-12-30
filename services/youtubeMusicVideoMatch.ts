import type { MusicTrack } from "../types/music";

const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search?prettyPrint=false";
const FILTER_VIDEOS = "EgWKAQIQAWoKEAkQBRAKEAMQBA==";
const CONTEXT = {
  client: {
    clientName: "WEB_REMIX",
    clientVersion: "1.20260707.12.00",
    hl: "en",
    gl: "US"
  }
};

type RecordValue = Record<string, any>;

export type VideoCandidate = {
  videoId: string;
  title: string;
  artist: string;
  durationSeconds: number;
};

function readText(value: any): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (typeof value.simpleText === "string") return value.simpleText;
  if (Array.isArray(value.runs)) {
    return value.runs.map((run: any) => typeof run?.text === "string" ? run.text : "").join("");
  }
  if (typeof value.text === "string") return value.text;
  return "";
}

function collectRenderers(root: unknown, rendererName: string): RecordValue[] {
  const output: RecordValue[] = [];
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 30_000 && output.length < 500) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    visited += 1;
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const record = current as RecordValue;
    if (record[rendererName] && typeof record[rendererName] === "object") {
      output.push(record[rendererName]);
    }
    const values = Object.values(record);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (values[index] && typeof values[index] === "object") stack.push(values[index]);
    }
  }
  return output;
}

function parseDuration(value: string): number {
  const match = value.match(/(?:^|\D)(\d{1,2}:\d{2}(?::\d{2})?)(?:\D|$)/);
  if (!match) return 0;
  return match[1].split(":").map(Number).reduce((total, part) => total * 60 + part, 0);
}

function candidateFrom(item: RecordValue): VideoCandidate | null {
  const title = readText(
    item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text ??
    item.title
  ).trim();
  const subtitle = readText(
    item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text ??
    item.subtitle ??
    item.ownerText
  ).trim();
  const videoId =
    item.playlistItemData?.videoId ??
    item.videoId ??
    item.navigationEndpoint?.watchEndpoint?.videoId ??
    item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId;
  if (!title || typeof videoId !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;

  const durationText = readText(
    item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text ??
    item.lengthText ??
    subtitle
  );
  const artist = subtitle
    .split(/\s*[•·]\s*/)
    .filter((part) => !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(part.trim()))
    .filter((part) => !/^\d{4}$/.test(part.trim()))
    .join(" ");

  return { videoId, title, artist, durationSeconds: parseDuration(durationText) };
}

function normalizedWords(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/\b(official|music video|video|visualizer|lyrics|audio|4k|hd)\b/g, " ")
    .replace(/\b(feat|featuring|ft)\b/g, " ")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function tokenCoverage(expected: string[], actual: string[]): number {
  if (expected.length === 0) return 0;
  const actualSet = new Set(actual);
  return expected.filter((token) => actualSet.has(token)).length / expected.length;
}

const NON_VIDEO_MARKERS = /\b(lyric|lyrics|visualizer|visualiser|official audio|audio only|live|cover|karaoke|sped up|slowed|8d audio|bass boosted|instrumental|teaser|trailer|behind the scenes|reaction)\b/i;
const MUSIC_VIDEO_MARKER = /\b(official (music )?video|music video|official mv)\b/i;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isValidYouTubeVideoId(value: unknown): value is string {
  return typeof value === "string" && VIDEO_ID_PATTERN.test(value);
}

/** True only when a verified music-video match exists for exactly this track. */
export function hasMusicVideo(
  videoId: string | null | undefined,
  matchTrackId: string | null | undefined,
  track: Pick<MusicTrack, "id"> | null | undefined
): boolean {
  return Boolean(track && matchTrackId === track.id && isValidYouTubeVideoId(videoId));
}

function scoreCandidate(track: MusicTrack, candidate: VideoCandidate): number {
  if (!isValidYouTubeVideoId(candidate.videoId)) return -1;
  // The song's own audio upload is not a music video. Offering it made the
  // "Switch to Music Video" button appear for songs with no video at all.
  if (candidate.videoId === track.youtubeVideoId || candidate.videoId === track.sourceTrackId) return -1;
  // Require an explicit music-video marker and reject lyric/visualizer/audio
  // uploads: search returns those for almost every song, video or not.
  if (!MUSIC_VIDEO_MARKER.test(candidate.title) || NON_VIDEO_MARKERS.test(candidate.title)) return -1;

  const titleWords = normalizedWords(track.title);
  const candidateTitleWords = normalizedWords(candidate.title);
  const titleScore = tokenCoverage(titleWords, candidateTitleWords);
  if (titleScore < 0.8) return -1;

  const artistWords = normalizedWords(track.artist);
  const candidateArtistWords = normalizedWords(candidate.artist);
  const artistScore = artistWords.length === 0 || track.artist === "Unknown Artist"
    ? 0.6
    : Math.max(
        tokenCoverage(artistWords, candidateArtistWords),
        tokenCoverage(artistWords, candidateTitleWords) * 0.8
      );
  if (artistScore < 0.5) return -1;

  // The video is muted and synced to the song audio, so its length must be
  // known and close to the song's; an unknown or far-off duration cannot be
  // synced and usually means a different upload entirely.
  const expectedDuration = Math.max(0, track.durationMs / 1000);
  if (!Number.isFinite(candidate.durationSeconds) || candidate.durationSeconds <= 0) return -1;
  if (expectedDuration > 0 && Math.abs(expectedDuration - candidate.durationSeconds) > 20) return -1;

  const durationScore = expectedDuration > 0
    ? Math.max(0, 1 - Math.abs(expectedDuration - candidate.durationSeconds) / 20)
    : 0.5;
  return titleScore * 0.65 + artistScore * 0.3 + durationScore * 0.05;
}

/** Pick the best verified music-video match, or null when none exists. */
export function selectMusicVideoMatch(track: MusicTrack, candidates: VideoCandidate[]): string | null {
  let best: { videoId: string; score: number } | null = null;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate.title !== "string" || typeof candidate.artist !== "string") continue;
    const score = scoreCandidate(track, candidate);
    if (score >= 0.85 && (!best || score > best.score)) {
      best = { videoId: candidate.videoId, score };
    }
  }
  return best?.videoId ?? null;
}

/**
 * Best-effort video discovery for the official YouTube IFrame player.
 * The InnerTube search endpoint is undocumented; a strict metadata match is
 * required so unrelated covers or live performances are not offered as matches.
 */
export async function findMatchingYouTubeMusicVideo(track: MusicTrack): Promise<string | null> {
  if (track.source !== "youtube_music" || !track.title.trim() || !track.artist.trim() || track.artist === "Unknown Artist") return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(SEARCH_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: "https://music.youtube.com",
        Referer: "https://music.youtube.com/",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "X-YouTube-Client-Name": "67",
        "X-YouTube-Client-Version": CONTEXT.client.clientVersion
      },
      body: JSON.stringify({
        context: CONTEXT,
        query: track.title + " " + track.artist,
        params: FILTER_VIDEOS
      })
    });
    if (!response.ok) return null;
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > 2 * 1024 * 1024) return null;
    const bodyText = await response.text();
    if (bodyText.length > 2 * 1024 * 1024) return null;
    const payload = JSON.parse(bodyText) as RecordValue;

    const renderers = [
      ...collectRenderers(payload, "musicResponsiveListItemRenderer"),
      ...collectRenderers(payload, "musicTwoRowItemRenderer"),
      ...collectRenderers(payload, "videoRenderer")
    ];
    const candidates = renderers
      .map(candidateFrom)
      .filter((candidate): candidate is VideoCandidate => Boolean(candidate));

    return selectMusicVideoMatch(track, candidates);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
