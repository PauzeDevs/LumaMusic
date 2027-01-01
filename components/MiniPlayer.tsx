import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router, usePathname } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LiquidGlassView } from "../modules/liquid-glass/src";
import { BlurView } from "expo-blur";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePlayerStore } from "../store/player";
import { usePreferencesStore } from "../store/preferences";
import { useTheme } from "../theme/useTheme";
import { createCoalescedCall } from "../services/coalescedCall";
import { Artwork } from "./Artwork";
import { MINI_PLAYER_HEIGHT, MINI_PLAYER_TAB_GAP, TAB_BAR_HEIGHT } from "./bottomChrome";
import { AudioQualityBadge } from "./AudioQualityBadge";

const TAB_PATHS = new Set(["/", "/search", "/library", "/profile"]);

/**
 * Seekable progress strip. Isolated so per-second position updates do not
 * re-render the whole player. Dragging scrubs: the fill follows the finger
 * locally and seek calls are coalesced (80ms, latest wins, flush on
 * release) like every other Audio Lab / transport slider, so a drag can
 * never flood the native bridge.
 */
function MiniProgress() {
  const { colors } = useTheme();
  const position = usePlayerStore((s) => s.playbackPosition);
  const duration = usePlayerStore((s) => s.playbackDuration);
  const { seekTo } = useAudioEngine();
  const width = useRef(1);
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const seekRef = useRef(seekTo);
  seekRef.current = seekTo;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const coalescedRef = useRef<ReturnType<typeof createCoalescedCall<number>> | null>(null);
  if (!coalescedRef.current) {
    coalescedRef.current = createCoalescedCall<number>((seconds) => { void seekRef.current(seconds); }, 80);
  }
  useEffect(() => () => coalescedRef.current?.cancel(), []);
  const update = (x: number) => {
    const ratio = Math.max(0, Math.min(1, x / width.current));
    setScrubRatio(ratio);
    if (durationRef.current > 0) coalescedRef.current?.push(ratio * durationRef.current);
  };
  const finish = () => { coalescedRef.current?.flush(); setScrubRatio(null); };
  const responder = useMemo(() => PanResponder.create({
    // Drag-only seek: the strip overlays the bottom of the transport
    // buttons, so claiming the touch on press-down stole play/next taps
    // (and seeked on a stray tap). Only a clear horizontal drag claims it;
    // a tap falls through to the button underneath.
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) =>
      durationRef.current > 0 && Math.abs(gesture.dx) > 10 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
    onPanResponderGrant: (event) => update(event.nativeEvent.locationX),
    onPanResponderMove: (event) => update(event.nativeEvent.locationX),
    onPanResponderRelease: finish,
    onPanResponderTerminate: finish
  }), []);
  const progress = scrubRatio !== null
    ? scrubRatio * 100
    : duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;
  return (
    <View
      {...responder.panHandlers}
      onLayout={(event) => { width.current = Math.max(1, event.nativeEvent.layout.width); }}
      style={styles.progressTouch}
      accessibilityRole="adjustable"
      accessibilityLabel="Seek"
      accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(scrubRatio !== null ? scrubRatio * duration : position) }}
      accessibilityActions={[{ name: "increment", label: "Forward 10 seconds" }, { name: "decrement", label: "Back 10 seconds" }]}
      onAccessibilityAction={(event) => {
        const delta = event.nativeEvent.actionName === "increment" ? 10 : event.nativeEvent.actionName === "decrement" ? -10 : 0;
        if (delta !== 0 && duration > 0) void seekTo(Math.max(0, Math.min(duration, position + delta)));
      }}
    >
      <View style={[styles.progressTrack, scrubRatio !== null && styles.progressTrackActive, { backgroundColor: colors.border }]}>
        <View style={[styles.progressFill, { width: `${progress}%` as `${number}%`, backgroundColor: colors.accent }]} />
      </View>
    </View>
  );
}

/**
 * Global mini-player: rendered above the tab bar on tab screens and above the
 * bottom safe area on pushed screens (playlist, artist, liked, ...), so
 * playback controls never disappear when navigating deeper. Hidden on the
 * full player and lyrics, which have their own transport.
 */
export function MiniPlayer() {
  const { colors, isDark, blurTint, radius, glass } = useTheme();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const track = usePlayerStore((s) => s.displayTrack ?? s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playbackIntent = usePlayerStore((s) => s.playbackIntent);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  // Icon follows intent, not isPlaying: while buffering isPlaying is false
  // but a tap pauses, so a "play" icon contradicted the tap action.
  const showPause = isPlaying || (playbackIntent && isBuffering);
  const { togglePlayback, playNext, playPrevious } = useAudioEngine();
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const entrance = useRef(new Animated.Value(0)).current;
  const wasVisible = useRef(false);

  const hidden = pathname === "/now-playing" || pathname === "/lyrics";
  const visible = Boolean(track) && !hidden;

  useEffect(() => {
    // Animate only when the player first appears, not on every track change.
    if (visible && !wasVisible.current) {
      if (motionStyle === "off") {
        entrance.setValue(1);
      } else {
        entrance.setValue(0);
        Animated.spring(entrance, {
          toValue: 1,
          damping: motionStyle === "subtle" ? 25 : 19,
          stiffness: motionStyle === "subtle" ? 145 : 190,
          mass: 0.8,
          useNativeDriver: true
        }).start();
      }
    } else if (visible) {
      entrance.setValue(1);
    }
    wasVisible.current = visible;
  }, [visible, motionStyle, entrance]);

  if (!track || hidden) return null;
  const material = isDark ? glass.materialDark : glass.materialLight;
  const bottom = TAB_PATHS.has(pathname) ? Math.max(insets.bottom, 10) + TAB_BAR_HEIGHT + MINI_PLAYER_TAB_GAP : Math.max(insets.bottom, 10);

  return (
    <Animated.View
      style={[
        styles.mini,
        {
          bottom,
          backgroundColor: material,
          borderColor: colors.border,
          borderRadius: radius.mini,
          opacity: entrance,
          transform: [
            { translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) },
            { scale: entrance.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) }
          ]
        }
      ]}
    >
      <BlurView pointerEvents="none" intensity={glass.blurIntensity} tint={blurTint} style={StyleSheet.absoluteFill} />
      {glass.liquid ? <LiquidGlassView cornerRadius={radius.mini} style={StyleSheet.absoluteFill} /> : null}
      <Pressable
        style={styles.miniMain}
        onPress={() => router.navigate("/now-playing")}
        accessibilityRole="button"
        accessibilityLabel={`Now playing: ${track.title} by ${track.artist}. Open player`}
      >
        <Artwork uri={track.artwork} size={44} radius={Math.max(6, radius.artwork - 4)} />
        <View style={styles.miniCopy}>
          <Text numberOfLines={1} style={[styles.miniTitle, { color: colors.text }]}>{track.title}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Text numberOfLines={1} style={[styles.miniArtist, { color: colors.muted, flexShrink: 1 }]}>{track.artist}</Text><AudioQualityBadge compact /></View>
        </View>
      </Pressable>
      <Pressable onPress={() => void playPrevious()} hitSlop={4} style={styles.transportButton} accessibilityRole="button" accessibilityLabel="Previous track">
        <Ionicons name="play-back" size={24} color={colors.text} />
      </Pressable>
      <Pressable onPress={togglePlayback} hitSlop={4} style={styles.transportButton} accessibilityRole="button" accessibilityLabel={showPause ? "Pause" : "Play"}>
        <Ionicons name={showPause ? "pause" : "play"} size={28} color={colors.text} />
      </Pressable>
      <Pressable onPress={() => void playNext()} hitSlop={4} style={styles.transportButton} accessibilityRole="button" accessibilityLabel="Next track">
        <Ionicons name="play-forward" size={24} color={colors.text} />
      </Pressable>
      <MiniProgress />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  mini: {
    position: "absolute", left: 16, right: 16, height: MINI_PLAYER_HEIGHT, paddingHorizontal: 10,
    borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, flexDirection: "row",
    alignItems: "center", gap: 6, overflow: "hidden", zIndex: 50, elevation: 12,
    shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }
  },
  miniMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0, minHeight: 48 },
  miniCopy: { flex: 1, gap: 1, minWidth: 0 },
  miniTitle: { fontSize: 15, fontWeight: "600" },
  miniArtist: { fontSize: 13 },
  transportButton: { width: 40, height: 48, alignItems: "center", justifyContent: "center" },
  // Tall invisible hit strip along the bottom edge; the visible bar stays
  // thin and thickens slightly while scrubbing.
  progressTouch: { position: "absolute", bottom: 0, left: 0, right: 0, height: 20, justifyContent: "flex-end" },
  progressTrack: { height: 2 },
  progressTrackActive: { height: 4 },
  progressFill: { height: "100%" }
});
