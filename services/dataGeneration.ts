/**
 * Generation token for "clear local data".
 *
 * Async writers (translation cache writes, import history, cache
 * population from in-flight network requests, debounced store
 * persistence) capture the generation when they start and check it
 * before writing. Clearing local data bumps the generation first, so a
 * writer that started before the clear can never resurrect cleared
 * data when it finishes afterwards — no matter how late it lands.
 *
 * This module imports nothing so every layer (stores, services,
 * provider) can use it without import cycles.
 */

let generation = 0;

/** Current generation; capture before starting async work. */
export function getDataGeneration(): number {
  return generation;
}

/** Invalidate every writer that captured an earlier generation. */
export function bumpDataGeneration(): number {
  generation += 1;
  return generation;
}

/** True when no clear has happened since `captured` was taken. */
export function isCurrentDataGeneration(captured: number): boolean {
  return captured === generation;
}
