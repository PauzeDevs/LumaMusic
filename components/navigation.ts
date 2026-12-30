import { router, type Href } from "expo-router";

let lastHref = "";
let lastAt = 0;

/**
 * Push a detail screen, ignoring an identical push from a double-tap.
 * Singleton screens should use router.navigate instead so they are not
 * stacked repeatedly.
 */
export function pushOnce(href: Href) {
  const key = JSON.stringify(href);
  const now = Date.now();
  if (key === lastHref && now - lastAt < 700) return;
  lastHref = key;
  lastAt = now;
  router.push(href);
}

/** Go back when possible; on a deep link with no history, land on `fallback`. */
export function goBackOr(fallback: Href = "/(tabs)") {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}
