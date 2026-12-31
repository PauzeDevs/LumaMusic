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
  for (const word of line.split(/(\s+)/)) {
    if (!word) continue;
    if (current && utf8ByteLength(current + word) > maxBytes) {
      chunks.push(current.trim());
      current = word.trimStart();
      // A single word longer than the budget: hard-split by code point.
      while (utf8ByteLength(current) > maxBytes) {
        let piece = "";
        for (const char of current) {
          if (utf8ByteLength(piece + char) > maxBytes) break;
          piece += char;
        }
        if (!piece) break;
        chunks.push(piece);
        current = current.slice(piece.length);
      }
    } else {
      current += word;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.length ? chunks : [line];
}

async function translateBatch(lines: string[], language: string, signal?: AbortSignal): Promise<string[]> {
  const source = lines.join("\n");
  const params = new URLSearchParams({ q: source, langpair: `auto|${language}` });
  const response = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`, {
    headers: { Accept: "application/json" },
    signal
  });
  if (!response.ok) throw new Error(`Translation service returned ${response.status}.`);
  const payload = await readBoundedJson<{
    responseStatus?: number | string;
    responseData?: { translatedText?: unknown };
  }>(response, MAX_RESPONSE_BYTES, "Translation service");
  const translated = payload?.responseData?.translatedText;
  if (Number(payload?.responseStatus) !== 200 || typeof translated !== "string") {
    throw new Error("Translation service could not translate this section.");
  }
  const result = decodeEntities(translated).split(/\r?\n/);
  // A missing/short result line falls back to that line's original text.
  // Previously every missing line was filled with the entire translated
  // batch repeated.
  return lines.map((line, index) => result[index]?.trim() || line);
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
    const translatedChunks: string[] = [];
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
      translatedChunks.push(...await translateBatch(group, language, signal));
    }

    let cursor = 0;
    for (const item of batch) {
      const value = translatedChunks.slice(cursor, cursor + item.chunks.length).join(" ").trim() || item.text;
      cursor += item.chunks.length;
      for (const index of item.indexes) output[index] = value;
      cache.set(`${language}::${item.text}`, value);
      while (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
  }
  return output;
}
