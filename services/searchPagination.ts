export type SearchPage<T> = {
  items: T[];
  continuationTokens: string[];
};

export type CollectedSearchPages<T> = {
  items: T[];
  /**
   * True when a later page failed and `items` holds only what was gathered
   * before the failure. Callers can show the partial results (and say so)
   * instead of discarding good results for a full-screen error.
   */
  partial: boolean;
};

/**
 * Collect items across InnerTube continuation pages until `limit` unique
 * items are gathered or pages run out. Limits are sanitised: a NaN limit
 * or page cap must not silently return nothing or loop forever.
 *
 * A failure fetching a later page returns what was already collected with
 * `partial: true` — page 1's good results are never thrown away because
 * page 2 rate-limited. (The first page is supplied by the caller, so its
 * failure still surfaces there.)
 */
export async function collectSearchPagesDetailed<T extends { id: string }>(
  initialPage: SearchPage<T>,
  limit: number,
  fetchPage: (continuation: string) => Promise<SearchPage<T>>,
  maxPages = 6,
  /**
   * Counts how many collected items survive the caller's post-filter
   * (dedupe / placeholder-drop / ranking). Pagination continues until
   * that post-filter count reaches `limit`, so dropped rows are
   * replaced from later pages instead of shrinking the result.
   */
  countCollected?: (items: T[]) => number
): Promise<CollectedSearchPages<T>> {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(1000, Math.floor(limit))) : 0;
  if (safeLimit === 0) return { items: [], partial: false };
  const pageLimit = Number.isFinite(maxPages)
    ? Math.max(1, Math.min(12, Math.floor(maxPages)))
    : 6;
  const collected: T[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  let page: SearchPage<T> | null = initialPage;

  for (let pagesProcessed = 0; page && pagesProcessed < pageLimit; pagesProcessed += 1) {
    const items = Array.isArray(page.items) ? page.items : [];
    for (const item of items) {
      if (!item?.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      collected.push(item);
      if (!countCollected && collected.length >= safeLimit) return { items: collected, partial: false };
    }
    if (countCollected && countCollected(collected) >= safeLimit) {
      return { items: collected, partial: false };
    }
    if (pagesProcessed + 1 >= pageLimit) break;
    const tokens = Array.isArray(page.continuationTokens) ? page.continuationTokens : [];
    const token = tokens.find(
      (candidate) =>
        typeof candidate === "string" &&
        candidate.length > 0 &&
        candidate.length <= 8192 &&
        !seenTokens.has(candidate)
    );
    if (!token) break;
    seenTokens.add(token);
    try {
      page = await fetchPage(token);
    } catch {
      return { items: collected, partial: true };
    }
  }

  return { items: collected, partial: false };
}

export async function collectSearchPages<T extends { id: string }>(
  initialPage: SearchPage<T>,
  limit: number,
  fetchPage: (continuation: string) => Promise<SearchPage<T>>,
  maxPages = 6,
  countCollected?: (items: T[]) => number
): Promise<T[]> {
  const { items } = await collectSearchPagesDetailed(initialPage, limit, fetchPage, maxPages, countCollected);
  return items;
}

/**
 * Append a playlist/album page, dropping only page-boundary overlap.
 *
 * Continuation pages sometimes repeat the tail of the previous page at
 * their head; that repeated run is overlap, not content. Intentional
 * repeats elsewhere — the same song twice in one page, or again later in
 * the playlist — are preserved. The overlap is the longest run where the
 * collected tail equals the new page's head.
 */
export function appendPageWithBoundaryDedupe<T extends { id: string }>(
  collected: T[],
  pageItems: T[]
): T[] {
  if (collected.length === 0 || pageItems.length === 0) return [...collected, ...pageItems];
  const maxOverlap = Math.min(collected.length, pageItems.length);
  let overlap = 0;
  for (let size = maxOverlap; size > 0; size -= 1) {
    let matches = true;
    for (let offset = 0; offset < size; offset += 1) {
      if (collected[collected.length - size + offset].id !== pageItems[offset].id) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = size;
      break;
    }
  }
  return [...collected, ...pageItems.slice(overlap)];
}
