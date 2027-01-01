import { QueryClient } from "@tanstack/react-query";

/**
 * The app-wide TanStack Query cache. It lives here (not in
 * app/_layout.tsx) so clear-local-data can cancel in-flight queries
 * and empty the cache: search/artist/chart results derived from the
 * cleared library must not outlive the clear in this session.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 60_000, gcTime: 2 * 60_000, retry: 1, refetchOnWindowFocus: false }
  }
});
