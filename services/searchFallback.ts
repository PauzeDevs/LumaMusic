/** Pure helpers for InnerTube search resilience (unit-tested). */

export type InnerTubeProfile = {
  clientName: string;
  clientVersion: string;
  hl: string;
  gl: string;
  visitorData?: string;
};

export const SEARCH_PROFILES: InnerTubeProfile[] = [
  { clientName: "WEB_REMIX", clientVersion: "1.20260707.12.00", hl: "en", gl: "US" },
  // Fallback rotates locale + a freshly fetched visitorData: a stale or
  // missing visitor identity is the usual cause of InnerTube 403s on
  // search while other endpoints still work.
  { clientName: "WEB_REMIX", clientVersion: "1.20260707.12.00", hl: "en", gl: "IN" }
];

/** Retry once (with the fallback profile) only for transient/identity failures. */
export function shouldRetryInnerTube(status: number | undefined, message: string): boolean {
  if (status === 403 || status === 429) return true;
  if (status !== undefined && status >= 500) return true;
  return /timed out|network|fetch/i.test(message);
}

export function extractVisitorData(html: string): string | undefined {
  const match = html.match(/"visitorData"\s*:\s*"([A-Za-z0-9_%-]{10,})"/);
  return match ? decodeURIComponent(match[1]) : undefined;
}

/** Small TTL cache so repeat searches / category switches are instant. */
export class TtlCache<T> {
  private entries = new Map<string, { at: number; value: T }>();
  constructor(private ttlMs: number, private maxEntries = 60) {}
  get(key: string, now = Date.now()): T | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (now - hit.at > this.ttlMs) { this.entries.delete(key); return undefined; }
    return hit.value;
  }
  set(key: string, value: T, now = Date.now()): void {
    this.entries.set(key, { at: now, value });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
  clear(): void { this.entries.clear(); }
}
