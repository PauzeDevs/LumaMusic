import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { goBackOr } from "../components/navigation";
import { AudioQualityBadge } from "../components/AudioQualityBadge";
import { BackButton } from "../components/BackButton";
import { router } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Animated, AppState, Easing, Image, Modal, PanResponder, Pressable, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";
import type { LyricsProviderPreference, PlayerStyle, ProgressBarStyle, SurfaceStyle } from "../store/preferences";
import type { MusicTrack } from "../types/music";
import { sleepTimerRemainingMinutes, usePlayerStore } from "../store/player";
import { useLibraryStore } from "../store/library";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePreferencesStore } from "../store/preferences";
import { useNowPlayingSeeking } from "../hooks/useNowPlayingSeeking";
import { useNowPlayingArtworkMotion } from "../hooks/useNowPlayingArtworkMotion";
import { GlassActionPill } from "../components/GlassPills";
import { LyricsQuoteIcon } from "../components/LyricsQuoteIcon";
import { YouTubeMusicVideoPlayer, type YouTubeMusicVideoPlayerHandle } from "../components/YouTubeMusicVideoPlayer";
import { findMatchingYouTubeMusicVideo, hasMusicVideo, isValidYouTubeVideoId } from "../services/youtubeMusicVideoMatch";
import { getLyrics, preferSyncedLyrics, stableActiveLyricIndex, type LyricsState } from "../services/lyrics";
import { artworkUrlForSize, bestArtworkUrl } from "../services/artworkUrl";
import { isLikedId } from "../services/likedSet";
import { Artwork } from "../components/Artwork";

function playerStyleForLayout(style: PlayerStyle, width: number, height: number) {
  // Keep the artwork proportional to the available viewport so the transport
  // controls and metadata remain reachable on short Android screens.
  const availableWidth = Math.max(132, width - 44);
  const compact = style === "compact";
  // Reserve roughly 500pt for the header, metadata, progress, transport and
  // bottom actions so the floating card can be as large as Apple Music's
  // without pushing controls off short screens.
  const preferred = compact
    ? Math.min(width * 0.58, height * 0.26, 228)
    : Math.min(availableWidth, height - 500, 360);
  const minimum = compact ? 132 : 144;
  return Math.max(minimum, Math.min(availableWidth, preferred));
}

function formatTime(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return Math.floor(safeSeconds / 60) + ":" + String(safeSeconds % 60).padStart(2, "0");
}

type NowPlayingStyles = ReturnType<typeof createStyles>;

/**
 * Progress + times, isolated from the rest of Now Playing. Position ticks
 * arrive ~4x/sec from the native emitter; subscribing here (and only here,
 * plus the lyrics overlay while it is open) means a tick re-renders this
 * small subtree instead of the whole blurred screen — artwork, gradients,
 * controls and modals included. That whole-screen re-render at 4Hz was a
 * steady jank/memory load during playback.
 */
const ProgressSection = memo(function ProgressSection({
  styles,
  colors,
  progressBarStyle,
  trackDurationMs,
  onSeek
}: {
  styles: NowPlayingStyles;
  colors: ThemePalette;
  progressBarStyle: ProgressBarStyle;
  trackDurationMs: number;
  onSeek: (seconds: number) => Promise<unknown> | unknown;
}) {
  const playbackPosition = usePlayerStore((s) => s.playbackPosition);
  const playbackDuration = usePlayerStore((s) => s.playbackDuration);
  const displayDuration = playbackDuration || trackDurationMs / 1000;
  const { progressRef, progressPanResponder, onProgressLayout, scrubPosition } =
    useNowPlayingSeeking(displayDuration, onSeek);
  // While scrubbing, preview the finger's position; the audio position
  // catches up via the hook's throttled preview seeks and release seek.
  const effectivePosition = scrubPosition ?? playbackPosition;
  const progress = displayDuration > 0
    ? Math.min(100, Math.max(0, (effectivePosition / displayDuration) * 100))
    : 0;
  const accentColor = colors.accent;
  return (
    <View style={styles.progressArea}>
      {/* Enlarged hit area around the thin track; negative margins
          keep the Apple layout footprint exactly where it was. */}
      <View ref={progressRef} style={[
        styles.progressHitArea,
        progressBarStyle === "waveform" && styles.progressHitAreaWaveform
      ]} onLayout={onProgressLayout} {...progressPanResponder.panHandlers}
        accessibilityRole="adjustable"
        accessibilityLabel="Seek"
        accessibilityValue={{ min: 0, max: Math.round(displayDuration), now: Math.round(effectivePosition), text: `${formatTime(effectivePosition)} of ${formatTime(displayDuration)}` }}
        accessibilityActions={[{ name: "increment", label: "Forward 10 seconds" }, { name: "decrement", label: "Back 10 seconds" }]}
        onAccessibilityAction={(event) => {
          const delta = event.nativeEvent.actionName === "increment" ? 10 : event.nativeEvent.actionName === "decrement" ? -10 : 0;
          if (delta !== 0 && displayDuration > 0) void onSeek(Math.max(0, Math.min(displayDuration, effectivePosition + delta)));
        }}
      >
        <View pointerEvents="none" style={[
          styles.progressTrack,
          progressBarStyle === "classic" && styles.progressTrackClassic,
          progressBarStyle === "waveform" && styles.progressTrackWaveform
        ]}>
          {progressBarStyle === "waveform" ? (
            <View style={styles.waveformBars}>
              {Array.from({ length: 42 }, (_, index) => {
                const height = 7 + Math.round(Math.abs(Math.sin(index * 1.17) * Math.cos(index * 0.39)) * 19);
                return <View key={index} style={[styles.waveformBar, { height, backgroundColor: index / 42 <= progress / 100 ? accentColor : colors.subtle }]} />;
              })}
              <View style={[styles.waveformThumb, { left: `${progress}%`, backgroundColor: accentColor }]} />
            </View>
          ) : (
            <View style={[styles.progressFill, { width: `${progress}%` }]} />
          )}
        </View>
        {scrubPosition !== null && progressBarStyle !== "waveform" ? (
          <View pointerEvents="none" style={[styles.progressScrubThumb, { left: `${progress}%` }]} />
        ) : null}
      </View>
      <View style={styles.timeRow}>
        <Text style={styles.time}>{formatTime(effectivePosition)}</Text>
        <Text style={[styles.time, styles.timeRight]}>-{formatTime(Math.max(0, displayDuration - effectivePosition))}</Text>
      </View>
    </View>
  );
});

/**
 * Inline lyrics overlay, isolated for the same reason as ProgressSection:
 * it is the only other subtree that needs the 4Hz position (active line /
 * sung words), and it only subscribes while mounted (lyrics open).
 */
/** One sung word: colour sweeps in with a short timing instead of
 * flipping binary at the 4Hz position tick. */
const LyricWord = memo(function LyricWord({ text, sung, trailingSpace, motionOff }: {
  text: string; sung: boolean; trailingSpace: boolean; motionOff: boolean;
}) {
  const amount = useRef(new Animated.Value(sung ? 1 : 0)).current;
  useEffect(() => {
    if (motionOff) { amount.setValue(sung ? 1 : 0); return; }
    const animation = Animated.timing(amount, {
      toValue: sung ? 1 : 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: false
    });
    animation.start();
    return () => animation.stop();
  }, [sung, motionOff, amount]);
  const color = useMemo(() => amount.interpolate({
    inputRange: [0, 1],
    outputRange: ["rgba(255,255,255,0.45)", "rgba(255,255,255,1)"]
  }), [amount]);
  const wordStyle = useMemo(() => ({ color }), [color]);
  return <Animated.Text style={wordStyle}>{text}{trailingSpace ? " " : ""}</Animated.Text>;
});

/**
 * One lyric line. Scale/opacity spring toward targets based on distance
 * from the active line. Transforms do not affect layout, so line offsets
 * (and therefore scroll targets) never move — no jump when a line
 * activates.
 */
const LyricLine = memo(function LyricLine({ styles, index, text, words, playbackPosition, distance, plain, motionOff, onLayoutLine, onPressLine, onLongPressLine }: {
  styles: NowPlayingStyles;
  index: number;
  text: string;
  words?: { text: string; time: number }[];
  /** Only the active line receives the ticking position; every other line
   * gets undefined so the 50ms lyric tick cannot defeat memo and
   * re-render the whole list 20x/sec. */
  playbackPosition?: number;
  distance: number;
  plain?: boolean;
  motionOff: boolean;
  onLayoutLine: (index: number, y: number) => void;
  onPressLine: (index: number) => void;
  onLongPressLine: () => void;
}) {
  const active = distance === 0;
  const targetOpacity = plain ? 0.92 : active ? 1 : distance === 1 ? 0.58 : distance === 2 ? 0.44 : 0.32;
  const targetScale = plain ? 1 : active ? 1.03 : 0.98;
  const opacity = useRef(new Animated.Value(targetOpacity)).current;
  const scale = useRef(new Animated.Value(targetScale)).current;
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current || motionOff) {
      firstRender.current = false;
      opacity.setValue(targetOpacity);
      scale.setValue(targetScale);
      return;
    }
    const animations = [
      Animated.spring(opacity, { toValue: targetOpacity, damping: 20, stiffness: 170, mass: 0.9, useNativeDriver: true }),
      Animated.spring(scale, { toValue: targetScale, damping: 17, stiffness: 150, mass: 0.9, useNativeDriver: true })
    ];
    animations.forEach((a) => a.start());
    return () => animations.forEach((a) => a.stop());
  }, [targetOpacity, targetScale, motionOff, opacity, scale]);
  const lineViewStyle = useMemo(
    () => ({
      // Clamp spring overshoot: opacity must never dip to invisible.
      opacity: opacity.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0.3, 0.3, 1], extrapolate: "clamp" as const }),
      transformOrigin: "left center" as const,
      transform: [{ scale: scale.interpolate({ inputRange: [0.96, 1.03], outputRange: [0.96, 1.03], extrapolate: "clamp" as const }) }]
    }),
    [opacity, scale]
  );
  return (
    <Pressable onLayout={(event) => onLayoutLine(index, event.nativeEvent.layout.y)}
      onPress={() => onPressLine(index)} onLongPress={onLongPressLine}
      accessibilityRole="button" accessibilityLabel={text}>
      <Animated.View style={lineViewStyle}>
        <Text style={[styles.lyricLine, active && styles.lyricLineActive]}>
          {words?.length ? words.map((word, wordIndex) => (
            <LyricWord key={wordIndex} text={word.text} sung={word.time <= (playbackPosition ?? -Infinity)}
              trailingSpace={wordIndex < words.length - 1} motionOff={motionOff} />
          )) : text}
        </Text>
      </Animated.View>
    </Pressable>
  );
});

/**
 * Interpolated playback position for lyrics. Native state arrives every
 * ~250ms, so the active line visibly lagged the vocal. Between updates we
 * advance the last reported position by wall-clock elapsed (50ms tick)
 * and add a small +150ms compensation for bridge/render latency, so line
 * and word highlighting land on the beat instead of after it.
 */
function useLyricsPosition(): number {
  const position = usePlayerStore((s) => s.playbackPosition);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  // Same adjusted position as the full lyrics screen: the user's sync
  // offset applies here too (the overlay used to ignore it).
  const lyricsSyncOffsetMs = usePreferencesStore((s) => s.lyricsSyncOffsetMs);
  const [now, setNow] = useState(() => Date.now());
  const anchor = useRef({ position, at: Date.now() });
  useEffect(() => { anchor.current = { position, at: Date.now() }; }, [position]);
  useEffect(() => {
    if (!isPlaying) return;
    const id = setInterval(() => setNow(Date.now()), 50);
    return () => clearInterval(id);
  }, [isPlaying]);
  const offsetSeconds = lyricsSyncOffsetMs / 1000;
  const candidate = !isPlaying
    ? position - offsetSeconds
    : anchor.current.position + (now - anchor.current.at) / 1000 + 0.15 - offsetSeconds;
  // Monotonic while playing: extrapolated position runs ahead of the
  // next native tick, which then snaps it backwards across a line
  // boundary and flickers the active line. A real seek back (>0.4s)
  // still resets.
  const last = useRef(candidate);
  if (!isPlaying || candidate < last.current - 0.4 || candidate > last.current + 2) {
    last.current = candidate;
  } else if (candidate > last.current) {
    last.current = candidate;
  }
  return last.current;
}

const LyricsOverlay = memo(function LyricsOverlay({
  styles,
  colors,
  track,
  liked,
  artworkFailed,
  lyricsProvider,
  onToggleLike,
  onMenu,
  onSeek
}: {
  styles: NowPlayingStyles;
  colors: ThemePalette;
  track: MusicTrack;
  liked: boolean;
  artworkFailed: boolean;
  lyricsProvider: LyricsProviderPreference;
  onToggleLike: () => void;
  onMenu: () => void;
  onSeek: (seconds: number) => unknown;
}) {
  const playbackPosition = useLyricsPosition();
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const motionOff = motionStyle === "off";
  const [overlayLyrics, setOverlayLyrics] = useState<LyricsState>({ status: "unconfigured" });
  const lyricsScrollRef = useRef<ScrollView>(null);
  const lyricLineOffsets = useRef<number[]>([]);
  // Spring-driven scroll: an Animated.Value springs to the active line and
  // a listener applies it with animated:false each frame. That gives one
  // continuous critically-damped glide instead of restarting the native
  // scrollTo animation on every line change (the old jump/stutter).
  const scrollY = useRef(new Animated.Value(0)).current;
  const scrollAnimation = useRef<Animated.CompositeAnimation | null>(null);
  // Hold: after the user drags, auto-scroll stays out of the way until
  // they tap "Back to current line" (a 3s timeout used to yank the list
  // back while they were still reading).
  const [scrollHeld, setScrollHeld] = useState(false);
  const scrollHeldRef = useRef(false);
  const hasScrolledOnce = useRef(false);
  useEffect(() => {
    const id = scrollY.addListener(({ value }) => {
      lyricsScrollRef.current?.scrollTo({ y: Math.max(0, value), animated: false });
    });
    return () => { scrollY.removeListener(id); scrollAnimation.current?.stop(); };
  }, [scrollY]);
  const trackKey = `${track.id}::${track.title}::${track.artist}`;
  const trackRef = useRef(track);
  trackRef.current = track;
  const loadedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const sameSong = loadedKeyRef.current === trackKey;
    if (!sameSong) {
      setOverlayLyrics({ status: "loading" });
      lyricLineOffsets.current = [];
      hasScrolledOnce.current = false;
      scrollHeldRef.current = false;
      setScrollHeld(false);
    }
    getLyrics(trackRef.current, lyricsProvider).then((result) => {
      if (cancelled) return;
      loadedKeyRef.current = trackKey;
      setOverlayLyrics((prev) => sameSong ? preferSyncedLyrics(prev, result) : result);
    }).catch(() => { if (!cancelled && !sameSong) setOverlayLyrics({ status: "error" }); });
    return () => { cancelled = true; };
  }, [trackKey, lyricsProvider]);
  const prevActiveRef = useRef(-1);
  const activeLyricIndex = useMemo(() => {
    if (overlayLyrics.status !== "available") { prevActiveRef.current = -1; return -1; }
    const active = stableActiveLyricIndex(overlayLyrics.lines, playbackPosition, prevActiveRef.current);
    prevActiveRef.current = active;
    return active;
  }, [overlayLyrics, playbackPosition]);
  const overlaySynced = overlayLyrics.status === "available" && overlayLyrics.lines.some((line) => line.time !== null);
  const scrollToActiveLine = useCallback(() => {
    const top = lyricLineOffsets.current[activeLyricIndex];
    if (top === undefined) return;
    scrollAnimation.current?.stop();
    scrollY.setValue(Math.max(0, top - 140));
  }, [activeLyricIndex, scrollY]);
  const onLayoutLine = useCallback((index: number, y: number) => { lyricLineOffsets.current[index] = y; }, []);
  const onPressLine = useCallback((index: number) => {
    if (overlayLyrics.status !== "available") return;
    const time = overlayLyrics.lines[index]?.time;
    if (time !== null && time !== undefined) void onSeek(time);
  }, [overlayLyrics, onSeek]);
  const onLongPressLine = useCallback(() => router.navigate("/lyrics"), []);
  useEffect(() => {
    if (activeLyricIndex < 0) return;
    if (scrollHeldRef.current) return;
    const top = lyricLineOffsets.current[activeLyricIndex];
    if (top === undefined) return;
    const target = Math.max(0, top - 140);
    scrollAnimation.current?.stop();
    if (!hasScrolledOnce.current || motionOff) {
      // First positioning (or reduced motion): land directly, no glide
      // from the top of the song.
      hasScrolledOnce.current = true;
      scrollY.setValue(target);
      return;
    }
    scrollAnimation.current = Animated.spring(scrollY, {
      toValue: target,
      damping: motionStyle === "subtle" ? 30 : 24,
      stiffness: motionStyle === "subtle" ? 110 : 140,
      mass: 1,
      useNativeDriver: false
    });
    scrollAnimation.current.start();
  }, [activeLyricIndex, motionOff, motionStyle, scrollY]);
  return (
    <View style={styles.lyricsOverlay}>
      <View style={styles.lyricsHeader}>
        <Artwork uri={track.artwork} size={58} radius={8} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={styles.lyricsHeaderTitle}>{track.title}</Text>
          <Text numberOfLines={1} style={styles.lyricsHeaderArtist}>{track.artist}</Text>
          <AudioQualityBadge compact />
        </View>
        <Pressable style={styles.like} onPress={onToggleLike} accessibilityRole="button" accessibilityLabel={liked ? "Remove from favourites" : "Add to favourites"}>
          <Ionicons name={liked ? "star" : "star-outline"} size={23} color={liked ? colors.accent : "#FFFFFF"} />
        </Pressable>
        <Pressable style={styles.like} onPress={onMenu} accessibilityRole="button" accessibilityLabel="More options">
          <Ionicons name="ellipsis-vertical" size={22} color="#FFFFFF" />
        </Pressable>
      </View>
      {overlayLyrics.status === "available" && !overlaySynced ? (
        <Text style={styles.lyricsPlainLabel}>Plain lyrics · not synced</Text>
      ) : null}
      {overlayLyrics.status === "available" ? (
        <View style={{ flex: 1, minHeight: 0 }}>
        <ScrollView ref={lyricsScrollRef} removeClippedSubviews={false} style={styles.lyricsScroll} showsVerticalScrollIndicator={false} contentContainerStyle={styles.lyricsContent}
          onScrollBeginDrag={() => {
            // User grabbed the list: stop the spring and hold auto-scroll
            // until they ask to return, so it never fights their finger.
            scrollAnimation.current?.stop();
            if (overlaySynced) { scrollHeldRef.current = true; setScrollHeld(true); }
          }}>
          {overlayLyrics.lines.map((line, index) => (
            <LyricLine key={index} styles={styles} index={index} text={line.text}
              words={index === activeLyricIndex ? line.words : undefined}
              playbackPosition={index === activeLyricIndex ? playbackPosition : undefined}
              distance={activeLyricIndex < 0 ? 3 : Math.abs(index - activeLyricIndex)}
              plain={!overlaySynced}
              motionOff={motionOff}
              onLayoutLine={onLayoutLine}
              onPressLine={onPressLine}
              onLongPressLine={onLongPressLine} />
          ))}
        </ScrollView>
        {scrollHeld && overlaySynced ? (
          <Pressable onPress={() => { scrollHeldRef.current = false; setScrollHeld(false); scrollToActiveLine(); }} style={styles.lyricsReturnPill} accessibilityRole="button" accessibilityLabel="Back to current line">
            <Ionicons name="locate-outline" size={15} color="#FFFFFF" />
            <Text style={styles.lyricsReturnText}>Back to current line</Text>
          </Pressable>
        ) : null}
        </View>
      ) : (
        <View style={styles.lyricsState}>
          <Text style={styles.lyricsStateText}>{overlayLyrics.status === "loading" ? "Loading lyrics…" : "Lyrics unavailable for this track."}</Text>
          <Pressable onPress={() => router.navigate("/lyrics")} accessibilityRole="button" accessibilityLabel="Open lyrics screen"><Text style={styles.videoSwitchText}>Open lyrics</Text></Pressable>
        </View>
      )}
    </View>
  );
});

/** BitGlass lyric preview: isolated so position ticks re-render only this row. */
const LyricPreview = memo(function LyricPreview({ styles, colors, track, lyricsProvider, onOpen }: {
  styles: NowPlayingStyles; colors: ThemePalette; track: MusicTrack;
  lyricsProvider: LyricsProviderPreference; onOpen: () => void;
}) {
  const playbackPosition = useLyricsPosition();
  const [lyrics, setLyrics] = useState<LyricsState>({ status: "unconfigured" });
  useEffect(() => {
    let cancelled = false;
    getLyrics(track, lyricsProvider).then((r) => { if (!cancelled) setLyrics(r); }).catch(() => { if (!cancelled) setLyrics({ status: "error" }); });
    return () => { cancelled = true; };
  }, [track, lyricsProvider]);
  if (lyrics.status !== "available" || !lyrics.lines.length) return null;
  let active = 0;
  lyrics.lines.forEach((line, i) => { if (line.time !== null && line.time <= playbackPosition) active = i; });
  const current = lyrics.lines[active]; const next = lyrics.lines[active + 1];
  if (!current?.text) return null;
  return (
    <Pressable onPress={onOpen} style={styles.lyricPreview} accessibilityRole="button" accessibilityLabel="Open lyrics">
      <Ionicons name="musical-note" size={16} color={colors.accent} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.lyricPreviewCurrent}>{current.text}</Text>
        {next?.text ? <Text numberOfLines={1} style={styles.lyricPreviewNext}>{next.text}</Text> : null}
      </View>
      <Ionicons name="chevron-forward" size={16} color="rgba(255,255,255,0.75)" />
    </Pressable>
  );
});

export default function NowPlayingScreen() {
  // Now Playing keeps a consistent dark, artwork-first identity in both app
  // themes, following the active theme module's dark palette.
  const { darkPalette: colors, surfaceStyle, themeModule } = useTheme();
  const isDark = true;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const track = usePlayerStore((s) => s.displayTrack ?? s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  // No playbackPosition/playbackDuration subscription here: position ticks
  // (~4/sec) are consumed only by ProgressSection (and LyricsOverlay while
  // open), so they cannot re-render this whole screen. One-off reads below
  // use usePlayerStore.getState() instead.
  const playbackError = usePlayerStore((s) => s.playbackError);
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const sleepTimerMinutes = usePlayerStore((s) => s.sleepTimerMinutes);
  const sleepTimerEndsAt = usePlayerStore((s) => s.sleepTimerEndsAt);
  const sleepRemaining = sleepTimerRemainingMinutes(sleepTimerEndsAt);
  const isShuffled = usePlayerStore((s) => s.isShuffled);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const queue = usePlayerStore((s) => s.queue);
  const progressBarStyle = usePreferencesStore((s) => s.progressBarStyle);
  const lyricsEnabled = usePreferencesStore((s) => s.lyricsEnabled);
  const musicVideoEnabled = usePreferencesStore((s) => s.musicVideoEnabled);
  const playerStyle = usePreferencesStore((s) => s.playerStyle);
  const artworkSize = playerStyleForLayout(playerStyle, windowWidth, windowHeight);
  // Apple Music layout: artwork bleeds edge to edge across the top ~58% of
  // the screen and melts into the background. Compact keeps a shorter hero;
  // vinyl keeps its circular record inside the same hero area.
  const heroHeight = Math.round(Math.min(
    windowHeight * (playerStyle === "compact" ? 0.42 : playerStyle === "poster" ? 0.66 : 0.58),
    windowWidth * (playerStyle === "poster" ? 1.35 : 1.18)
  ));
  // Short screens: the hero must shrink instead of pushing transport and
  // volume off the bottom (fixed 320pt minimum + fixed stack clipped).
  const shortScreen = windowHeight < 700;
  const heroMinHeight = shortScreen ? Math.max(110, Math.round(windowHeight * 0.20)) : Math.min(heroHeight, 320);
  const narrowScreen = windowWidth < 360;
  const setPlayerStyle = usePreferencesStore((s) => s.setPlayerStyle);
  const styles = useMemo(() => createStyles(colors, isDark, surfaceStyle, artworkSize), [colors, isDark, surfaceStyle, artworkSize]);
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const animationIntensity = usePreferencesStore((s) => s.animationIntensity);
  const liked = useLibraryStore((s) => (track ? isLikedId(s.likedTracks, track.id) : false));
  const toggleLike = useLibraryStore((s) => s.toggleLike);
  const handleToggleLike = () => {
    if (track && toggleLike(track) === "full") {
      Alert.alert("Liked Songs is full", "You have 2,000 liked songs, the most LumaMusic stores. Unlike a song to make room — nothing was removed.");
    }
  };
  const { togglePlayback, playNext, playPrevious, toggleShuffle, cycleRepeat, seekTo, setPlaybackRate, setVolume, setSleepTimer } = useAudioEngine();
  const isLocalPlayback = track?.source === "local";
  // Keyed by URI: a failed artwork must not hide the next track's artwork
  // for the frame(s) before an effect could reset a bare boolean.
  const [failedArtworkUri, setFailedArtworkUri] = useState<string | null>(null);
  // Hero fallback: if the 1200px upgrade 404s (e.g. no maxresdefault),
  // retry the stored URL before showing the placeholder.
  const [heroFallbackUri, setHeroFallbackUri] = useState<string | null>(null);
  const [stylePickerVisible, setStylePickerVisible] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const [sleepTimerVisible, setSleepTimerVisible] = useState(false);
  const [previousArtwork, setPreviousArtwork] = useState<string | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoMatchTrackId, setVideoMatchTrackId] = useState<string | null>(null);
  const [videoMode, setVideoMode] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const lyricsProvider = usePreferencesStore((s) => s.lyricsProvider);
  const lyricPreview = themeModule.lyricPreview && lyricsEnabled;
  const [videoBuffering, setVideoBuffering] = useState(false);
  const [videoAutoplayBlocked, setVideoAutoplayBlocked] = useState(false);
  const videoPlayerRef = useRef<YouTubeMusicVideoPlayerHandle>(null);
  const videoStartPositionRef = useRef(0);
  // Captured when entering video mode; play/pause after that is sent to the
  // video player as commands, never by re-rendering it with a new autoPlay
  // (which rebuilt its HTML and reloaded the iframe).
  const videoInitialAutoPlayRef = useRef(false);
  const videoPositionRef = useRef(0);
  const videoDurationRef = useRef(0);
  const lastDriftCorrectionRef = useRef(0);
  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  const previousTrackArtwork = useRef<string | null>(null);
  const artworkCrossfade = useRef(new Animated.Value(1)).current;
  const artworkEntranceY = useRef(new Animated.Value(0)).current;
  const artworkEntranceScale = useRef(new Animated.Value(1)).current;
  const artworkPlayScale = useRef(new Animated.Value(1)).current;
  const { artworkScale: artworkAmbientScale, artworkFloat } = useNowPlayingArtworkMotion(isPlaying && !videoMode, motionStyle, animationIntensity);
  // Entrance (float down from the top), the gentle idle float, and the
  // Apple Music-style play/pause scale are separate values so they can
  // compose without fighting over a single transform.
  const artworkTranslateY = useMemo(() => Animated.add(artworkEntranceY, artworkFloat), [artworkEntranceY, artworkFloat]);
  const artworkTransformScale = useMemo(
    () => Animated.multiply(Animated.multiply(artworkEntranceScale, artworkPlayScale), artworkAmbientScale),
    [artworkEntranceScale, artworkPlayScale, artworkAmbientScale]
  );
  const vinylRotation = useRef(new Animated.Value(0)).current;
  const vinylRotate = vinylRotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  useEffect(() => {
    vinylRotation.stopAnimation();
    if (playerStyle !== "vinyl" || !isPlaying || motionStyle === "off") return;
    const spin = Animated.loop(Animated.timing(vinylRotation, {
      toValue: 1,
      duration: motionStyle === "subtle" ? 40_000 : 24_000,
      easing: Easing.linear,
      useNativeDriver: true
    }));
    spin.start();
    return () => spin.stop();
  }, [playerStyle, isPlaying, motionStyle, vinylRotation]);
  useEffect(() => {
    // Apple Music signature: artwork sits slightly smaller while paused and
    // springs up to full size when playback starts.
    const target = videoMode || isPlaying ? 1 : 0.92;
    artworkPlayScale.stopAnimation();
    if (motionStyle === "off") {
      artworkPlayScale.setValue(target);
      return;
    }
    const animation = Animated.spring(artworkPlayScale, {
      toValue: target,
      speed: 2.2,
      bounciness: 3,
      useNativeDriver: true
    });
    animation.start();
    return () => animation.stop();
  }, [isPlaying, videoMode, motionStyle, artworkPlayScale]);
  useEffect(() => {
    const outgoingArtwork = previousTrackArtwork.current;
    previousTrackArtwork.current = track?.artwork ?? null;
    if (!track?.artwork) {
      setPreviousArtwork(null);
      return;
    }
    if (motionStyle === "off") {
      setPreviousArtwork(null);
      artworkCrossfade.stopAnimation();
      artworkEntranceY.stopAnimation();
      artworkEntranceScale.stopAnimation();
      artworkCrossfade.setValue(1);
      artworkEntranceY.setValue(0);
      artworkEntranceScale.setValue(1);
      return;
    }
    setPreviousArtwork(outgoingArtwork && outgoingArtwork !== track.artwork ? outgoingArtwork : null);
    artworkCrossfade.stopAnimation();
    artworkEntranceY.stopAnimation();
    artworkEntranceScale.stopAnimation();
    // The artwork floats down from the top of the screen and settles into
    // place. Only transforms animate, so layout never reflows and the
    // controls below never jump.
    artworkCrossfade.setValue(0);
    artworkEntranceY.setValue(motionStyle === "subtle" ? -20 : -40);
    artworkEntranceScale.setValue(0.96);
    Animated.parallel([
      Animated.timing(artworkCrossfade, {
        toValue: 1,
        duration: motionStyle === "subtle" ? 260 : 480,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true
      }),
      Animated.spring(artworkEntranceY, {
        toValue: 0,
        speed: motionStyle === "subtle" ? 2.4 : 1.8,
        bounciness: motionStyle === "subtle" ? 0 : 2.5,
        useNativeDriver: true
      }),
      Animated.timing(artworkEntranceScale, {
        toValue: 1,
        duration: motionStyle === "subtle" ? 300 : 560,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true
      })
    ]).start(({ finished }) => {
      if (finished) setPreviousArtwork(null);
    });
  }, [track?.id, track?.artwork, motionStyle, artworkCrossfade, artworkEntranceY, artworkEntranceScale]);
  useEffect(() => {
    let cancelled = false;
    videoPlayerRef.current?.pause();
    setVideoMode(false);
    videoPositionRef.current = 0;
    videoDurationRef.current = 0;
    setVideoBuffering(false);
    setVideoAutoplayBlocked(false);
    setVideoId(null);
    setVideoMatchTrackId(null);
    if (track?.source !== "youtube_music") return () => { cancelled = true; };
    void findMatchingYouTubeMusicVideo(track).then((match) => {
      if (!cancelled) {
        const valid = isValidYouTubeVideoId(match) ? match : null;
        setVideoId(valid);
        setVideoMatchTrackId(valid ? track.id : null);
      }
    }).catch(() => {
      if (!cancelled) { setVideoId(null); setVideoMatchTrackId(null); }
    });
    return () => { cancelled = true; };
  }, [track?.id, track?.source, track?.title, track?.artist]);
  // Song audio is always the source of truth for position, duration and
  // lyrics. The music video is a muted visual synced to the audio, so a
  // video intro/offset can never pull lyrics out of sync.
  const displayIsPlaying = isPlaying;
  const displayIsBuffering = isBuffering || (videoMode && videoBuffering);
  const handleSeek = useCallback((seconds: number) => {
    if (!Number.isFinite(seconds)) return Promise.resolve();
    const target = Math.max(0, seconds);
    if (videoMode) videoPlayerRef.current?.seekTo(target);
    return seekTo(target);
  }, [videoMode, seekTo]);
  const handlePlaybackToggle = useCallback(() => {
    setVideoAutoplayBlocked(false);
    togglePlayback();
  }, [togglePlayback]);
  // Keep the muted video's play state glued to the audio's.
  useEffect(() => {
    if (!videoMode) return;
    if (isPlaying) videoPlayerRef.current?.play();
    else videoPlayerRef.current?.pause();
  }, [videoMode, isPlaying]);
  const switchToVideo = useCallback(() => {
    if (!hasMusicVideo(videoId, videoMatchTrackId, track)) return;
    const currentPosition = usePlayerStore.getState().playbackPosition;
    videoStartPositionRef.current = Number.isFinite(currentPosition) ? Math.max(0, currentPosition) : 0;
    videoInitialAutoPlayRef.current = isPlayingRef.current;
    videoPositionRef.current = videoStartPositionRef.current;
    videoDurationRef.current = 0;
    setVideoBuffering(true);
    setVideoAutoplayBlocked(false);
    // Audio keeps playing untouched; only the visual changes.
    setVideoMode(true);
  }, [videoId, track, videoMatchTrackId]);
  const exitVideoMode = useCallback(() => {
    videoPlayerRef.current?.pause();
    setVideoMode(false);
    setVideoBuffering(false);
    setVideoAutoplayBlocked(false);
  }, []);
  const switchToAudio = exitVideoMode;
  // Audio source error while the muted video is showing: fall back to the
  // artwork/audio view instead of stranding the user on a buffering video
  // at 0:00 with "Source error".
  useEffect(() => {
    if (playbackError && videoMode) exitVideoMode();
  }, [playbackError, videoMode, exitVideoMode]);
  const handleVideoReady = useCallback(() => setVideoBuffering(false), []);
  const handleVideoAutoplayBlocked = useCallback(() => {
    setVideoAutoplayBlocked(true);
    setVideoBuffering(false);
  }, []);
  const handleVideoProgress = useCallback((position: number, videoLength: number) => {
    if (!Number.isFinite(position)) return;
    videoPositionRef.current = Math.max(0, position);
    if (Number.isFinite(videoLength) && videoLength > 0) videoDurationRef.current = videoLength;
    // Drift correction only, throttled, and never via setState: re-rendering
    // the whole blurred screen twice a second was a jank/memory hazard.
    const audioPosition = usePlayerStore.getState().playbackPosition;
    const now = Date.now();
    if (
      isPlayingRef.current &&
      Math.abs(videoPositionRef.current - audioPosition) > 2.5 &&
      now - lastDriftCorrectionRef.current > 4000
    ) {
      lastDriftCorrectionRef.current = now;
      if (videoDurationRef.current > 0 && audioPosition >= videoDurationRef.current) {
        videoPlayerRef.current?.pause();
      } else {
        videoPlayerRef.current?.seekTo(Math.max(0, audioPosition));
      }
    }
  }, []);
  const handleVideoStateChange = useCallback((state: number) => {
    setVideoBuffering(state === 3);
    // Video ended (shorter than the song): back to artwork, audio continues.
    if (state === 0) exitVideoMode();
    // Leaving/returning to the app pauses the WebView iframe while song
    // audio keeps playing; auto-resume synced to the audio position
    // instead of stranding a paused video needing a manual replay tap.
    if (state === 2 && isPlayingRef.current) {
      const audioPosition = usePlayerStore.getState().playbackPosition;
      videoPlayerRef.current?.seekTo(Math.max(0, audioPosition));
      videoPlayerRef.current?.play();
    }
  }, [exitVideoMode]);
  useEffect(() => {
    if (!videoMode) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" || !isPlayingRef.current) return;
      const audioPosition = usePlayerStore.getState().playbackPosition;
      videoPlayerRef.current?.seekTo(Math.max(0, audioPosition));
      videoPlayerRef.current?.play();
      setVideoAutoplayBlocked(false);
    });
    return () => subscription.remove();
  }, [videoMode]);
  const handleNextTrack = useCallback(() => {
    exitVideoMode();
    void playNext();
  }, [exitVideoMode, playNext]);
  const handlePreviousTrack = useCallback(() => {
    exitVideoMode();
    void playPrevious();
  }, [exitVideoMode, playPrevious]);
  const handleVideoError = useCallback((code: number) => {
    // Audio never stopped, so recovery is just leaving video mode.
    exitVideoMode();
    setVideoId(null);
    setVideoMatchTrackId(null);
    Alert.alert("Music video unavailable", "YouTube could not play this video (error " + code + "). Audio keeps playing.");
  }, [exitVideoMode]);
  // Mochy-inspired player gestures: swipe the artwork to change tracks and
  // swipe down to dismiss. Keep taps and the transport controls untouched.
  // Volume lives in the player store (applied on every route); the slider
  // reads it back so reopening Now Playing shows the real volume instead
  // of resetting to 100%.
  const volume = usePlayerStore((s) => s.volume);
  const volumeWidth = useRef(1);
  const volumeResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => { const v = Math.max(0, Math.min(1, event.nativeEvent.locationX / volumeWidth.current)); setVolume(v); },
    onPanResponderMove: (event) => { const v = Math.max(0, Math.min(1, event.nativeEvent.locationX / volumeWidth.current)); setVolume(v); }
  }), [setVolume]);
  const artworkGesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) =>
      Math.abs(gesture.dx) > 22 || (gesture.dy > 24 && Math.abs(gesture.dy) > Math.abs(gesture.dx)),
    onPanResponderRelease: (_event, gesture) => {
      if (gesture.dx <= -58 && Math.abs(gesture.dx) > Math.abs(gesture.dy)) {
        void playNext();
      } else if (gesture.dx >= 58 && Math.abs(gesture.dx) > Math.abs(gesture.dy)) {
        void playPrevious();
      } else if (gesture.dy >= 82 && gesture.dy > Math.abs(gesture.dx)) {
        goBackOr("/(tabs)");
      }
    }
  }), [playNext, playPrevious]);

  if (!track) {
    return <SafeAreaView style={styles.safe}><View style={{ paddingHorizontal: 20 }}><BackButton label="Back" fallback="/(tabs)" /></View><Text style={styles.empty}>Choose a track to start listening.</Text></SafeAreaView>;
  }

  const artworkFailed = Boolean(track.artwork && failedArtworkUri === track.artwork);
  const heroArtworkUri = track.artwork
    ? (heroFallbackUri === track.artwork ? track.artwork : bestArtworkUrl(track.artwork))
    : track.artwork;
  const onHeroArtworkError = () => {
    if (track.artwork && heroFallbackUri !== track.artwork && bestArtworkUrl(track.artwork) !== track.artwork) {
      setHeroFallbackUri(track.artwork);
    } else setFailedArtworkUri(track.artwork ?? null);
  };
  const cycleSpeed = () => {
    const speeds = [0.75, 1, 1.25, 1.5, 2];
    const index = speeds.indexOf(playbackRate);
    setPlaybackRate(speeds[(index + 1) % speeds.length]);
  };
  const chooseSleepTimer = () => setSleepTimerVisible(true);
  const applySleepTimer = (minutes: number | null) => { setSleepTimer(minutes); setSleepTimerVisible(false); };
  const sleepTimerOptions = [{ minutes: 15, label: "15 minutes" }, { minutes: 30, label: "30 minutes" }, { minutes: 45, label: "45 minutes" }, { minutes: 60, label: "1 hour" }, { minutes: -1, label: "End of this track" }];

  return (
    <SafeAreaView style={styles.safe} edges={["bottom"]}>
      {/* Single blurred artwork wash anchored to the physical top edge.
          One layer at blurRadius 20 (was two stacked layers at 80): the
          sharp hero artwork still crossfades above it, and a full-screen
          80-radius blur is one of the most expensive things on this screen.
          No opacity animation here, so the wash never dips to black. */}
      {!videoMode && track.artwork && !artworkFailed ? <Image source={{ uri: artworkUrlForSize(track.artwork, 384) }} resizeMode="cover" blurRadius={20} style={styles.ambientArtwork} /> : null}
      {/* One continuous gradient over the blurred artwork. The old stacked
          opacity bands showed visible horizontal seams (banding). */}
      <LinearGradient pointerEvents="none" colors={["rgba(0,0,0,0.10)", "rgba(0,0,0,0.32)", "rgba(0,0,0,0.62)", "rgba(0,0,0,0.86)"]} locations={[0, 0.42, 0.72, 1]} style={styles.ambientScrim} />
      <View style={[styles.content, { paddingTop: insets.top, paddingHorizontal: narrowScreen ? 20 : 28 }]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Close player">
          <Ionicons name="chevron-down" size={26} color="rgba(255,255,255,0.75)" />
        </Pressable>
        <View pointerEvents="none" style={styles.grabber} />
        <Pressable onPress={() => setMenuVisible(true)} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="More options">
          <Ionicons name="ellipsis-horizontal" size={24} color={sleepTimerMinutes !== null ? colors.accent : "rgba(255,255,255,0.85)"} />
        </Pressable>
      </View>
      <View style={styles.main}>
        {showLyrics ? (
          <LyricsOverlay
            styles={styles}
            colors={colors}
            track={track}
            liked={liked}
            artworkFailed={artworkFailed}
            lyricsProvider={lyricsProvider}
            onToggleLike={handleToggleLike}
            onMenu={() => setMenuVisible(true)}
            onSeek={seekTo}
          />
        ) : (<>
        <View style={[styles.hero, { minHeight: heroMinHeight, marginHorizontal: -28, marginTop: videoMode ? 8 : -(insets.top + 54) }]}>
          <Animated.View {...(!videoMode ? artworkGesture.panHandlers : {})} accessibilityRole={videoMode ? undefined : "image"} accessibilityLabel={videoMode ? `${track.title} music video` : `${track.title} artwork. Swipe left or right to change tracks, swipe down to close, or hold to change player style.`} style={StyleSheet.absoluteFill}>
          {musicVideoEnabled && videoMode && hasMusicVideo(videoId, videoMatchTrackId, track) && videoId ? (
            <YouTubeMusicVideoPlayer ref={videoPlayerRef} videoId={videoId} startAt={videoStartPositionRef.current} autoPlay={videoInitialAutoPlayRef.current} onReady={handleVideoReady} onProgress={handleVideoProgress} onStateChange={handleVideoStateChange} onError={handleVideoError} onAutoplayBlocked={handleVideoAutoplayBlocked} />
          ) : playerStyle === "vinyl" ? (
            <Pressable onLongPress={() => setStylePickerVisible(true)} delayLongPress={420} style={[styles.vinylWrap, { width: artworkSize, height: artworkSize, marginTop: insets.top + 70 }]}>
              <Animated.View style={[styles.artFrame, { borderRadius: 999, transform: [{ rotate: vinylRotate }] }]}>
                {track.artwork && !artworkFailed ? <Animated.Image source={{ uri: heroArtworkUri }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, { opacity: artworkCrossfade }]} onError={onHeroArtworkError} /> : <View style={styles.artworkFallback}><Ionicons name="musical-notes" size={56} color={colors.accent} /></View>}
                <View pointerEvents="none" style={styles.vinylGrooves}><View style={styles.vinylGrooveOuter} /><View style={styles.vinylGrooveInner} /><View style={styles.vinylSpindle} /></View>
              </Animated.View>
            </Pressable>
          ) : (
            <Pressable onLongPress={() => setStylePickerVisible(true)} delayLongPress={420} style={
              playerStyle === "poster"
                ? { position: "absolute", left: 18, right: 18, top: insets.top + 64, bottom: 28, borderRadius: 20, overflow: "hidden", borderWidth: 1, borderColor: "rgba(255,255,255,0.28)" }
                : playerStyle === "compact"
                  ? { position: "absolute", alignSelf: "center", width: artworkSize, height: artworkSize, top: insets.top + 70, borderRadius: 16, overflow: "hidden" }
                  : StyleSheet.absoluteFill
            }>
              {previousArtwork ? <Image source={{ uri: bestArtworkUrl(previousArtwork) }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, StyleSheet.absoluteFill]} /> : null}
              {track.artwork && !artworkFailed ? <Animated.Image source={{ uri: heroArtworkUri }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, StyleSheet.absoluteFill, { opacity: artworkCrossfade }]} onError={onHeroArtworkError} /> : <View style={styles.artworkFallback}><Ionicons name="musical-notes" size={56} color={colors.accent} /></View>}
            </Pressable>
          )}
          </Animated.View>
          {/* The melt into the controls is the bleed-shadow gradient after
              the hero (below), not a gradient clipped inside the hero:
              clipping it here ended the darkening exactly at the hero's
              bottom edge, which showed as a hard horizontal cut across
              the progress bar. */}
          <LinearGradient pointerEvents="none" colors={["rgba(0,0,0,0.35)", "rgba(0,0,0,0)"]} locations={[0, 0.22]} style={StyleSheet.absoluteFill} />
        </View>
        {/* Bleed shadow: one continuous gradient starting 240pt above the
            hero's bottom edge and extending ~300pt below it, shadowing the
            title, progress and transport controls, then fading back out
            over the ambient wash. Alpha is continuous across the hero edge
            (~0.70), so the sharp-artwork/blurred-ambient transition is
            masked and there is no hard cut at the controls. Negative
            margins make its net layout height zero, so nothing below moves;
            title/progress/controls carry zIndex 2 and render above it. */}
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.30)", "rgba(0,0,0,0.58)", "rgba(0,0,0,0.70)", "rgba(0,0,0,0.76)", "rgba(0,0,0,0.42)", "rgba(0,0,0,0)"]}
          locations={[0, 0.20, 0.337, 0.444, 0.70, 0.88, 1]}
          style={styles.bleedShadow}
        />
        <View style={[styles.trackInfo, videoMode && { marginTop: 14 }]}>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={styles.trackTitle}>{track.title}</Text>
            <Text numberOfLines={1} style={styles.artist}>{track.artist}</Text>
            <AudioQualityBadge />
          </View>
          <Pressable style={styles.like} onPress={handleToggleLike} accessibilityRole="button" accessibilityLabel={liked ? "Remove from favourites" : "Add to favourites"}>
            <Ionicons name={liked ? "star" : "star-outline"} size={25} color={liked ? colors.accent : "rgba(255,255,255,0.9)"} />
          </Pressable>
          <Pressable style={styles.like} onPress={() => setMenuVisible(true)} accessibilityRole="button" accessibilityLabel="More options">
            <Ionicons name="ellipsis-horizontal" size={24} color="rgba(255,255,255,0.9)" />
          </Pressable>
        </View>
        {lyricPreview && !showLyrics ? <LyricPreview styles={styles} colors={colors} track={track} lyricsProvider={lyricsProvider} onOpen={() => setShowLyrics(true)} /> : null}
        {musicVideoEnabled && videoMode ? (
          <Pressable style={styles.videoSwitchButton} onPress={switchToAudio} accessibilityRole="button" accessibilityLabel="Switch to audio"><Ionicons name="musical-notes" size={14} color={colors.accent} /><Text style={styles.videoSwitchText}>Switch to Audio</Text></Pressable>
        ) : musicVideoEnabled && hasMusicVideo(videoId, videoMatchTrackId, track) && windowWidth >= 244 ? (
          <Pressable style={styles.videoSwitchButton} onPress={switchToVideo} accessibilityRole="button" accessibilityLabel="Switch to music video"><Ionicons name="videocam-outline" size={14} color={colors.accent} /><Text style={styles.videoSwitchText}>Switch to Music Video</Text></Pressable>
        ) : null}
        </>)}
        <ProgressSection
          styles={styles}
          colors={colors}
          progressBarStyle={progressBarStyle}
          trackDurationMs={track.durationMs}
          onSeek={handleSeek}
        />
        {displayIsBuffering ? <Text style={styles.status}>{videoMode ? "Buffering…" : "Buffering audio…"}</Text> : videoMode && videoAutoplayBlocked ? <Text style={styles.status}>Tap play to start the video</Text> : null}
        {playbackError ? <Text style={styles.error}>{playbackError}</Text> : null}
        <View style={[styles.controls, shortScreen && { marginTop: 4, minHeight: 56 }, narrowScreen && { gap: 28 }]}>
          <Pressable style={styles.skipButton} onPress={handlePreviousTrack} accessibilityRole="button" accessibilityLabel="Previous track"><Ionicons name="play-back" size={38} color={colors.text} /></Pressable>
          <Pressable style={styles.play} onPress={handlePlaybackToggle} accessibilityRole="button" accessibilityLabel={displayIsPlaying ? "Pause playback" : "Start playback"}><Ionicons name={displayIsPlaying ? "pause" : "play"} size={52} color={colors.text} /></Pressable>
          <Pressable style={styles.skipButton} onPress={handleNextTrack} accessibilityRole="button" accessibilityLabel="Next track"><Ionicons name="play-forward" size={38} color={colors.text} /></Pressable>
        </View>
        <View style={[styles.volumeRow, shortScreen && { marginTop: 6 }]}>
          <Ionicons name="volume-low" size={16} color="rgba(255,255,255,0.75)" />
          <View style={styles.volumeHit} onLayout={(event) => { volumeWidth.current = Math.max(1, event.nativeEvent.layout.width); }} {...volumeResponder.panHandlers} accessibilityRole="adjustable" accessibilityLabel="Volume" accessibilityValue={{ min: 0, max: 100, now: Math.round(volume * 100) }} accessibilityActions={[{ name: "increment", label: "Volume up" }, { name: "decrement", label: "Volume down" }]} onAccessibilityAction={(event) => { const delta = event.nativeEvent.actionName === "increment" ? 0.1 : event.nativeEvent.actionName === "decrement" ? -0.1 : 0; if (delta !== 0) { const v = Math.max(0, Math.min(1, Math.round((volume + delta) * 100) / 100)); setVolume(v); } }}>
            <View style={styles.volumeTrack}><View style={[styles.volumeFill, { width: `${volume * 100}%` }]} /></View>
          </View>
          <Ionicons name="volume-high" size={18} color="rgba(255,255,255,0.75)" />
        </View>
      </View>
      <View style={[styles.bottomGlass, shortScreen && { height: 48, marginTop: 4 }]}>
        {lyricsEnabled ? <Pressable onPress={() => setShowLyrics((value) => !value)} accessibilityRole="button" accessibilityLabel={showLyrics ? "Hide lyrics" : "Show lyrics"} accessibilityState={{ selected: showLyrics }} style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <LyricsQuoteIcon active={showLyrics} />
        </Pressable> : <View style={styles.bottomPillAction} />}
        <Pressable onPress={() => router.navigate("/audio-settings")} accessibilityRole="button" accessibilityLabel="Audio settings" style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <Ionicons name="radio-outline" size={25} color="rgba(255,255,255,0.75)" />
        </Pressable>
        <Pressable onPress={() => router.navigate("/queue")} accessibilityRole="button" accessibilityLabel="Queue" style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <View>
            <Ionicons name="list" size={24} color="rgba(255,255,255,0.75)" />
            {repeatMode !== "off" ? <View style={styles.repeatBadge}><Ionicons name="repeat" size={11} color="#FFFFFF" /></View> : null}
          </View>
        </Pressable>
      </View>
      </View>
      <Modal visible={menuVisible} transparent animationType="slide" onRequestClose={() => setMenuVisible(false)}>
        <Pressable style={styles.stylePickerBackdrop} onPress={() => setMenuVisible(false)}>
          <Pressable style={styles.stylePickerSheet} onPress={() => undefined}>
            <View style={styles.stylePickerHandle} />
            <Text style={styles.stylePickerTitle} numberOfLines={1}>{track.title}</Text>
            <Text style={styles.stylePickerSubtitle}>{track.artist}{streamQuality && streamQuality.label !== "Unknown" ? " · " + streamQuality.label + (streamQuality.bitrateKbps ? " " + streamQuality.bitrateKbps + " kbps" : "") : ""}</Text>
            {streamQuality?.note ? <Text style={styles.stylePickerSubtitle}>{streamQuality.note}</Text> : null}
            <ScrollView style={{ flexGrow: 0 }} showsVerticalScrollIndicator={false}>
            {([
              { icon: "shuffle", label: "Shuffle", value: isShuffled ? "On" : "Off", active: isShuffled, action: () => toggleShuffle() },
              { icon: "repeat", label: "Repeat", value: repeatMode === "off" ? "Off" : repeatMode === "one" ? "One" : "All", active: repeatMode !== "off", action: () => cycleRepeat() },
              { icon: "speedometer-outline", label: "Playback speed", value: playbackRate + "×", active: playbackRate !== 1, action: () => cycleSpeed() },
              { icon: "moon-outline", label: "Sleep timer", value: sleepTimerMinutes === null ? "Off" : sleepTimerMinutes === -1 ? "End of track" : (sleepRemaining ?? sleepTimerMinutes) + " min left", active: sleepTimerMinutes !== null, action: () => { setMenuVisible(false); chooseSleepTimer(); } },
              { icon: "share-social-outline", label: "Share", value: "", active: false, action: () => { setMenuVisible(false); void Share.share({ message: track.title + " by " + track.artist + " · " + (track.permalink ?? track.youtubeUrl ?? "LumaMusic") }).catch(() => undefined); } },
              ...(lyricsEnabled ? [{ icon: "text" as const, label: "Lyrics appearance", value: "", active: false, action: () => { setMenuVisible(false); router.navigate("/lyrics"); } }] : []),
              { icon: "options-outline", label: "Audio settings", value: "", active: false, action: () => { setMenuVisible(false); router.navigate("/audio-settings"); } },
              { icon: "image-outline", label: "Player appearance", value: "", active: false, action: () => { setMenuVisible(false); setStylePickerVisible(true); } }
            ] as { icon: "shuffle" | "repeat" | "speedometer-outline" | "moon-outline" | "share-social-outline" | "text" | "options-outline" | "image-outline"; label: string; value: string; active: boolean; action: () => void }[]).map((item) => (
              <Pressable key={item.label} onPress={item.action} accessibilityRole="button" accessibilityLabel={item.label} style={styles.menuRow}>
                <Ionicons name={item.icon} size={20} color={item.active ? colors.accent : colors.muted} />
                <Text style={styles.menuLabel}>{item.label}</Text>
                {item.value ? <Text style={[styles.menuValue, item.active && { color: colors.accent }]}>{item.value}</Text> : <Ionicons name="chevron-forward" size={17} color={colors.subtle} />}
              </Pressable>
            ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal visible={sleepTimerVisible} transparent animationType="slide" onRequestClose={() => setSleepTimerVisible(false)}>
        <Pressable style={styles.stylePickerBackdrop} onPress={() => setSleepTimerVisible(false)}>
          <Pressable style={styles.stylePickerSheet} onPress={() => undefined}>
            <View style={{ height: 4, width: 38, borderRadius: 3, backgroundColor: colors.subtle, alignSelf: "center", marginBottom: 18 }} />
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View><Text style={styles.stylePickerEyebrow}>LISTEN ON YOUR TERMS</Text><Text style={styles.stylePickerTitle}>Sleep timer</Text></View>
              <Pressable onPress={() => setSleepTimerVisible(false)} accessibilityRole="button" accessibilityLabel="Close sleep timer" style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceSoft }}><Ionicons name="close" size={21} color={colors.text} /></Pressable>
            </View>
            <Text style={styles.stylePickerSubtitle}>{sleepTimerMinutes === null ? "No timer is active" : sleepTimerMinutes === -1 ? "Playback stops at the end of this track" : "Stops in " + (sleepRemaining ?? sleepTimerMinutes) + " minutes"}</Text>
            {sleepTimerOptions.map((option) => <Pressable key={option.minutes} onPress={() => applySleepTimer(option.minutes)} accessibilityRole="button" style={{ minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: sleepTimerMinutes === option.minutes ? colors.accent : colors.border, backgroundColor: colors.surfaceSoft, marginTop: 7 }}><Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>{option.label}</Text>{sleepTimerMinutes === option.minutes ? <Ionicons name="checkmark-circle" size={20} color={colors.accent} /> : <Ionicons name="chevron-forward" size={17} color={colors.subtle} />}</Pressable>)}
            {sleepTimerMinutes !== null ? <Pressable onPress={() => applySleepTimer(null)} style={{ minHeight: 42, alignItems: "center", justifyContent: "center", marginTop: 8 }}><Text style={{ color: colors.danger, fontSize: 12, fontWeight: "800" }}>Cancel timer</Text></Pressable> : null}
            <Pressable onPress={() => setSleepTimerVisible(false)} style={{ minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 14, borderWidth: 1, borderColor: colors.border, marginTop: 6 }}><Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>Close</Text></Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal visible={stylePickerVisible} transparent animationType="fade" onRequestClose={() => setStylePickerVisible(false)}>
        <Pressable style={styles.stylePickerBackdrop} onPress={() => setStylePickerVisible(false)}>
          <Pressable style={styles.stylePickerSheet} onPress={() => undefined}>
            <View style={styles.stylePickerHandle} />
            <Text style={styles.stylePickerEyebrow}>MAKE IT YOURS</Text>
            <Text style={styles.stylePickerTitle}>Player appearance</Text>
            <Text style={styles.stylePickerSubtitle}>Choose how your music looks. Hold the artwork any time to return here.</Text>
            {([
              { id: "standard", title: "Flagship", detail: "Clean artwork and focused controls", icon: "disc-outline" },
              { id: "vinyl", title: "Turntable", detail: "A rotating record-inspired player", icon: "radio-outline" },
              { id: "poster", title: "Poster", detail: "A bold, framed artwork presentation", icon: "image-outline" },
              { id: "compact", title: "Compact", detail: "Smaller artwork with more room for controls", icon: "albums-outline" }
            ] as { id: PlayerStyle; title: string; detail: string; icon: "disc-outline" | "radio-outline" | "image-outline" | "albums-outline" }[]).map((item) => {
              const selected = playerStyle === item.id;
              return <Pressable key={item.id} onPress={() => { setPlayerStyle(item.id); setStylePickerVisible(false); }} style={[styles.styleOption, selected && styles.styleOptionSelected]}>
                <View style={[styles.styleOptionIcon, selected && styles.styleOptionIconSelected]}><Ionicons name={item.icon} size={21} color={selected ? colors.accent : colors.muted} /></View>
                <View style={styles.styleOptionCopy}><Text style={styles.styleOptionTitle}>{item.title}</Text><Text style={styles.styleOptionDetail}>{item.detail}</Text></View>
                {selected ? <Ionicons name="checkmark-circle" size={21} color={colors.accent} /> : <Ionicons name="chevron-forward" size={18} color={colors.subtle} />}
              </Pressable>;
            })}
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

function createStyles(colors: ThemePalette, isDark: boolean, surfaceStyle: SurfaceStyle, artworkSize: number) { return StyleSheet.create({
  safe: { ...StyleSheet.absoluteFill, backgroundColor: "#07090D", paddingHorizontal: 0, overflow: "hidden" },
  content: { flex: 1, minWidth: 0, alignSelf: "stretch", paddingHorizontal: 28 },
  ambientArtwork: { ...StyleSheet.absoluteFill, width: "100%", height: "100%", pointerEvents: "none", transform: [{ scale: 1.6 }] },
  ambientScrim: { ...StyleSheet.absoluteFill },
  header: { height: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between", position: "relative", zIndex: 3, elevation: 3, marginHorizontal: -14 },
  headerLeading: { flexDirection: "row", alignItems: "center", gap: 10 },
  headerButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  brand: { flexDirection: "row", alignItems: "center", gap: 9 },
  brandLogo: { width: 30, height: 30, borderRadius: 9 },
  brandName: { color: colors.text, fontSize: 15, fontWeight: "800", letterSpacing: -0.3 },
  headerCopy: { position: "absolute", left: 52, right: 52, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 3 },
  overline: { color: colors.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1.7 },
  headerTitle: { color: colors.muted, fontSize: 12, lineHeight: 16, fontWeight: "600", includeFontPadding: false, textAlign: "center" },
  main: { flex: 1, minHeight: 0, alignSelf: "stretch", justifyContent: "flex-start", paddingBottom: 6, zIndex: 1 },
  // No black hero background: it was the flat black the bleed cut against.
  // The ambient wash shows through wherever artwork does not cover.
  hero: { alignSelf: "stretch", flex: 1, overflow: "hidden" },
  // 240pt above the hero bottom + 300pt below it; net layout height zero.
  bleedShadow: { height: 540, marginTop: -240, marginBottom: -300, marginHorizontal: -28, zIndex: 1 },
  vinylWrap: { alignSelf: "center" },
  grabber: { width: 38, height: 5, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.45)" },
  menuRow: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSoft, marginTop: 7 },
  menuLabel: { flex: 1, color: colors.text, fontSize: 14, fontWeight: "600" },
  menuValue: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  artworkSlot: { alignSelf: "center", position: "relative", flexShrink: 0, overflow: "visible", marginBottom: 12 },
  artworkStage: { position: "absolute", alignSelf: "center", maxWidth: "100%", flexShrink: 0, aspectRatio: 1, overflow: "visible" },
  artworkGlow: { ...StyleSheet.absoluteFill, transform: [{ scale: 1.025 }], backgroundColor: "rgba(255,255,255,0.025)", borderWidth: 1, borderColor: isDark ? "rgba(255,255,255,0.10)" : "rgba(255,255,255,0.7)", shadowColor: "#000000", shadowOpacity: isDark ? 0.52 : 0.22, shadowRadius: isDark ? 38 : 24, shadowOffset: { width: 0, height: 22 }, elevation: isDark ? 18 : 5 },
  artworkShadow: { ...StyleSheet.absoluteFill, width: "100%", height: "100%", backgroundColor: colors.surfaceElevated, shadowColor: "#000000", shadowOpacity: 0.55, shadowRadius: 36, shadowOffset: { width: 0, height: 24 }, elevation: 18 },
  artFrame: { ...StyleSheet.absoluteFill, width: "100%", height: "100%", overflow: "hidden", backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: "rgba(255,255,255,0.20)" },
  artwork: { width: "100%", height: "100%" },
  vinylGrooves: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  vinylGrooveOuter: { position: "absolute", width: "84%", height: "84%", borderRadius: 999, borderWidth: 1, borderColor: "rgba(255,255,255,0.18)" },
  vinylGrooveInner: { position: "absolute", width: "68%", height: "68%", borderRadius: 999, borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" },
  vinylSpindle: { width: 7, height: 7, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.82)", borderWidth: 1, borderColor: "rgba(0,0,0,0.38)" },
  artworkFallback: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated },
  trackInfo: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: -58, zIndex: 2 },
  trackTitle: { color: "#FFFFFF", fontSize: 22, lineHeight: 27, fontWeight: "600", letterSpacing: -0.3 },
  artist: { color: "rgba(255,255,255,0.78)", fontSize: 18, lineHeight: 23, marginTop: 1 },
  qualityBadge: { alignSelf: "flex-start", marginTop: 7, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, backgroundColor: colors.surfaceSoft, borderWidth: 1, borderColor: colors.border },
  qualityText: { color: colors.muted, fontSize: 10, fontWeight: "700", letterSpacing: 0.35 },
  like: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  lyricPreview: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.08)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.18)" },
  lyricPreviewCurrent: { color: "#FFFFFF", fontSize: 16, lineHeight: 21, fontWeight: "600" },
  lyricPreviewNext: { color: "rgba(255,255,255,0.72)", fontSize: 14, lineHeight: 19 },
  progressArea: { marginTop: 14, zIndex: 2 },
  externalPlayback: { marginTop: 24, minHeight: 92, alignItems: "center", justifyContent: "center", gap: 10 },
  externalPlaybackHeader: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  externalPlaybackText: { color: colors.muted, fontSize: 10 },
  externalDurationPanel: { alignItems: "center", gap: 3, paddingHorizontal: 22, paddingVertical: 10, borderRadius: 14, backgroundColor: isDark ? "rgba(255,255,255,0.065)" : "rgba(255,255,255,0.52)", borderWidth: 1, borderColor: colors.border },
  externalDurationLabel: { color: colors.subtle, fontSize: 8, fontWeight: "800", letterSpacing: 1.5 },
  externalDuration: { color: colors.text, fontSize: 20, fontWeight: "700", fontVariant: ["tabular-nums"] },
  externalPlaybackHint: { color: colors.subtle, fontSize: 9, textAlign: "center" },
  progressTrack: { height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.30)", overflow: "hidden", position: "relative" },
  progressTrackClassic: { height: 4, borderRadius: 4 },
  progressTrackWaveform: { height: 34, backgroundColor: "transparent", justifyContent: "center" },
  waveformBars: { width: "100%", height: 34, flexDirection: "row", alignItems: "center", justifyContent: "space-between", position: "relative" },
  waveformBar: { width: 3, borderRadius: 3 },
  waveformThumb: { position: "absolute", width: 7, height: 7, borderRadius: 4, top: 13, marginLeft: -3.5, borderWidth: 1, borderColor: "#FFFFFF" },
  // 36pt touch target centred on the 4pt track; -16 margins cancel the
  // extra height so surrounding layout does not move.
  progressHitArea: { height: 36, justifyContent: "center", marginVertical: -16, position: "relative", zIndex: 2 },
  progressHitAreaWaveform: { height: 44, marginVertical: -5 },
  progressScrubThumb: { position: "absolute", width: 12, height: 12, borderRadius: 6, top: 12, marginLeft: -6, backgroundColor: "#FFFFFF" },
  progressFill: { height: 4, backgroundColor: "rgba(255,255,255,0.92)", borderRadius: 2 },
  progressFillClassic: { height: 4, borderRadius: 4 },
  progressThumb: { position: "absolute", width: 12, height: 12, borderRadius: 6, backgroundColor: colors.text, top: -4, marginLeft: -6, borderWidth: 2, borderColor: colors.accent },
  progressThumbClassic: { width: 14, height: 14, borderRadius: 7, top: -3, marginLeft: -7 },
  timeRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 8 },
  time: { color: "rgba(255,255,255,0.72)", fontSize: 12, lineHeight: 16, minWidth: 44, flexShrink: 0, fontVariant: ["tabular-nums"] },
  timeRight: { textAlign: "right", alignSelf: "flex-end" },
  status: { color: colors.muted, fontSize: 10, textAlign: "center", marginTop: 12, zIndex: 2 },
  error: { color: colors.danger, fontSize: 10, textAlign: "center", marginTop: 12, zIndex: 2 },
  controls: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 58, marginTop: 16, paddingHorizontal: 8, minHeight: 76, zIndex: 2 },
  skipButton: { width: 48, height: 56, alignItems: "center", justifyContent: "center" },
  play: { width: 64, height: 64, alignItems: "center", justifyContent: "center" },
  transportOptions: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 22, marginTop: 4 },
  extraControls: { flexDirection: "row", justifyContent: "center", gap: 18, marginTop: 6, flexShrink: 0 },
  extraButton: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
  extraText: { color: colors.muted, fontSize: 13, fontWeight: "500" },
  videoSwitchButton: { alignSelf: "flex-start", marginTop: 12, zIndex: 2, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, minHeight: 48, paddingHorizontal: 13, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSoft },
  videoSwitchText: { color: colors.text, fontSize: 11, fontWeight: "700" },
  lyricsOverlay: { flex: 1, minHeight: 0 },
  lyricsHeader: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 18, marginBottom: 22 },
  lyricsThumb: { width: 58, height: 58, borderRadius: 8 },
  lyricsHeaderTitle: { color: "#FFFFFF", fontSize: 19, fontWeight: "700" },
  lyricsHeaderArtist: { color: "rgba(255,255,255,0.72)", fontSize: 16, marginTop: 2 },
  lyricsScroll: { flex: 1 },
  lyricsContent: { paddingBottom: 180, gap: 30, paddingLeft: 6, paddingRight: 6 },
  lyricLine: { color: "#FFFFFF", fontSize: 31, lineHeight: 42, minHeight: 42, fontWeight: "800", letterSpacing: -0.4, paddingLeft: 4 },
  lyricLineActive: { color: "#FFFFFF" },
  lyricsState: { flex: 1, alignItems: "flex-start", gap: 14, paddingTop: 30 },
  lyricsPlainLabel: { color: "rgba(255,255,255,0.78)", fontSize: 13, fontWeight: "600", marginBottom: 14 },
  lyricsReturnPill: { position: "absolute", alignSelf: "center", bottom: 18, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(28,28,30,0.92)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.28)", borderRadius: 999, paddingHorizontal: 14, minHeight: 38, zIndex: 3 },
  lyricsReturnText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
  lyricsStateText: { color: "rgba(255,255,255,0.75)", fontSize: 20, fontWeight: "700" },
  quoteIconActive: { color: "#FFFFFF", backgroundColor: "rgba(255,255,255,0.22)", borderRadius: 8, overflow: "hidden", paddingHorizontal: 5 },
  volumeRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 8, paddingHorizontal: 4, zIndex: 2 },
  volumeHit: { flex: 1, height: 48, justifyContent: "center" },
  volumeTrack: { height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.28)", overflow: "hidden" },
  volumeFill: { height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.85)" },
  repeatBadge: { position: "absolute", top: -7, right: -10, width: 17, height: 17, borderRadius: 9, backgroundColor: "rgba(255,255,255,0.28)", alignItems: "center", justifyContent: "center" },
  bottomGlass: { width: "100%", maxWidth: 420, height: 56, marginTop: 10, zIndex: 2, flexShrink: 0, alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "space-around", marginBottom: 8, paddingHorizontal: 6, borderRadius: 0, overflow: "visible", borderWidth: 0, borderColor: "transparent", backgroundColor: "transparent", shadowOpacity: 0, shadowRadius: 0, shadowOffset: { width: 0, height: 0 }, elevation: 0 },
  bottomPillAction: { flex: 1, height: 50, marginHorizontal: 3, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  bottomPillActionPressed: { backgroundColor: "rgba(255,255,255,0.17)", transform: [{ scale: 0.94 }] },
  bottomSheen: { position: "absolute", top: 0, left: 18, right: 18, height: 1, backgroundColor: surfaceStyle === "liquid" ? (isDark ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.95)") : "transparent" },
  bottom: { flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 8 },
  bottomAction: { flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 5, paddingVertical: 5 },
  bottomText: { color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: "center", includeFontPadding: false, flexShrink: 0, width: "100%" },
  stylePickerBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.62)", padding: 12 },
  stylePickerSheet: { maxHeight: "88%", borderRadius: 28, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 22, backgroundColor: isDark ? "#1B1B20" : "#F7F6F8", borderWidth: 1, borderColor: colors.border },
  stylePickerHandle: { alignSelf: "center", width: 38, height: 4, borderRadius: 3, backgroundColor: colors.subtle, marginBottom: 20 },
  stylePickerEyebrow: { color: colors.accent, fontSize: 9, fontWeight: "900", letterSpacing: 1.8 },
  stylePickerTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginTop: 5 },
  stylePickerSubtitle: { color: colors.muted, fontSize: 15, lineHeight: 20, marginTop: 4, marginBottom: 16 },
  styleOption: { minHeight: 70, flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderRadius: 17, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSoft, marginTop: 8 },
  styleOptionSelected: { borderColor: colors.accent, backgroundColor: isDark ? "rgba(220,55,75,0.12)" : "rgba(190,35,55,0.07)" },
  styleOptionIcon: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated },
  styleOptionIconSelected: { backgroundColor: isDark ? "rgba(220,55,75,0.16)" : "rgba(190,35,55,0.12)" },
  styleOptionCopy: { flex: 1, gap: 3 },
  styleOptionTitle: { color: colors.text, fontSize: 14, fontWeight: "800" },
  styleOptionDetail: { color: colors.muted, fontSize: 11 },
  disclaimer: { color: colors.subtle, textAlign: "center", fontSize: 9, paddingBottom: 10 },
  empty: { color: colors.text, textAlign: "center", marginTop: 80 }
}); }
