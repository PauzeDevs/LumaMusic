import { Artwork } from "./Artwork";

type Props = { uri: string; size: number; radius?: number };

/** Artwork already fades in; a second wrapper animation caused double-fade flicker. */
export function AlbumArtwork({ uri, size, radius = 16 }: Props) {
  return <Artwork uri={uri} size={size} radius={radius} />;
}
