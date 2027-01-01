import { useSafeAreaInsets } from "react-native-safe-area-context";
import { bottomContentPadding } from "../services/bottomChrome";

export { MINI_PLAYER_HEIGHT, MINI_PLAYER_TAB_GAP, TAB_BAR_HEIGHT, bottomContentPadding } from "../services/bottomChrome";

/** Bottom padding for scroll content so nothing hides under the chrome. */
export function useBottomContentPadding(tabScreen = false): number {
  const insets = useSafeAreaInsets();
  return bottomContentPadding(insets.bottom, tabScreen);
}
