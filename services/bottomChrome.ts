/**
 * Shared geometry for the floating bottom chrome (glass tab bar + mini
 * player). Screens used to hard-code 110/120pt bottom padding, which the
 * mini player (62pt, sitting above the 60pt tab bar) overran on tab
 * screens — the last row stayed hidden behind it. One source of truth:
 * tab screens need tab bar + gap + mini player + breathing room
 * (~150 + bottom inset); pushed screens only carry the mini player.
 */
export const MINI_PLAYER_HEIGHT = 62;
export const TAB_BAR_HEIGHT = 60;
/** Gap between the tab bar's top edge and the mini player's bottom edge. */
export const MINI_PLAYER_TAB_GAP = 8;

export function bottomContentPadding(insetBottom: number, tabScreen: boolean): number {
  const inset = Math.max(insetBottom, 10);
  return tabScreen
    ? inset + TAB_BAR_HEIGHT + MINI_PLAYER_TAB_GAP + MINI_PLAYER_HEIGHT + 20
    : inset + MINI_PLAYER_HEIGHT + 20;
}
