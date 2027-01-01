import type { MusicTrack } from "../types/music";
import { readBoundedText } from "./boundedResponse";
import { getDataGeneration, isCurrentDataGeneration } from "./dataGeneration";
import { isValidVideoId } from "./youtubeMusicParsing";

const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search?prettyPrint=false";
const FILTER_VIDEOS = "EgWKAQIQAWoKEAkQBRAKEAMQBA==";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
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
  /**
   * Uploading channel name (ownerText / linked byline run), NOT the credited
   * artist parsed from the subtitle. A video is only offered when this
   * channel is the artist's own or their label's; unknown channel = no video.
   */
  channel?: string;
  /**
   * Every UC-linked name in the byline, kept separate. A byline like
   * "Artist • Label" links both; joining them into one channel string
   * ("Artist Label") matched neither the artist nor the label rule and
   * rejected legitimate uploads.
   */
  channels?: string[];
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
  const parts = match[1].split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part)) || parts[parts.length - 1] > 59) return 0;
  if (parts.length === 3 && parts[1] > 59) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export function candidateFrom(item: RecordValue): VideoCandidate | null {
  if (!item || typeof item !== "object") return null;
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
  if (!title || !isValidVideoId(videoId)) return null;

  // Try every duration source: an empty fixed column must not shadow a
  // usable lengthText/subtitle duration (the old `??` chain stopped at
  // the first present-but-empty column and rejected the candidate).
  const durationSeconds = [
    readText(item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text),
    readText(item.lengthText),
    subtitle
  ].map(parseDuration).find((value) => value > 0) ?? 0;

  const ignoredSegments = new Set([
    "video", "song", "album", "single", "ep", "playlist", "music video", "official video"
  ]);
  const artist = subtitle
    .split(/\s*[•·]\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !ignoredSegments.has(part.toLowerCase()))
    .filter((part) => !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(part))
    .filter((part) => !/^\d{4}$/.test(part))
    .filter((part) => !/^[\d,.]+\s*[kmb]?\s+views?$/i.test(part))
    .join(" ");

  // Uploading channel: videoRenderer carries ownerText/longBylineText;
  // music list items link the channel in the byline runs (browseId UC…).
  // The credited artist in the subtitle is NOT the channel — a re-upload
  // channel credits the real artist too, which is how random videos passed.
  const bylineSources = [
    item.ownerText,
    item.longBylineText,
    item.shortBylineText,
    item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text,
    item.subtitle
  ];
  const linkedChannelNames: string[] = [];
  for (const source of bylineSources) {
    const runs: any[] = Array.isArray(source?.runs) ? source.runs : [];
    for (const run of runs) {
      const browseId = run?.navigationEndpoint?.browseEndpoint?.browseId ?? "";
      const name = readText(run).trim();
      if (typeof browseId === "string" && browseId.startsWith("UC") && name
          && !linkedChannelNames.includes(name)) {
        linkedChannelNames.push(name);
      }
    }
  }
  const ownerChannel = readText(item.ownerText).trim() || readText(item.longBylineText).trim();
  const channels = ownerChannel ? [ownerChannel, ...linkedChannelNames] : linkedChannelNames;
  const channel = channels[0] ?? "";

  return { videoId, title, artist, durationSeconds, channel, channels };
}

function normalizedWords(value: string): string[] {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(official|music video|video|visualizer|lyrics|audio|4k|hd)\b/g, " ")
    .replace(/\b(feat|featuring|ft)\b/g, " ")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** Shared title/artist normalization for alternate-upload verification. */
export { normalizedWords as normalizeTrackWords };

function tokenCoverage(expected: string[], actual: string[]): number {
  if (expected.length === 0) return 0;
  const actualSet = new Set(actual);
  return expected.filter((token) => actualSet.has(token)).length / expected.length;
}

const NON_VIDEO_MARKERS = /\b(lyric|lyrics|visualizer|visualiser|official audio|audio only|live|cover|karaoke|sped up|slowed|8d audio|bass boosted|instrumental|teaser|trailer|behind the scenes|reaction)\b/i;
const MUSIC_VIDEO_MARKER = /\b(official (music )?video|music video|official mv)\b/i;

export function isValidYouTubeVideoId(value: unknown): value is string {
  return isValidVideoId(value);
}

/** True only when a verified music-video match exists for exactly this track. */
export function hasMusicVideo(
  videoId: string | null | undefined,
  matchTrackId: string | null | undefined,
  track: Pick<MusicTrack, "id"> | null | undefined
): boolean {
  return Boolean(track && matchTrackId === track.id && isValidYouTubeVideoId(videoId));
}

/**
 * Marker check with the track's own title removed first: a song actually
 * called "Live Forever" or "Cover Me" must not be rejected because its
 * title contains a non-video marker word, while "Song (Live)" uploads
 * of a studio track still are.
 */
function hasNonVideoMarker(trackTitle: string, candidateTitle: string): boolean {
  const normalizedTrack = normalizedWords(trackTitle).join(" ");
  const normalizedCandidate = ` ${normalizedWords(candidateTitle).join(" ")} `;
  const remainder = normalizedTrack
    ? normalizedCandidate.replace(` ${normalizedTrack} `, " ")
    : normalizedCandidate;
  return NON_VIDEO_MARKERS.test(remainder);
}

const TITLE_FILLER = new Set([
  "official", "music", "video", "mv", "new", "latest", "full", "song", "songs",
  "punjabi", "hindi", "album", "single", "ep", "out", "now", "hd", "4k"
]);

function sameTokens(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((token, index) => token === b[index]);
}

/**
 * Exact title-segment match. Subset matching let "Jackpot (Official Video)
 * Cheema Y | Gur Sidhu | Luxury" pass for the song "Luxury" merely because
 * the word appeared in a later segment (album/label tail), so the user got
 * Jackpot's video. The track title must now be the candidate's title
 * segment itself — optionally preceded only by the artist name
 * ("Cheema Y - Luxury (Official Video)") — with no other song-title
 * segment before it and no extra title tokens glued onto it
 * ("Luxury Jackpot" is a different upload).
 */
function hasExactTitleSegment(track: MusicTrack, candidateTitle: string): boolean {
  const titleWords = normalizedWords(track.title);
  if (titleWords.length === 0) return false;
  const artistWords = new Set(normalizedWords(track.artist));
  const segments = candidateTitle
    .split(/[|•·/\\()[\]{}:;–—]+|\s-\s/)
    .map((segment) => normalizedWords(segment).filter(
      (token) => !artistWords.has(token) && !(TITLE_FILLER.has(token) && !titleWords.includes(token)) && !/^(19|20)\d{2}$/.test(token)
    ))
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) return false;
  // First surviving segment must be exactly the title. Artist-only and
  // filler-only segments were stripped above, so anything else first
  // (e.g. "Jackpot") is a different song, whatever follows it. A title
  // that itself contains a separator ("Song: Part 2") may span segments,
  // but only as an exact prefix consuming whole segments.
  const joined: string[] = [];
  for (const segment of segments) {
    joined.push(...segment);
    if (joined.length >= titleWords.length) break;
  }
  return sameTokens(joined, titleWords);
}

/** Primary artist = first name before , & x feat. — must be fully present. */
function primaryArtistWords(artist: string): string[] {
  const primary = artist.split(/\s*(?:,|&|\bx\b|\bfeat\.?\b|\bfeaturing\b|\bft\.?\b)\s*/i)[0] ?? artist;
  return normalizedWords(primary);
}

function creditedArtists(artist: string): string[] {
  return artist
    .split(/\s*(?:,|&|\bx\b|\bfeat\.?\b|\bfeaturing\b|\bft\.?\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

const squash = (value: string): string => normalizedWords(value).join("");

/**
 * Known label channels (squashed). The catalogue carries no label field, so
 * a label upload can only be recognised by name; exact-name matching keeps
 * fan/impostor channels ("TSeriesFan", "Speed Records Fan Club") out. This
 * list is a recognition aid, not the only route: a label credited in the
 * video title tail is accepted below too.
 */
const KNOWN_LABEL_CHANNELS = new Set([
  "tseries", "speedrecords", "sonymusicindia", "sonymusic", "zeemusiccompany",
  "zeemusic", "saregama", "saregamamusic", "tipsofficial", "tipsmusic",
  "venus", "whitehillmusic", "geetmp3", "sagamusic", "desimusicfactory",
  "warnerrecords", "universalmusicindia", "universalmusicgroup",
  "warnermusicindia", "punjabimusic", "humblemusic",
  "timesmusic", "planetrecordz", "brownstudios", "browntownmusic", "collabcreations",
  "jassrecords", "ghaintrecords", "thuglife", "rhythmboyz",
  "freshmediarecords", "outlawrecords", "nupurmusic", "haryanvimusic",
  "vevo", "atlanticrecords", "interscoperecords", "republicrecords",
  "capitolrecords", "columbiarecords", "rcarecords",
  "defjamrecordings", "epicrecords"
]);

const LABELISH_TOKENS = new Set([
  "records", "recordz", "music", "entertainment", "films", "film",
  "productions", "production", "studios", "studio", "label", "official"
]);

/**
 * Aarav's rule: only show a video uploaded by a channel that has the
 * artist's name or their label's name. No verified channel = no video,
 * instead of a random re-upload that merely credits the artist.
 */
export function isVerifiedVideoChannel(track: MusicTrack, candidate: VideoCandidate): boolean {
  const names = [
    ...(Array.isArray(candidate.channels) ? candidate.channels : []),
    ...(typeof candidate.channel === "string" ? [candidate.channel] : [])
  ].map((name) => (typeof name === "string" ? name.trim() : "")).filter(Boolean);
  // Any one linked byline name being the artist/label verifies the upload;
  // each name is still checked on its own, never as a joined string.
  return [...new Set(names)].some((channel) => isVerifiedChannelName(track, candidate, channel));
}

function isVerifiedChannelName(track: MusicTrack, candidate: VideoCandidate, channel: string): boolean {
  if (!channel) return false;
  const channelWords = normalizedWords(channel);
  const channelSquash = channelWords.join("");
  if (!channelSquash) return false;

  // Artist's own channel, incl. "ArtistVEVO", "Artist - Topic",
  // "Artist Official", "Official Artist". Extra words beyond those
  // variants (fan club, lyrics, status…) mean a different channel.
  const CHANNEL_VARIANT_SUFFIXES = ["vevo", "topic", "official", "music", "records", "recordz"];
  for (const artist of creditedArtists(track.artist)) {
    const artistSquash = squash(artist);
    if (!artistSquash) continue;
    if (channelSquash === artistSquash) return true;
    if (CHANNEL_VARIANT_SUFFIXES.some((suffix) => channelSquash === artistSquash + suffix)) return true;
    if (channelSquash === "official" + artistSquash) return true;
    // "Cheema Y | Gur Sidhu" style joint channel: every channel token is
    // part of a credited artist's name.
    const allArtistWords = new Set(normalizedWords(track.artist));
    if (channelWords.length > 0 && channelWords.every((word) => allArtistWords.has(word))) return true;
  }

  // Label channel recognised by exact known name.
  if (KNOWN_LABEL_CHANNELS.has(channelSquash)) return true;

  // Label credited in the title tail ("… | Speed Records") and uploading
  // under that exact name, with a label-ish token so a random channel that
  // merely repeats a title word cannot pass.
  const titleSquash = squash(candidate.title);
  if (
    channelWords.length >= 2 &&
    channelWords.some((word) => LABELISH_TOKENS.has(word)) &&
    titleSquash.includes(channelSquash)
  ) {
    return true;
  }

  return false;
}

function scoreCandidate(track: MusicTrack, candidate: VideoCandidate): number {
  if (!isValidYouTubeVideoId(candidate.videoId)) return -1;
  // The song's own audio upload is not a music video. Offering it made the
  // "Switch to Music Video" button appear for songs with no video at all.
  if (candidate.videoId === track.youtubeVideoId || candidate.videoId === track.sourceTrackId) return -1;
  // Require an explicit music-video marker and reject lyric/visualizer/audio
  // uploads: search returns those for almost every song, video or not.
  if (!MUSIC_VIDEO_MARKER.test(candidate.title)) return -1;
  if (hasNonVideoMarker(track.title, candidate.title)) return -1;
  // Channel gate (Aarav's rule): artist-name or label channel only. Title /
  // credited-artist matching alone let random re-uploads through for Luxury.
  if (!isVerifiedVideoChannel(track, candidate)) return -1;

  const candidateTitleWords = normalizedWords(candidate.title);
  // Exact title segment required — containing the title word somewhere in
  // a longer/different title ("Jackpot … | Luxury") is a different song.
  if (!hasExactTitleSegment(track, candidate.title)) return -1;
  const titleScore = 1;

  const artistWords = normalizedWords(track.artist);
  const candidateArtistWords = normalizedWords(candidate.artist);
  const candidateWords = [...candidateArtistWords, ...candidateTitleWords];
  // Artist AND title both required: every token of the primary artist
  // must appear in the candidate's artist or title. Featured/collab
  // artists ("Cheema Y, Gur Sidhu") only need the primary present, since
  // uploads often credit just one name.
  const primaryWords = primaryArtistWords(track.artist);
  if (track.artist !== "Unknown Artist" && primaryWords.length > 0
      && tokenCoverage(primaryWords, candidateWords) < 1) return -1;
  const artistScore = artistWords.length === 0 || track.artist === "Unknown Artist"
    ? 0.6
    : Math.max(
        tokenCoverage(artistWords, candidateWords),
        tokenCoverage(primaryWords, candidateWords) * 0.9
      );
  if (artistScore < 0.75) return -1;

  // The video is muted and synced to the song audio, so its length must be
  // known and close to the song's; an unknown or far-off duration cannot be
  // synced and usually means a different upload entirely.
  const expectedDuration = Math.max(0, (Number(track.durationMs) || 0) / 1000);
  if (!Number.isFinite(candidate.durationSeconds) || candidate.durationSeconds <= 0) return -1;
  if (expectedDuration > 0 && Math.abs(expectedDuration - candidate.durationSeconds) > 12) return -1;

  const durationScore = expectedDuration > 0
    ? Math.max(0, 1 - Math.abs(expectedDuration - candidate.durationSeconds) / 12)
    : 0.5;
  return titleScore * 0.65 + artistScore * 0.3 + durationScore * 0.05;
}

/** Pick the best verified music-video match, or null when none exists. */
export function selectMusicVideoMatch(track: MusicTrack, candidates: VideoCandidate[]): string | null {
  let best: { videoId: string; score: number } | null = null;
  for (const candidate of candidates ?? []) {
    if (!candidate || typeof candidate.title !== "string" || typeof candidate.artist !== "string") continue;
    const score = scoreCandidate(track, candidate);
    if (score >= 0.9 && (!best || score > best.score)) {
      best = { videoId: candidate.videoId, score };
    }
  }
  return best?.videoId ?? null;
}

// Cache verified matches and confirmed no-video results; errors are not
// cached. Without this every Now Playing mount re-searched InnerTube.
const matchCache = new Map<string, { videoId: string | null; expiresAt: number }>();
const matchInFlight = new Map<string, Promise<string | null>>();
const MATCH_CACHE_LIMIT = 64;
const POSITIVE_TTL_MS = 30 * 60 * 1000;
const NEGATIVE_TTL_MS = 10 * 60 * 1000;

export function clearMusicVideoMatchCache(): void {
  matchCache.clear();
  matchInFlight.clear();
}

function matchCacheKey(track: MusicTrack): string {
  return [
    track.id,
    track.title.trim().toLowerCase(),
    track.artist.trim().toLowerCase(),
    Math.round((Number(track.durationMs) || 0) / 1000)
  ].join("::");
}

async function searchMusicVideo(track: MusicTrack): Promise<string | null> {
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
        query: `"${track.title}" ${track.artist} official video`.slice(0, 300),
        params: FILTER_VIDEOS
      })
    });
    // Errors are not "no video": throw so callers can distinguish a
    // failed lookup (retryable) from a confirmed absence.
    if (!response.ok) {
      throw new Error(`Music video search failed (${response.status}).`);
    }
    const bodyText = await readBoundedText(response, MAX_RESPONSE_BYTES, "Music video search");
    let payload: RecordValue;
    try {
      payload = JSON.parse(bodyText) as RecordValue;
    } catch {
      throw new Error("Music video search returned an invalid response.");
    }

    const renderers = [
      ...collectRenderers(payload, "musicResponsiveListItemRenderer"),
      ...collectRenderers(payload, "musicTwoRowItemRenderer"),
      ...collectRenderers(payload, "videoRenderer")
    ];
    const candidates = renderers
      .map(candidateFrom)
      .filter((candidate): candidate is VideoCandidate => Boolean(candidate));

    return selectMusicVideoMatch(track, candidates);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Music video search timed out.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Best-effort video discovery for the official YouTube IFrame player.
 * The InnerTube search endpoint is undocumented; a strict metadata match is
 * required so unrelated covers or live performances are not offered as matches.
 *
 * Returns null only for a confirmed no-match; lookup failures throw.
 */
export async function findMatchingYouTubeMusicVideo(track: MusicTrack): Promise<string | null> {
  if (
    !track ||
    track.source !== "youtube_music" ||
    !track.title?.trim() ||
    !track.artist?.trim() ||
    track.artist === "Unknown Artist"
  ) {
    return null;
  }

  const key = matchCacheKey(track);
  const cached = matchCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    matchCache.delete(key);
    matchCache.set(key, cached);
    return cached.videoId;
  }
  if (cached) matchCache.delete(key);
  const pending = matchInFlight.get(key);
  if (pending) return pending;

  const generation = getDataGeneration();
  const request = searchMusicVideo(track)
    .then((videoId) => {
      if (!isCurrentDataGeneration(generation)) return videoId;
      matchCache.set(key, {
        videoId,
        expiresAt: Date.now() + (videoId ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS)
      });
      while (matchCache.size > MATCH_CACHE_LIMIT) {
        const oldest = matchCache.keys().next().value;
        if (oldest === undefined) break;
        matchCache.delete(oldest);
      }
      return videoId;
    })
    .finally(() => {
      if (matchInFlight.get(key) === request) matchInFlight.delete(key);
    });
  matchInFlight.set(key, request);
  return request;
}
