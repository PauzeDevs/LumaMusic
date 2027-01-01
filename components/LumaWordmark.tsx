import { Image } from "react-native";
import { LOGO_TRANSPARENT_ASPECT, LOGO_TRANSPARENT_URI } from "./logoTransparent";

/**
 * LumaMusic logo with a transparent background (derived from Aarav's real
 * logo asset, cream background removed) so it sits directly on Re'cap
 * cards, share-lyrics cards and editorial covers with no cream box.
 */
export function LumaWordmark({ height = 15 }: { height?: number }) {
  return (
    <Image
      accessibilityLabel="LumaMusic"
      source={{ uri: LOGO_TRANSPARENT_URI }}
      style={{ height, width: height * LOGO_TRANSPARENT_ASPECT }}
      resizeMode="contain"
    />
  );
}
