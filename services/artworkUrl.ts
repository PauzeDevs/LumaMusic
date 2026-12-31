/**
 * Artwork URL validation for untrusted sources (InnerTube payloads and
 * deep-link route params). An arbitrary artwork URL is fetched as soon as
 * the screen opens, so a crafted link could otherwise ping any host
 * (tracking pixel, plain http) just by being opened. Only Google's image
 * CDNs over https are accepted; anything else is dropped.
 */
const ARTWORK_HOST_SUFFIXES = [".googleusercontent.com", ".ggpht.com", ".ytimg.com"];
const ARTWORK_HOSTS = new Set(["googleusercontent.com", "ggpht.com", "ytimg.com"]);

export function isAllowedArtworkUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return ARTWORK_HOSTS.has(host) || ARTWORK_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Sanitise a deep-link artwork param: allowed CDN URL, a relative managed
 * cover path (playlist-covers/…), or "" (no artwork fetched).
 */
export function safeArtworkParam(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !raw) return "";
  if (/^playlist-covers\/[A-Za-z0-9._-]+$/.test(raw)) return raw;
  return isAllowedArtworkUrl(raw) ? raw : "";
}
