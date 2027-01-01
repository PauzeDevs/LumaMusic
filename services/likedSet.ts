/**
 * O(1) liked checks for list rows. Every TrackRow used to run
 * `likedTracks.some(...)` inside its store selector, so one like change
 * re-scanned the whole liked list once per mounted row. The Set is built
 * once per likedTracks array identity and shared by every row.
 */
let cachedFor: readonly { id: string }[] | null = null;
let cachedSet: ReadonlySet<string> = new Set();

export function likedIdSet(likedTracks: readonly { id: string }[]): ReadonlySet<string> {
  if (cachedFor !== likedTracks) {
    cachedFor = likedTracks;
    cachedSet = new Set(likedTracks.map((track) => track.id));
  }
  return cachedSet;
}

export function isLikedId(likedTracks: readonly { id: string }[], id: string): boolean {
  return likedIdSet(likedTracks).has(id);
}
