import { readBoundedJson, utf8ByteLength } from "./boundedResponse";
import type { LyricLine } from "./lyrics";

const CACHE_LIMIT = 80;
const cache = new Map<string, string>();

/** Drop cached lyric translations (clear-local-data). */
export function clearLyricsTranslationCache(): void {
  cache.clear();
}
// MyMemory's query limit is in bytes. Counting characters undercounted
// Punjabi/Hindi lines (3 bytes per character in UTF-8) by ~3x.
const MAX_BATCH_BYTES = 400;
const MAX_BATCH_LINES = 8;
const MAX_RESPONSE_BYTES = 512 * 1024;
const BATCH_TIMEOUT_MS = 10_000;
// Record-separator line between lyric lines. Joining with plain newlines
// misaligned every line after one whose translation contained (or lost)
// a newline; a delimiter token keeps lines aligned, with newline-split
// as fallback when a provider mangles the token.
const LINE_DELIMITER = "\u241e";

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_, decimal) => {
      const code = Number(decimal);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Split a single over-long line into byte-bounded chunks on word boundaries. */
export function splitLineByBytes(line: string, maxBytes = MAX_BATCH_BYTES): string[] {
  if (utf8ByteLength(line) <= maxBytes) return [line];
  const chunks: string[] = [];
  let current = "";
  const hardSplit = (word: string): string => {
    // A single word longer than the budget: hard-split by code point,
    // returning the final partial piece as the new current chunk.
    let rest = word;
    while (utf8ByteLength(rest) > maxBytes) {
      let piece = "";
      for (const char of rest) {
        if (utf8ByteLength(piece + char) > maxBytes) break;
        piece += char;
      }
      if (!piece) break;
      chunks.push(piece);
      rest = rest.slice(piece.length);
    }
    return rest;
  };
  for (const word of line.split(/(\s+)/)) {
    if (!word) continue;
    if (current && utf8ByteLength(current + word) > maxBytes) {
      chunks.push(current.trim());
      current = hardSplit(word.trimStart());
    } else if (!current.trim() && utf8ByteLength(word) > maxBytes) {
      // First word alone exceeds the budget (the old code appended it whole
      // and sent a >400-byte query the service rejects).
      current = hardSplit(word.trimStart());
    } else {
      current += word;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.length ? chunks : [line];
}

/** Split a provider response back into per-line results. */
export function splitTranslatedBatch(decoded: string, lineCount: number): Array<string | null> {
  let result = decoded.split(new RegExp(`\s*${LINE_DELIMITER}\s*`));
  if (result.length !== lineCount) {
    const byNewline = decoded.split(/\r?\n/).filter((part) => part.trim() !== LINE_DELIMITER);
    if (byNewline.length >= result.length) result = byNewline;
  }
  return Array.from({ length: lineCount }, (_unused, index) => result[index]?.trim() || null);
}

/** Parse the segment array returned by the GTX translate endpoint. */
export function parseGtxTranslation(payload: unknown): string | null {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) return null;
  const parts = payload[0]
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""))
    .join("");
  return parts.trim() ? parts : null;
}

async function fetchWithTimeout(url: string, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BATCH_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onCallerAbort, { once: true });
  try {
    return await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) {
      throw new Error("Translation service timed out.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function translateBatchMyMemory(lines: string[], language: string, signal?: AbortSignal): Promise<Array<string | null>> {
  const source = lines.join(`\n${LINE_DELIMITER}\n`);
  const params = new URLSearchParams({ q: source, langpair: `auto|${language}` });
  const response = await fetchWithTimeout(`https://api.mymemory.translated.net/get?${params.toString()}`, signal);
  if (!response.ok) throw new Error(`Translation service returned ${response.status}.`);
  const payload = await readBoundedJson<{
    responseStatus?: number | string;
    responseData?: { translatedText?: unknown };
  }>(response, MAX_RESPONSE_BYTES, "Translation service");
  const translated = payload?.responseData?.translatedText;
  if (Number(payload?.responseStatus) !== 200 || typeof translated !== "string") {
    throw new Error("Translation service could not translate this section.");
  }
  return splitTranslatedBatch(decodeEntities(translated), lines.length);
}

async function translateBatchGtx(lines: string[], language: string, signal?: AbortSignal): Promise<Array<string | null>> {
  const source = lines.join(`\n${LINE_DELIMITER}\n`);
  const params = new URLSearchParams({ client: "gtx", sl: "auto", tl: language, dt: "t", q: source });
  const response = await fetchWithTimeout(`https://translate.googleapis.com/translate_a/single?${params.toString()}`, signal);
  if (!response.ok) throw new Error(`Translation fallback returned ${response.status}.`);
  const payload = await readBoundedJson<unknown>(response, MAX_RESPONSE_BYTES, "Translation fallback");
  const translated = parseGtxTranslation(payload);
  if (!translated) throw new Error("Translation fallback could not translate this section.");
  return splitTranslatedBatch(translated, lines.length);
}

async function translateBatch(lines: string[], language: string, signal?: AbortSignal): Promise<Array<string | null>> {
  // MyMemory's anonymous quota is small and shared per IP, so it regularly
  // answers 429 on mobile networks and translation silently never applied.
  // Fall back to the GTX endpoint before giving up on the batch.
  try {
    return await translateBatchMyMemory(lines, language, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return translateBatchGtx(lines, language, signal);
  }
}

/** Translates lyric lines in small batches; original timestamps and word timing remain untouched. */
export async function translateLyricLines(
  lines: LyricLine[],
  language: string,
  signal?: AbortSignal
): Promise<string[]> {
  if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(language ?? "")) {
    throw new Error("Unsupported translation language.");
  }
  const safeLines = Array.isArray(lines) ? lines : [];
  const output = new Array<string>(safeLines.length);
  // Dedupe repeated lines (choruses) so each unique line is sent once.
  const pendingByText = new Map<string, number[]>();
  safeLines.forEach((line, index) => {
    const text = typeof line?.text === "string" ? line.text : "";
    if (!text.trim()) {
      output[index] = "";
      return;
    }
    const cached = cache.get(`${language}::${text}`);
    if (cached !== undefined) {
      output[index] = cached;
      return;
    }
    const indexes = pendingByText.get(text);
    if (indexes) indexes.push(index);
    else pendingByText.set(text, [index]);
  });

  const pending = [...pendingByText.entries()].map(([text, indexes]) => ({ text, indexes }));
  let anyBatchSucceeded = false;
  let anyBatchFailed = false;

  for (let start = 0; start < pending.length;) {
    if (signal?.aborted) throw new Error("Translation cancelled.");
    const batch: Array<{ text: string; indexes: number[]; chunks: string[] }> = [];
    let batchBytes = 0;
    let batchLines = 0;
    while (start < pending.length && batchLines < MAX_BATCH_LINES) {
      const next = pending[start];
      const chunks = splitLineByBytes(next.text);
      const nextBytes = chunks.reduce((sum, chunk) => sum + utf8ByteLength(chunk) + 1, 0);
      if (batch.length && batchBytes + nextBytes > MAX_BATCH_BYTES) break;
      if (batchLines + chunks.length > MAX_BATCH_LINES && batch.length) break;
      batch.push({ ...next, chunks });
      batchBytes += nextBytes;
      batchLines += chunks.length;
      start += 1;
      if (batchBytes >= MAX_BATCH_BYTES) break;
    }
    if (batch.length === 0) break;

    const flatChunks = batch.flatMap((item) => item.chunks);
    // A single line split into chunks may itself exceed the byte budget
    // across chunks; translate chunk groups within budget.
    const translatedChunks: Array<string | null> = [];
    const chunkSucceeded: boolean[] = [];
    for (let chunkStart = 0; chunkStart < flatChunks.length;) {
      const group: string[] = [];
      let groupBytes = 0;
      while (chunkStart < flatChunks.length && group.length < MAX_BATCH_LINES) {
        const chunk = flatChunks[chunkStart];
        const chunkBytes = utf8ByteLength(chunk) + 1;
        if (group.length && groupBytes + chunkBytes > MAX_BATCH_BYTES) break;
        group.push(chunk);
        groupBytes += chunkBytes;
        chunkStart += 1;
      }
      try {
        const translated = await translateBatch(group, language, signal);
        translatedChunks.push(...translated);
        for (let i = 0; i < group.length; i++) chunkSucceeded.push(true);
        anyBatchSucceeded = true;
      } catch (error) {
        if (signal?.aborted) throw error;
        // Partial failure: keep the lines that did translate; this group
        // falls back to the original text instead of discarding everything.
        anyBatchFailed = true;
        translatedChunks.push(...group);
        for (let i = 0; i < group.length; i++) chunkSucceeded.push(false);
      }
    }

    let cursor = 0;
    for (const item of batch) {
      const parts = translatedChunks.slice(cursor, cursor + item.chunks.length);
      const succeeded = chunkSucceeded.slice(cursor, cursor + item.chunks.length).every(Boolean);
      cursor += item.chunks.length;
      const complete = succeeded && parts.every((part) => part !== null);
      const value = complete ? parts.join(" ").trim() || item.text : item.text;
      for (const index of item.indexes) output[index] = value;
      // Only a complete translation is cached; a fallback original would
      // otherwise masquerade as the translation all session.
      if (!complete) continue;
      cache.set(`${language}::${item.text}`, value);
      while (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
  }
  // Everything failed: surface the error so the UI can say so, instead of
  // silently presenting the original as a "translation".
  if (anyBatchFailed && !anyBatchSucceeded && pending.length > 0) {
    throw new Error("Translation service could not translate these lyrics.");
  }
  return output;
}
