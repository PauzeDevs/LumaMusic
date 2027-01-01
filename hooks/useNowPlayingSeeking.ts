import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent
} from "react-native";
import { seekPositionFromScreenX } from "../services/seekPosition";

export { seekPositionFromScreenX };

// A drag fires move events at touch-sample rate. Forwarding each one to the
// audio engine (and, in video mode, the muted video) is a seek storm: every
// seek restarts buffering/decoding, so the song stutters and the final
// position can land behind a queue of stale seeks. Instead the scrub
// position previews immediately in the UI, engine seeks are coalesced to at
// most one per interval with the latest position winning, and releasing the
// finger always lands the exact final position.
const PREVIEW_SEEK_INTERVAL_MS = 300;
// A release within this distance of a just-issued preview seek needs no
// second seek to the same place.
const SEEK_EPSILON_SECONDS = 0.25;
// Cap scrub-preview re-renders; the pending seek target still tracks every
// move event, only the visual state update is throttled.
const SCRUB_UI_INTERVAL_MS = 33;


export function useNowPlayingSeeking(
  duration: number,
  seekTo: (position: number) => unknown
) {
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const progressRef = useRef<View>(null);
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const seekToRef = useRef(seekTo);
  seekToRef.current = seekTo;
  const progressWidthRef = useRef(0);
  const progressLeftRef = useRef(0);
  const progressLeftMeasuredRef = useRef(false);
  const scrubbingRef = useRef(false);
  const pendingPositionRef = useRef<number | null>(null);
  const lastSeekAtRef = useRef(0);
  const lastSeekPositionRef = useRef<number | null>(null);
  const lastScrubUiAtRef = useRef(0);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPreviewTimer = useCallback(() => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    previewTimerRef.current = null;
  }, []);

  // Never fire a queued preview seek after the screen (or hook) is gone.
  useEffect(() => clearPreviewTimer, [clearPreviewTimer]);

  const performSeek = useCallback((position: number) => {
    const currentDuration = durationRef.current;
    const target = currentDuration > 0
      ? Math.min(Math.max(0, position), currentDuration)
      : Math.max(0, position);
    lastSeekAtRef.current = Date.now();
    lastSeekPositionRef.current = target;
    void seekToRef.current(target);
  }, []);

  const schedulePreviewSeek = useCallback(() => {
    // A trailing timer is already armed; it reads the latest pending
    // position when it fires, so intermediate moves are coalesced away.
    if (previewTimerRef.current) return;
    const elapsed = Date.now() - lastSeekAtRef.current;
    if (elapsed >= PREVIEW_SEEK_INTERVAL_MS) {
      const pending = pendingPositionRef.current;
      if (pending !== null) performSeek(pending);
      return;
    }
    previewTimerRef.current = setTimeout(() => {
      previewTimerRef.current = null;
      if (!scrubbingRef.current) return;
      const pending = pendingPositionRef.current;
      if (pending === null) return;
      if (
        lastSeekPositionRef.current !== null &&
        Math.abs(pending - lastSeekPositionRef.current) < SEEK_EPSILON_SECONDS
      ) return;
      performSeek(pending);
    }, PREVIEW_SEEK_INTERVAL_MS - elapsed);
  }, [performSeek]);

  const positionFromEvent = useCallback(
    (event: GestureResponderEvent, screenX: number): number | null => {
      const currentDuration = durationRef.current;
      const width = progressWidthRef.current;
      if (!Number.isFinite(currentDuration) || currentDuration <= 0 || width <= 0) {
        return null;
      }
      // Screen coordinates minus the measured left edge are the proven
      // geometry here (and stay correct on release, where locationX is
      // least reliable); locationX is only a pre-measure fallback.
      if (progressLeftMeasuredRef.current) {
        return seekPositionFromScreenX(screenX, progressLeftRef.current, width, currentDuration);
      }
      const locationX = event.nativeEvent.locationX;
      if (!Number.isFinite(locationX)) return null;
      const fraction = Math.max(0, Math.min(1, locationX / width));
      return currentDuration * fraction;
    },
    []
  );

  const updateScrub = useCallback(
    (event: GestureResponderEvent, screenX: number, forceUi: boolean) => {
      const position = positionFromEvent(event, screenX);
      if (position === null) return;
      pendingPositionRef.current = position;
      const now = Date.now();
      if (forceUi || now - lastScrubUiAtRef.current >= SCRUB_UI_INTERVAL_MS) {
        lastScrubUiAtRef.current = now;
        setScrubPosition(position);
      }
      schedulePreviewSeek();
    },
    [positionFromEvent, schedulePreviewSeek]
  );

  const finishScrub = useCallback(
    (event: GestureResponderEvent, screenX: number) => {
      if (!scrubbingRef.current) return;
      scrubbingRef.current = false;
      clearPreviewTimer();
      // The release point is authoritative; fall back to the last move.
      const releasePosition = positionFromEvent(event, screenX);
      const position = releasePosition ?? pendingPositionRef.current;
      pendingPositionRef.current = null;
      setScrubPosition(null);
      if (position === null) return;
      if (
        lastSeekPositionRef.current !== null &&
        Math.abs(position - lastSeekPositionRef.current) < SEEK_EPSILON_SECONDS &&
        Date.now() - lastSeekAtRef.current < PREVIEW_SEEK_INTERVAL_MS
      ) return;
      performSeek(position);
    },
    [clearPreviewTimer, performSeek, positionFromEvent]
  );

  const refreshGeometry = useCallback(() => {
    progressRef.current?.measureInWindow((x, _y, width) => {
      progressLeftRef.current = x;
      progressLeftMeasuredRef.current = true;
      if (width > 0) progressWidthRef.current = width;
    });
  }, []);

  const progressPanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    // Keep the scrub once it starts; artwork swipe/dismiss must not steal it.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (event, gesture) => {
      // Refresh the measured edge for the moves/release that follow, in
      // case layout shifted without a layout event since mount.
      refreshGeometry();
      scrubbingRef.current = true;
      lastSeekAtRef.current = 0;
      lastSeekPositionRef.current = null;
      // Touch-down seeks immediately (tap-to-seek); moves are throttled.
      updateScrub(event, event.nativeEvent.pageX, true);
    },
    onPanResponderMove: (event) => updateScrub(event, event.nativeEvent.pageX, false),
    onPanResponderRelease: (event) => finishScrub(event, event.nativeEvent.pageX),
    onPanResponderTerminate: (event) => finishScrub(event, event.nativeEvent.pageX)
  }), [updateScrub, finishScrub, refreshGeometry]);

  const onProgressLayout = useCallback((event: LayoutChangeEvent) => {
    progressWidthRef.current = event.nativeEvent.layout.width;
    refreshGeometry();
  }, [refreshGeometry]);

  return {
    progressRef,
    progressPanResponder,
    onProgressLayout,
    scrubPosition,
    isScrubbing: scrubPosition !== null
  };
}
