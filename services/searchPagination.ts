export type SearchPage<T> = {
  items: T[];
  continuationTokens: string[];
};

export async function collectSearchPages<T extends { id: string }>(
  initialPage: SearchPage<T>,
  limit: number,
  fetchPage: (continuation: string) => Promise<SearchPage<T>>,
  maxPages = 6
): Promise<T[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (safeLimit === 0) return [];
  const collected: T[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  let page = initialPage;

  const pageLimit = Math.max(1, Math.min(12, Math.floor(maxPages)));
  let pagesProcessed = 0;
  while (pagesProcessed < pageLimit) {
    for (const item of page.items) {
      if (!item?.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      collected.push(item);
      if (collected.length >= safeLimit) return collected;
    }
    pagesProcessed += 1;
    if (pagesProcessed >= pageLimit) break;
    const token = page.continuationTokens.find((candidate) =>
      typeof candidate === "string" && candidate.length > 0 && !seenTokens.has(candidate)
    );
    if (!token) break;
    seenTokens.add(token);
    page = await fetchPage(token);
  }

  return collected;
}
