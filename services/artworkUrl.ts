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
  return isAllowedArtworkUrl(raw) ? upgradeArtworkUrl(raw) : "";
}

/**
 * Highest-resolution artwork regardless of connection: Google image CDN
 * URLs carry a size suffix (=w60-h60, =s88…); rewrite to 1200px so stored
 * low-res URLs from older fetches also render sharp. ytimg thumbnails go
 * to maxresdefault. Non-CDN/local URIs pass through untouched; a failed
 * high-res load falls back in the Artwork component, never pre-emptively.
 */
export function upgradeArtworkUrl(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  if (!isAllowedArtworkUrl(value)) return value;
  if (/i\.ytimg\.com\/vi\//.test(value)) {
    return value.replace(/\/(?:default|mqdefault|hqdefault|sddefault)\.jpg/, "/maxresdefault.jpg");
  }
  if (/=w\d+-h\d+/.test(value)) return value.replace(/=w\d+-h\d+(?:-[a-z0-9]+)*/g, "=w1200-h1200");
  if (/=s\d+/.test(value)) return value.replace(/=s\d+(?:-[a-z0-9]+)*/g, "=s1200");
  return value.replace(/=w\d+(?:-[a-z0-9]+)*/g, "=w1200");
}
