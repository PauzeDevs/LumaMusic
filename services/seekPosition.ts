/** Pure seek geometry, unit-tested without React Native. */
/**
 * Seek target from a screen X. Pure for tests: a tap (no move) must seek
 * to the tap point — PanResponder's gesture.moveX is 0 until a move, and
 * using it on release seeked to 0, restarting the song on every tap.
 */
export function seekPositionFromScreenX(
  screenX: number,
  progressLeft: number,
  progressWidth: number,
  duration: number
): number | null {
  if (![screenX, progressLeft, progressWidth, duration].every(Number.isFinite)) return null;
  if (duration <= 0 || progressWidth <= 0) return null;
  const fraction = Math.max(0, Math.min(1, (screenX - progressLeft) / progressWidth));
  return duration * fraction;
}
