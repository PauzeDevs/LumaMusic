export type MusicTrack = {
  id: string; title: string; artist: string; artwork: string; durationMs: number;
  // Only sources the app can actually play. The dead "mock"/"audius"
  // literals were removed; persisted entries with those sources have no
  // playback route and surface as unsupported instead of pretending.
  source: "youtube_music" | "local";
  sourceTrackId?: string; youtubeVideoId?: string; youtubeUrl?: string; localUri?: string;
  isStreamable?: boolean; permalink?: string; genre?: string; playCount?: number; album?: string;
  /** UC… artist channel id and artist photo, when the source provides them (not song artwork). */
  artistId?: string; artistArtwork?: string;
  /** Optional audio features for Automix/Autoplay when a source provides them. */
  bpm?: number; musicalKey?: string; energy?: number;
};
export type MusicPlaylist = {
  id: string; title: string; subtitle: string; artwork: string; trackIds: string[];
  source?: "youtube_music" | "local";
  sourcePlaylistId?: string; trackCount?: number; permalink?: string;
};
export type MusicArtist = {
  id: string; sourceArtistId: string; name: string; handle: string; bio: string;
  artwork: string; followerCount: number; trackCount: number;
};
