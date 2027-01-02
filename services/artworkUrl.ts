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
 * Best-quality artwork, always — regardless of connection. Google image
 * CDNs encode the served size in the URL (=w120-h120, =s88, /s120/…), so
 * stored/imported/route-param URLs that bypassed InnerTube parsing were
 * stuck at thumbnail size. Rewrite every known size token to 1200px and
 * ytimg video thumbs to maxresdefault. Non-CDN URLs pass through
 * unchanged (callers validate hosts where the source is untrusted).
 */
export function bestArtworkUrl(value: string): string {
  if (!value || !isAllowedArtworkUrl(value)) return value;
  let url = value;
  // ytimg: /vi/<id>/hqdefault.jpg (also mq/sd/default, webp variants)
  url = url.replace(
    /(\/vi\/[A-Za-z0-9_-]+\/)(?:default|mqdefault|hqdefault|sddefault|hq720)(\.(?:jpg|webp))/,
    "$1maxresdefault$2"
  );
  // googleusercontent/ggpht sizing suffixes, preserving trailing flags
  // like -l90-rj / -c / -k-no: =w120-h120-l90-rj -> =w1200-h1200-l90-rj
  url = url
    .replace(/=w\d+-h\d+/g, "=w1200-h1200")
    .replace(/=s\d+(?=[-/?#]|$)/g, "=s1200")
    .replace(/=w\d+(?=[-/?#]|$)/g, "=w1200")
    .replace(/=h\d+(?=[-/?#]|$)/g, "=h1200")
    .replace(/\/s\d+\//g, "/s1200/")
    .replace(/-w\d+-h\d+/g, "-w1200-h1200");
  return url;
}

/**
 * Sanitise a deep-link artwork param: allowed CDN URL, a relative managed
 * cover path (playlist-covers/…), or "" (no artwork fetched).
 */
export function safeArtworkParam(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !raw) return "";
  if (/^playlist-covers\/[A-Za-z0-9._-]+$/.test(raw)) return raw;
  return isAllowedArtworkUrl(raw) ? bestArtworkUrl(raw) : "";
}

/** Compatibility alias (PR #169 name); strips CDN flags after the size. */
export function upgradeArtworkUrl(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  return bestArtworkUrl(value).replace(/(=w1200-h1200|=s1200|=w1200)(?:-[a-z0-9]+)+/g, "$1");
}
