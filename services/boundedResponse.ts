/**
 * Bounded response-body reading for untrusted provider payloads.
 *
 * Checking `body.length` after `response.text()` is post-hoc: the whole
 * (potentially huge) body has already been downloaded and held in memory.
 * This streams the body and cancels as soon as the byte budget is exceeded.
 */

export class BoundedResponseError extends Error {
  constructor(label: string, maxBytes: number) {
    super(`${label} returned an unusually large response (over ${Math.round(maxBytes / 1024)} KB). Please try again.`);
    this.name = "BoundedResponseError";
  }
}

export function utf8ByteLength(value: string): number {
  const Encoder = (globalThis as { TextEncoder?: typeof TextEncoder }).TextEncoder;
  if (Encoder) return new Encoder().encode(value).length;
  // Fallback for runtimes without TextEncoder.
  return unescape(encodeURIComponent(value)).length;
}

function decodeUtf8(bytes: Uint8Array): string {
  const Decoder = (globalThis as { TextDecoder?: typeof TextDecoder }).TextDecoder;
  if (Decoder) return new Decoder("utf-8").decode(bytes);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  try {
    return decodeURIComponent(escape(binary));
  } catch {
    return binary;
  }
}

type ReaderLike = {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
  cancel: () => Promise<void> | void;
};

export async function readBoundedText(
  response: Response,
  maxBytes: number,
  label: string
): Promise<string> {
  const budget = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 1024 * 1024;
  const contentLength = Number(response.headers?.get?.("content-length") || 0);
  const body = (response as { body?: { getReader?: () => ReaderLike; cancel?: () => Promise<void> } | null }).body;

  if (contentLength > budget) {
    try { await body?.cancel?.(); } catch { /* best effort */ }
    throw new BoundedResponseError(label, budget);
  }

  const reader = typeof body?.getReader === "function" ? body.getReader() : null;
  if (!reader) {
    // No streaming body in this runtime: fall back to text(), still bounded
    // by byte length (not character count, which undercounts non-Latin text).
    const text = await response.text();
    if (utf8ByteLength(text) > budget) throw new BoundedResponseError(label, budget);
    return text;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.length === 0) continue;
    total += value.length;
    if (total > budget) {
      try { await reader.cancel(); } catch { /* best effort */ }
      throw new BoundedResponseError(label, budget);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return decodeUtf8(merged);
}

export async function readBoundedJson<T>(
  response: Response,
  maxBytes: number,
  label: string
): Promise<T> {
  const text = await readBoundedText(response, maxBytes, label);
  return JSON.parse(text) as T;
}
