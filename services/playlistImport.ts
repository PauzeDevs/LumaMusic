export type ImportedPlaylistEntry = {
  title: string;
  artist: string;
  /** Track length when the source reported it; used for match scoring. */
  durationMs?: number;
  /** ISRC when the source reported it; used for retry matching. */
  isrc?: string;
};

/** Optional duration/ISRC fields, only present when really reported. */
export function entryExtras(source: Record<string, unknown>): Pick<ImportedPlaylistEntry, "durationMs" | "isrc"> {
  const extras: Pick<ImportedPlaylistEntry, "durationMs" | "isrc"> = {};
  const externalIds = source.external_ids && typeof source.external_ids === "object"
    ? source.external_ids as Record<string, unknown> : {};
  const isrc = source.isrc ?? source.ISRC ?? externalIds.isrc;
  if (typeof isrc === "string" && /^[A-Za-z0-9-]{8,20}$/.test(isrc.trim())) extras.isrc = isrc.trim();
  const millis = Number(source.duration_ms ?? source.durationInMillis ?? source.durationMs);
  if (Number.isFinite(millis) && millis > 0) extras.durationMs = millis;
  else {
    const seconds = Number(source.duration_seconds ?? source.durationSeconds);
    if (Number.isFinite(seconds) && seconds > 0) extras.durationMs = seconds * 1000;
  }
  return extras;
}

export type PlaylistImportResult = {
  entries: ImportedPlaylistEntry[];
  /** Unique entries found before the cap was applied. */
  totalFound: number;
  /** True when entries were dropped by the cap (never silent). */
  truncated: boolean;
};

export const MAX_IMPORTED_ENTRIES = 500;
const MAX_ROWS = 5000;

function normalizeHeader(value: string): string {
  return value.toLocaleLowerCase().normalize("NFKC")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
}

function parseDelimited(input: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === delimiter && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell.trim());
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= MAX_ROWS) break;
    } else {
      cell += char;
      if (cell.length > 4096) {
        throw new Error("A playlist field is too long. Please check the export and try again.");
      }
    }
  }

  if (quoted) throw new Error("This CSV has an unfinished quoted field. Check the export and try again.");
  row.push(cell.trim());
  if (row.some((value) => value.length > 0) && rows.length < MAX_ROWS) rows.push(row);
  return rows;
}

function artistText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!Array.isArray(value)) {
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      return artistText(record.name ?? record.artistName ?? record.artist);
    }
    return "";
  }
  return value.map(artistText).filter(Boolean).join(", ");
}

function parseJsonExport(input: string): ImportedPlaylistEntry[] {
  let root: unknown;
  try {
    root = JSON.parse(input);
  } catch {
    // Garbage JSON must fail loudly instead of falling through to the
    // loose-text parser, which turned JSON syntax into track titles.
    throw new Error("This file looks like JSON but could not be parsed. Check the export and try again.");
  }

  const entries: ImportedPlaylistEntry[] = [];
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 50_000 && entries.length < MAX_ROWS) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    visited += 1;

    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }

    const record = current as Record<string, unknown>;
    const nestedTrack = record.track && typeof record.track === "object"
      ? record.track as Record<string, unknown>
      : record.song && typeof record.song === "object"
        ? record.song as Record<string, unknown>
        : null;
    // Only read track fields from the record itself or its nested
    // track/song object, and don't also descend into that nested object
    // (which double-counted every entry).
    const source = nestedTrack ?? record;
    const titleValue = source.trackName ?? source.title ?? source.name;
    const artistValue = source.artistName ?? source.artistNames ?? source.artists ?? source.artist ?? source.performer;
    // An album object ({name, artists, album_type/total_tracks/release_date})
    // is not a track: importing it invented a song named after the album.
    const looksLikeAlbum = !nestedTrack &&
      (source.album_type !== undefined || source.total_tracks !== undefined ||
        (source.release_date !== undefined && source.duration_ms === undefined && source.duration === undefined));
    if (!looksLikeAlbum && typeof titleValue === "string" && titleValue.trim() && artistValue !== undefined) {
      const artist = artistText(artistValue);
      if (artist) entries.push({ title: titleValue.trim(), artist, ...entryExtras(source) });
    }

    // Push children in reverse so the stack pops them in document order
    // (sibling objects used to come out reversed), and never descend into
    // album/artist sub-objects, whose name+artists invented extra entries.
    const children = Object.entries(record).filter(([key, value]) =>
      value && typeof value === "object" &&
      !(nestedTrack && (key === "track" || key === "song")) &&
      !["album", "artist", "artists", "images", "external_urls"].includes(key));
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push(children[index][1]);
    }
  }
  return entries;
}

const AUDIO_EXTENSION = /\.(mp3|m4a|aac|flac|ogg|opus|wav|wma|aiff?|alac)$/i;

/** Derive "Artist - Title" from an M3U file path/URL instead of importing the raw path as a title. */
function entryFromPath(value: string): ImportedPlaylistEntry | null {
  let path = value.trim();
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw path if it is not valid percent-encoding.
  }
  const basename = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const stem = basename.replace(AUDIO_EXTENSION, "").replace(/_/g, " ").trim();
  if (!stem) return null;
  const withoutTrackNumber = stem.replace(/^\d{1,3}[\s.)_-]+/, "").trim() || stem;
  const fields = withoutTrackNumber.split(/\s+-\s+/);
  if (fields.length >= 2) {
    return { artist: fields[0].trim(), title: fields.slice(1).join(" - ").trim() };
  }
  return { title: withoutTrackNumber, artist: "" };
}

function looksLikePath(line: string): boolean {
  return (
    /^https?:\/\//i.test(line) ||
    /^file:\/\//i.test(line) ||
    /^[a-z]:[\\/]/i.test(line) ||
    line.startsWith("/") ||
    line.startsWith("./") ||
    line.startsWith("../") ||
    (line.includes("/") && AUDIO_EXTENSION.test(line)) ||
    (line.includes("\\") && AUDIO_EXTENSION.test(line))
  );
}

/** Split an EXTINF line on the first comma outside quoted attributes. */
function extInfPayload(line: string): string | null {
  const match = line.match(/^#EXTINF:/i);
  if (!match) return null;
  let quoted = false;
  for (let index = match[0].length; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) return line.slice(index + 1).trim();
  }
  return null;
}

function parseLooseLine(value: string, skipPaths = false): ImportedPlaylistEntry | null {
  const line = value.replace(/^\uFEFF/, "").replace(/^\s*\d+[.)]\s*/, "").trim();
  if (!line) return null;

  const extInf = extInfPayload(line);
  if (extInf !== null) {
    if (!extInf) return null;
    // No split limit: "Artist - Title - Remix" must keep the whole title
    // (String.split with a limit truncates the remainder in JS).
    const fields = extInf.split(/\s+-\s+/);
    if (fields.length >= 2) {
      return { artist: fields[0].trim(), title: fields.slice(1).join(" - ").trim() };
    }
    return { title: extInf, artist: "" };
  }
  const plsTitle = line.match(/^Title\d+\s*=\s*(.+)$/i);
  if (plsTitle) {
    const fields = plsTitle[1].split(/\s+-\s+/);
    if (fields.length >= 2) {
      return { artist: fields[0].trim(), title: fields.slice(1).join(" - ").trim() };
    }
    return { title: plsTitle[1].trim(), artist: "" };
  }
  if (line.startsWith("#") || /^File\d+\s*=/i.test(line)) return null;
  // In an M3U with EXTINF metadata the path line is just the location of
  // the preceding entry; importing it too would duplicate every track.
  if (looksLikePath(line)) return skipPaths ? null : entryFromPath(line);

  const parts = line.split(/\s+(?:-|–|—|•)\s+/);
  const title = (parts[0] ?? "").trim();
  const artist = parts.length > 1 ? parts.slice(1).join(" - ").trim() : "";
  return title ? { title, artist } : null;
}

function dedupeEntries(entries: ImportedPlaylistEntry[]): ImportedPlaylistEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const title = entry.title.trim();
    const artist = entry.artist.trim();
    if (!title) return false;
    const key = normalizeHeader(title) + "|" + normalizeHeader(artist);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function toResult(entries: ImportedPlaylistEntry[]): PlaylistImportResult {
  const unique = dedupeEntries(entries);
  return {
    entries: unique.slice(0, MAX_IMPORTED_ENTRIES),
    totalFound: unique.length,
    truncated: unique.length > MAX_IMPORTED_ENTRIES
  };
}

/**
 * Accepts common playlist exports (CSV/TSV with or without headers,
 * Spotify-style JSON, M3U/PLS and plain title/artist lists). Audio and
 * account data are never copied. Use the detailed result to surface
 * truncation instead of silently dropping tracks past the cap.
 */
export function parsePlaylistExportDetailed(raw: string): PlaylistImportResult {
  if (typeof raw !== "string") return { entries: [], totalFound: 0, truncated: false };
  if (raw.length > 512 * 1024) {
    throw new Error("This playlist export is too large. Please keep it under 512 KB.");
  }
  const input = raw.replace(/^\uFEFF/, "").trim();
  if (!input) return { entries: [], totalFound: 0, truncated: false };

  if (input.startsWith("{") || input.startsWith("[")) {
    // Valid JSON with no recognisable tracks is an empty import, not a
    // text list to be loose-parsed into garbage titles.
    return toResult(parseJsonExport(input));
  }

  const firstLine = input.split(/\r?\n/, 1)[0] ?? "";
  const isM3u = /^#EXTM3U/i.test(firstLine) || /^#EXTINF:/im.test(input);
  if (!isM3u) {
    const delimiter = firstLine.includes("\t") ? "\t" : ",";
    const rows = parseDelimited(input, delimiter);
    const headers = (rows[0] ?? []).map(normalizeHeader);
    const titleAliases = ["track name", "trackname", "track title", "song title", "song name", "title", "track", "song", "name"];
    const artistAliases = ["artist name s", "artist names", "artist name", "artists", "artist", "performer", "album artist"];
    const titleIndex = headers.findIndex((header) => titleAliases.includes(header));
    const artistIndex = headers.findIndex((header) => artistAliases.includes(header));
    const isrcIndex = headers.findIndex((header) => header === "isrc");
    const durationMsIndex = headers.findIndex((header) => ["duration ms", "durationms", "duration in millis"].includes(header));

    if (titleIndex >= 0) {
      const entries = rows.slice(1).map((row) => ({
        title: (row[titleIndex] ?? "").trim(),
        artist: artistIndex >= 0 ? (row[artistIndex] ?? "").trim() : "",
        ...entryExtras({
          isrc: isrcIndex >= 0 ? (row[isrcIndex] ?? "").trim() : undefined,
          duration_ms: durationMsIndex >= 0 ? Number(row[durationMsIndex]) : undefined
        })
      })).filter((entry) => entry.title.length > 0);
      if (entries.length > 0) return toResult(entries);
    } else if (rows.length >= 2) {
      // Headerless CSV/TSV: consistent multi-column rows where the first
      // column is the title and the second the artist. Plain "Title -
      // Artist" lists are excluded by the separator check.
      const multiColumn = rows.filter((row) => row.length >= 2 && row[0] && row[1]);
      const looksDelimited =
        multiColumn.length >= 2 &&
        multiColumn.length / rows.length >= 0.8 &&
        !rows.some((row) => /\s+-\s+/.test(row[0] ?? ""));
      if (looksDelimited) {
        return toResult(multiColumn.map((row) => ({
          title: row[0].trim(),
          artist: row[1].trim()
        })));
      }
    }
  }

  const hasExtInf = /^#EXTINF:/im.test(input);
  return toResult(
    input.split(/\r?\n/)
      .slice(0, MAX_ROWS)
      .map((line) => parseLooseLine(line, hasExtInf))
      .filter((entry): entry is ImportedPlaylistEntry => Boolean(entry))
  );
}

export function parsePlaylistExport(raw: string): ImportedPlaylistEntry[] {
  return parsePlaylistExportDetailed(raw).entries;
}
