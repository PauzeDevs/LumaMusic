import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router, usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LiquidGlassView } from "../modules/liquid-glass/src";
import { BlurView } from "expo-blur";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePlayerStore } from "../store/player";
import { usePreferencesStore } from "../store/preferences";
import { useTheme } from "../theme/useTheme";
import { Artwork } from "./Artwork";
import { LosslessBadge } from "./LosslessBadge";

const TAB_PATHS = new Set(["/", "/search", "/library", "/profile"]);

/** Isolated so per-second position updates do not re-render the whole player. */
function MiniProgress() {
  const { colors } = useTheme();
  const position = usePlayerStore((s) => s.playbackPosition);
  const duration = usePlayerStore((s) => s.playbackDuration);
  const progress = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;
  return (
    <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
      <View style={[styles.progressFill, { width: `${progress}%` as `${number}%`, backgroundColor: colors.accent }]} />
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
  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const { togglePlayback, playNext } = useAudioEngine();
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
  const bottom = TAB_PATHS.has(pathname) ? Math.max(insets.bottom, 10) + 68 : Math.max(insets.bottom, 10);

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
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Text numberOfLines={1} style={[styles.miniArtist, { color: colors.muted, flexShrink: 1 }]}>{track.artist}</Text><LosslessBadge compact /></View>
        </View>
      </Pressable>
      <Pressable onPress={togglePlayback} hitSlop={10} style={styles.transportButton} accessibilityRole="button" accessibilityLabel={isPlaying ? "Pause" : "Play"}>
        <Ionicons name={isPlaying ? "pause" : "play"} size={28} color={colors.text} />
      </Pressable>
      <Pressable onPress={() => void playNext()} hitSlop={10} style={styles.transportButton} accessibilityRole="button" accessibilityLabel="Next track">
        <Ionicons name="play-forward" size={24} color={colors.text} />
      </Pressable>
      <MiniProgress />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  mini: {
    position: "absolute", left: 16, right: 16, height: 62, paddingHorizontal: 10,
    borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, flexDirection: "row",
    alignItems: "center", gap: 6, overflow: "hidden", zIndex: 50, elevation: 12,
    shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }
  },
  miniMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 },
  miniCopy: { flex: 1, gap: 1, minWidth: 0 },
  miniTitle: { fontSize: 15, fontWeight: "600" },
  miniArtist: { fontSize: 13 },
  transportButton: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
  progressTrack: { position: "absolute", bottom: 0, left: 0, right: 0, height: 2 },
  progressFill: { height: 2 }
});
