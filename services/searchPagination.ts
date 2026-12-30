export type SearchPage<T> = {
  items: T[];
  continuationTokens: string[];
};

/**
 * Collect items across InnerTube continuation pages until `limit` unique
 * items are gathered or pages run out. Limits are sanitised: a NaN limit
 * or page cap must not silently return nothing or loop forever.
 */
export async function collectSearchPages<T extends { id: string }>(
  initialPage: SearchPage<T>,
  limit: number,
  fetchPage: (continuation: string) => Promise<SearchPage<T>>,
  maxPages = 6
): Promise<T[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(1000, Math.floor(limit))) : 0;
  if (safeLimit === 0) return [];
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
      if (collected.length >= safeLimit) return collected;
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
    page = await fetchPage(token);
  }

  return collected;
}
