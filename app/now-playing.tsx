import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Animated, Easing, Image, Modal, PanResponder, Pressable, Share, StyleSheet, Text, View, ScrollView, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BlurView } from "expo-blur";
import type { ThemePalette } from "../theme/colors";
import type { PlayerStyle, SurfaceStyle } from "../store/preferences";
import { useTheme } from "../theme/useTheme";
import { usePlayerStore } from "../store/player";
import { useLibraryStore } from "../store/library";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePreferencesStore } from "../store/preferences";
import { useNowPlayingSeeking } from "../hooks/useNowPlayingSeeking";
import { GlassActionPill } from "../components/GlassPills";
import { YouTubeMusicVideoPlayer, type YouTubeMusicVideoPlayerHandle } from "../components/YouTubeMusicVideoPlayer";
import { findMatchingYouTubeMusicVideo } from "../services/youtubeMusicVideoMatch";

function playerStyleForLayout(style: PlayerStyle, width: number, height: number) {
  // Keep the artwork proportional to the available viewport so the transport
  // controls and metadata remain reachable on short Android screens.
  const availableWidth = Math.max(132, width - 44);
  const compact = style === "compact";
  const preferred = compact
    ? Math.min(width * 0.58, height * 0.22, 228)
    : Math.min(availableWidth, height * 0.30, 344);
  const minimum = compact ? 132 : 144;
  return Math.max(minimum, Math.min(availableWidth, preferred));
}

function formatTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return Math.floor(safeSeconds / 60) + ":" + String(safeSeconds % 60).padStart(2, "0");
}

export default function NowPlayingScreen() {
  const { colors, blurTint, isDark } = useTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const playbackPosition = usePlayerStore((s) => s.playbackPosition);
  const playbackDuration = usePlayerStore((s) => s.playbackDuration);
  const playbackError = usePlayerStore((s) => s.playbackError);
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const sleepTimerMinutes = usePlayerStore((s) => s.sleepTimerMinutes);
  const isShuffled = usePlayerStore((s) => s.isShuffled);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const queue = usePlayerStore((s) => s.queue);
  const progressBarStyle = usePreferencesStore((s) => s.progressBarStyle);
  const playerStyle = usePreferencesStore((s) => s.playerStyle);
  const artworkSize = playerStyleForLayout(playerStyle, windowWidth, windowHeight);
  const surfaceStyle = usePreferencesStore((s) => s.surfaceStyle);
  const setPlayerStyle = usePreferencesStore((s) => s.setPlayerStyle);
  const styles = createStyles(colors, isDark, surfaceStyle, artworkSize);
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const accentColor = colors.accent;
  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const toggleLike = useLibraryStore((s) => s.toggleLike);
  const { togglePlayback, playNext, playPrevious, toggleShuffle, cycleRepeat, seekTo, setPlaybackRate, setSleepTimer } = useAudioEngine();
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoMatchTrackId, setVideoMatchTrackId] = useState<string | null>(null);
  const [videoMode, setVideoMode] = useState(false);
  const [videoPosition, setVideoPosition] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoBuffering, setVideoBuffering] = useState(false);
  const [videoAutoplayBlocked, setVideoAutoplayBlocked] = useState(false);
  const videoPlayerRef = useRef<YouTubeMusicVideoPlayerHandle>(null);
  const videoStartPositionRef = useRef(0);
  const wasAudioPlayingRef = useRef(false);
  const duration = playbackDuration || (track?.durationMs ?? 0) / 1000;
  const displayDuration = videoMode && videoDuration > 0 ? videoDuration : duration;
  const displayPosition = videoMode ? videoPosition : playbackPosition;
  const displayIsPlaying = videoMode ? videoPlaying : isPlaying;
  const displayIsBuffering = videoMode ? videoBuffering : isBuffering;
  const isLocalPlayback = track?.source === "local";
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [stylePickerVisible, setStylePickerVisible] = useState(false);
  const [previousArtwork, setPreviousArtwork] = useState<string | null>(null);
  const artworkCrossfade = useRef(new Animated.Value(1)).current;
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
    let cancelled = false;
    setVideoMode(false);
    setVideoPosition(0);
    setVideoDuration(0);
    setVideoPlaying(false);
    setVideoBuffering(false);
    setVideoAutoplayBlocked(false);
    setVideoId(null);
    setVideoMatchTrackId(null);
    if (track?.source !== "youtube_music") return () => { cancelled = true; };
    void findMatchingYouTubeMusicVideo(track).then((match) => {
      if (!cancelled) {
        setVideoId(match);
        setVideoMatchTrackId(match ? track.id : null);
      }
    }).catch(() => {
      if (!cancelled) setVideoId(null);
    });
    return () => { cancelled = true; };
  }, [track?.id, track?.source, track?.title, track?.artist]);
  useEffect(() => {
    setArtworkFailed(false);
    if (!track?.artwork) return;
    if (motionStyle === "off") {
      setPreviousArtwork(null);
      artworkCrossfade.stopAnimation();
      artworkCrossfade.setValue(1);
      return;
    }
    setPreviousArtwork((current) => current && current !== track.artwork ? current : null);
    artworkCrossfade.stopAnimation();
    artworkCrossfade.setValue(0);
    Animated.timing(artworkCrossfade, {
      toValue: 1,
      duration: motionStyle === "subtle" ? 260 : 520,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true
    }).start(({ finished }) => {
      if (finished) setPreviousArtwork(null);
    });
  }, [track?.id, track?.artwork, motionStyle, artworkCrossfade]);
  const handleSeek = useCallback((seconds: number) => {
    if (videoMode) {
      setVideoPosition(seconds);
      videoPlayerRef.current?.seekTo(seconds);
      return Promise.resolve();
    }
    return seekTo(seconds);
  }, [videoMode, seekTo]);
  const handlePlaybackToggle = useCallback(() => {
    if (videoMode) {
      setVideoAutoplayBlocked(false);
      if (videoPlaying) videoPlayerRef.current?.pause();
      else videoPlayerRef.current?.play();
      return;
    }
    togglePlayback();
  }, [videoMode, videoPlaying, togglePlayback]);
  const switchToVideo = useCallback(() => {
    if (!videoId || !track || videoMatchTrackId !== track.id) return;
    videoStartPositionRef.current = Math.max(0, playbackPosition);
    wasAudioPlayingRef.current = isPlaying;
    if (isPlaying) togglePlayback();
    setVideoPosition(videoStartPositionRef.current);
    setVideoDuration(0);
    setVideoPlaying(false);
    setVideoBuffering(true);
    setVideoAutoplayBlocked(false);
    setVideoMode(true);
  }, [videoId, track?.id, videoMatchTrackId, playbackPosition, isPlaying, togglePlayback]);
  const switchToAudio = useCallback(async () => {
    const resumeAudio = videoPlaying || ((videoBuffering || videoAutoplayBlocked) && wasAudioPlayingRef.current);
    const position = videoPosition > 0 ? videoPosition : videoStartPositionRef.current;
    setVideoMode(false);
    setVideoPlaying(false);
    setVideoBuffering(false);
    setVideoAutoplayBlocked(false);
    await seekTo(position);
    if (resumeAudio) togglePlayback();
  }, [videoPlaying, videoBuffering, videoAutoplayBlocked, videoPosition, seekTo, togglePlayback]);
  const recoverAudioFromVideoError = useCallback(async () => {
    const resumeAudio = wasAudioPlayingRef.current;
    const position = Math.max(0, videoPosition);
    setVideoMode(false);
    setVideoPlaying(false);
    setVideoBuffering(false);
    setVideoAutoplayBlocked(false);
    await seekTo(position);
    if (resumeAudio) togglePlayback();
  }, [videoPosition, seekTo, togglePlayback]);
  const handleVideoReady = useCallback(() => setVideoBuffering(false), []);
  const handleVideoAutoplayBlocked = useCallback(() => {
    setVideoAutoplayBlocked(true);
    setVideoBuffering(false);
  }, []);
  const handleVideoProgress = useCallback((position: number, videoLength: number) => {
    setVideoPosition(position);
    if (videoLength > 0) setVideoDuration(videoLength);
  }, []);
  const handleVideoStateChange = useCallback((state: number) => {
    setVideoPlaying(state === 1);
    setVideoBuffering(state === 3);
    if (state === 0) {
      if (repeatMode === "one" || (repeatMode === "all" && queue.length <= 1)) {
        setVideoPosition(0);
        videoPlayerRef.current?.seekTo(0);
        videoPlayerRef.current?.play();
      } else {
        void playNext();
      }
    }
  }, [playNext, repeatMode, queue.length]);
  const handleNextTrack = useCallback(() => {
    if (videoMode) {
      videoPlayerRef.current?.pause();
      setVideoMode(false);
    }
    void playNext();
  }, [videoMode, playNext]);
  const handlePreviousTrack = useCallback(() => {
    if (videoMode) {
      videoPlayerRef.current?.pause();
      setVideoMode(false);
    }
    void playPrevious();
  }, [videoMode, playPrevious]);
  const handleVideoError = useCallback((code: number) => {
    Alert.alert("Music video unavailable", "YouTube could not play this video (error " + code + "). Returning to audio playback.");
    void recoverAudioFromVideoError();
  }, [recoverAudioFromVideoError]);
  const { progressRef, progressPanResponder, onProgressLayout } = useNowPlayingSeeking(displayDuration, handleSeek);
  // Mochy-inspired player gestures: swipe the artwork to change tracks and
  // swipe down to dismiss. Keep taps and the transport controls untouched.
  const artworkGesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) =>
      Math.abs(gesture.dx) > 22 || (gesture.dy > 24 && Math.abs(gesture.dy) > Math.abs(gesture.dx)),
    onPanResponderRelease: (_event, gesture) => {
      if (gesture.dx <= -58 && Math.abs(gesture.dx) > Math.abs(gesture.dy)) {
        void playNext();
      } else if (gesture.dx >= 58 && Math.abs(gesture.dx) > Math.abs(gesture.dy)) {
        void playPrevious();
      } else if (gesture.dy >= 82 && gesture.dy > Math.abs(gesture.dx)) {
        router.back();
      }
    }
  }), [playNext, playPrevious]);

  if (!track) {
    return <SafeAreaView style={styles.safe}><Text style={styles.empty}>Choose a track to start listening.</Text></SafeAreaView>;
  }

  const liked = likedTracks.some((item) => item.id === track.id);
  const progress = displayDuration > 0 ? Math.min(100, (displayPosition / displayDuration) * 100) : 0;
  const cycleSpeed = () => {
    const speeds = [0.75, 1, 1.25, 1.5, 2];
    const index = speeds.indexOf(playbackRate);
    setPlaybackRate(speeds[(index + 1) % speeds.length]);
  };
  const chooseSleepTimer = () => {
    Alert.alert("Sleep timer", "Pause playback after", [
    { text: "15 minutes", onPress: () => setSleepTimer(15) },
    { text: "30 minutes", onPress: () => setSleepTimer(30) },
    { text: "45 minutes", onPress: () => setSleepTimer(45) },
    { text: "1 hour", onPress: () => setSleepTimer(60) },
    { text: "End of this track", onPress: () => setSleepTimer(-1) },
    ...(sleepTimerMinutes !== null ? [{ text: "Cancel timer", style: "destructive" as const, onPress: () => setSleepTimer(null) }] : []),
    { text: "Close", style: "cancel" as const }
    ]);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      {track.artwork ? <Animated.Image source={{ uri: track.artwork }} resizeMode="cover" blurRadius={28} style={[styles.ambientArtwork, { opacity: motionStyle === "off" ? 0.08 : 0.2 }]} /> : null}
      <BlurView tint={blurTint} intensity={surfaceStyle === "liquid" ? 58 : surfaceStyle === "frosted" ? 76 : surfaceStyle === "clear" ? 88 : 52} style={styles.ambientBlur} />
      <View style={styles.header}>
        <View style={styles.headerLeading}>
          <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Go back">
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </Pressable>
          <View style={styles.brand}><Image source={require("../assets/lumamusic-icon.png")} style={styles.brandLogo} /><Text style={styles.brandName}>LumaMusic</Text></View>
        </View>
        {!videoMode ? <Pressable onPress={chooseSleepTimer} style={styles.headerButton}><Ionicons name="moon-outline" size={22} color={sleepTimerMinutes !== null ? colors.accent : colors.text} /></Pressable> : null}
      </View>
      <View style={styles.main}>
        <Animated.View {...(!videoMode ? artworkGesture.panHandlers : {})} accessibilityRole="image" accessibilityLabel={videoMode ? `${track.title} music video` : `${track.title} artwork. Swipe left or right to change tracks, swipe down to close, or hold to change player style.`} style={[styles.artFrame, { width: videoMode ? Math.max(200, artworkSize) : artworkSize, borderRadius: videoMode ? 18 : playerStyle === "vinyl" ? 999 : playerStyle === "poster" ? 16 : 28, transform: [{ rotate: !videoMode && playerStyle === "vinyl" ? vinylRotate : "0deg" }] }]}>
          {videoMode && videoId && videoMatchTrackId === track.id ? (
            <YouTubeMusicVideoPlayer
              ref={videoPlayerRef}
              videoId={videoId}
              startAt={videoStartPositionRef.current}
              onReady={handleVideoReady}
              onProgress={handleVideoProgress}
              onStateChange={handleVideoStateChange}
              onError={handleVideoError}
              onAutoplayBlocked={handleVideoAutoplayBlocked}
            />
          ) : (
            <Pressable onLongPress={() => setStylePickerVisible(true)} delayLongPress={420} style={StyleSheet.absoluteFill}>
              {previousArtwork ? <Image source={{ uri: previousArtwork }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, StyleSheet.absoluteFill]} /> : null}
              {track.artwork && !artworkFailed ? <Animated.Image source={{ uri: track.artwork }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, { opacity: artworkCrossfade }]} onError={() => setArtworkFailed(true)} /> : <View style={styles.artworkFallback}><Ionicons name="musical-notes" size={56} color={colors.accent} /></View>}
              {playerStyle === "vinyl" ? <View pointerEvents="none" style={styles.vinylGrooves}><View style={styles.vinylGrooveOuter} /><View style={styles.vinylGrooveInner} /><View style={styles.vinylSpindle} /></View> : null}
            </Pressable>
          )}
        </Animated.View>
        <View style={styles.trackInfo}>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={styles.trackTitle}>{track.title}</Text>
            <Text numberOfLines={1} style={styles.artist}>{track.artist}</Text>
            {streamQuality && streamQuality.label !== "Unknown" ? <View style={styles.qualityBadge}><Text style={styles.qualityText}>{streamQuality.label}{streamQuality.bitrateKbps ? ` · ${streamQuality.bitrateKbps} kbps` : ""}</Text></View> : null}
          </View>
          <Pressable style={styles.like} onPress={() => toggleLike(track)}>
            <Ionicons name={liked ? "heart" : "heart-outline"} size={24} color={colors.accent} />
          </Pressable>
        </View>
        {videoMode ? (
          <Pressable style={styles.videoSwitchButton} onPress={() => { void switchToAudio(); }} accessibilityRole="button" accessibilityLabel="Switch to audio">
            <Ionicons name="musical-notes" size={14} color={colors.accent} />
            <Text style={styles.videoSwitchText}>Switch to Audio</Text>
          </Pressable>
        ) : videoId && videoMatchTrackId === track.id && windowWidth >= 244 && sleepTimerMinutes === null ? (
          <Pressable style={styles.videoSwitchButton} onPress={switchToVideo} accessibilityRole="button" accessibilityLabel="Switch to music video">
            <Ionicons name="videocam-outline" size={14} color={colors.accent} />
            <Text style={styles.videoSwitchText}>Switch to Music Video</Text>
          </Pressable>
        ) : null}
        <View style={styles.progressArea}>
            <View ref={progressRef} style={[
              styles.progressTrack,
              progressBarStyle === "classic" && styles.progressTrackClassic,
              progressBarStyle === "waveform" && styles.progressTrackWaveform
            ]} onLayout={onProgressLayout} {...progressPanResponder.panHandlers}>
              {progressBarStyle === "waveform" ? (
                <View style={styles.waveformBars}>
                  {Array.from({ length: 42 }, (_, index) => {
                    const height = 7 + Math.round(Math.abs(Math.sin(index * 1.17) * Math.cos(index * 0.39)) * 19);
                    return <View key={index} style={[styles.waveformBar, { height, backgroundColor: index / 42 <= progress / 100 ? accentColor : colors.subtle }]} />;
                  })}
                  <View style={[styles.waveformThumb, { left: `${progress}%`, backgroundColor: accentColor }]} />
                </View>
              ) : (
                <>
                  <View style={[styles.progressFill, progressBarStyle === "classic" && styles.progressFillClassic, { width: `${progress}%`, backgroundColor: accentColor }]} />
                  <View style={[styles.progressThumb, progressBarStyle === "classic" && styles.progressThumbClassic, { left: `${progress}%`, borderColor: accentColor }]} />
                </>
              )}
            </View>
            <View style={styles.timeRow}>
              <Text style={styles.time}>{formatTime(displayPosition)}</Text>
              <Text style={[styles.time, styles.timeRight]}>{progressBarStyle === "waveform" ? `-${formatTime(Math.max(0, displayDuration - displayPosition))}` : formatTime(displayDuration)}</Text>
            </View>
        </View>
        {displayIsBuffering ? <Text style={styles.status}>{videoMode ? "Buffering video…" : "Buffering audio…"}</Text> : videoMode && videoAutoplayBlocked ? <Text style={styles.status}>Tap play to start the video</Text> : null}
        {playbackError ? <Text style={styles.error}>{playbackError}</Text> : null}
        <View style={styles.controls}>
          <Pressable onPress={toggleShuffle}><Ionicons name="shuffle" size={22} color={isShuffled ? colors.accent : colors.muted} /></Pressable>
          <Pressable onPress={handlePreviousTrack}><Ionicons name="play-skip-back" size={27} color={colors.text} /></Pressable>
          <Pressable style={styles.play} onPress={handlePlaybackToggle} accessibilityRole="button" accessibilityLabel={displayIsPlaying ? "Pause playback" : "Start playback"}><View style={styles.playFace}><Ionicons name={displayIsPlaying ? "pause" : "play"} size={27} color={colors.accent} /></View></Pressable>
          <Pressable onPress={handleNextTrack}><Ionicons name="play-skip-forward" size={27} color={colors.text} /></Pressable>
          <Pressable onPress={cycleRepeat}><Ionicons name="repeat" size={22} color={repeatMode === "off" ? colors.muted : colors.accent} /></Pressable>
        </View>
        {!videoMode ? (
          <View style={styles.extraControls}>
            <Pressable style={styles.extraButton} onPress={cycleSpeed}><Ionicons name="speedometer-outline" size={16} color={colors.accent} /><Text style={styles.extraText}>{playbackRate}× speed</Text></Pressable>
            <Pressable style={styles.extraButton} onPress={chooseSleepTimer}><Ionicons name="moon-outline" size={16} color={colors.accent} /><Text style={styles.extraText}>{sleepTimerMinutes === -1 ? "End of track" : sleepTimerMinutes !== null ? `${sleepTimerMinutes} min timer` : "Sleep timer"}</Text></Pressable>
          </View>
        ) : null}
      </View>
      <View style={styles.bottomGlass}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ justifyContent: "center", alignItems: "center", gap: 14, paddingHorizontal: 8 }}>
          <GlassActionPill icon="list" label="Queue" onPress={() => router.push("/queue")} />
          <GlassActionPill icon="share-social-outline" label="Share" onPress={() => Share.share({ message: track.title + " by " + track.artist + " · " + (track.permalink ?? track.youtubeUrl ?? "LumaMusic") })} />
          <GlassActionPill icon="text" label="Lyrics" onPress={() => router.push("/lyrics")} />
          <GlassActionPill icon="options-outline" label="Audio" onPress={() => router.push("/audio-settings")} />
        </ScrollView>
      </View>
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
      <Text style={styles.disclaimer}>{isLocalPlayback ? "LumaMusic · Local audio" : "LumaMusic"}</Text>
    </SafeAreaView>
  );
}

function createStyles(colors: ThemePalette, isDark: boolean, surfaceStyle: SurfaceStyle, artworkSize: number) { return StyleSheet.create({
  safe: { flex: 1, width: "100%", alignSelf: "stretch", backgroundColor: colors.background, paddingHorizontal: 22, overflow: "hidden" },
  ambientArtwork: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
  ambientBlur: { ...StyleSheet.absoluteFill, opacity: 0.92 },
  header: { height: 58, flexDirection: "row", alignItems: "center", justifyContent: "space-between", position: "relative" },
  headerLeading: { flexDirection: "row", alignItems: "center", gap: 10 },
  headerButton: { width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 21, backgroundColor: isDark ? "rgba(255,255,255,0.075)" : "rgba(255,255,255,0.52)", borderWidth: 1, borderColor: isDark ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.82)" },
  brand: { flexDirection: "row", alignItems: "center", gap: 9 },
  brandLogo: { width: 30, height: 30, borderRadius: 9 },
  brandName: { color: colors.text, fontSize: 15, fontWeight: "800", letterSpacing: -0.3 },
  headerCopy: { position: "absolute", left: 52, right: 52, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 3 },
  overline: { color: colors.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1.7 },
  headerTitle: { color: colors.muted, fontSize: 12, lineHeight: 16, fontWeight: "600", includeFontPadding: false, textAlign: "center" },
  main: { flex: 1, minHeight: 0, justifyContent: "space-around", paddingTop: 8, paddingBottom: 12 },
  artFrame: { width: artworkSize, maxWidth: "100%", alignSelf: "center", flexShrink: 0, aspectRatio: 1, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surfaceElevated, marginBottom: 14, borderWidth: 1, borderColor: colors.border, shadowColor: "#000", shadowOpacity: isDark ? 0.28 : 0.10, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 8 },
  artwork: { width: "100%", height: "100%" },
  vinylGrooves: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  vinylGrooveOuter: { position: "absolute", width: "84%", height: "84%", borderRadius: 999, borderWidth: 1, borderColor: "rgba(255,255,255,0.18)" },
  vinylGrooveInner: { position: "absolute", width: "68%", height: "68%", borderRadius: 999, borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" },
  vinylSpindle: { width: 7, height: 7, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.82)", borderWidth: 1, borderColor: "rgba(0,0,0,0.38)" },
  artworkFallback: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated },
  trackInfo: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 4 },
  trackTitle: { color: colors.text, fontSize: 21, lineHeight: 27, fontWeight: "800", letterSpacing: -0.55 },
  artist: { color: colors.muted, fontSize: 13, marginTop: 4 },
  qualityBadge: { alignSelf: "flex-start", marginTop: 7, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, backgroundColor: colors.surfaceSoft, borderWidth: 1, borderColor: colors.border },
  qualityText: { color: colors.muted, fontSize: 10, fontWeight: "700", letterSpacing: 0.35 },
  like: { padding: 8 },
  progressArea: { marginTop: 20 },
  externalPlayback: { marginTop: 24, minHeight: 92, alignItems: "center", justifyContent: "center", gap: 10 },
  externalPlaybackHeader: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  externalPlaybackText: { color: colors.muted, fontSize: 10 },
  externalDurationPanel: { alignItems: "center", gap: 3, paddingHorizontal: 22, paddingVertical: 10, borderRadius: 14, backgroundColor: isDark ? "rgba(255,255,255,0.065)" : "rgba(255,255,255,0.52)", borderWidth: 1, borderColor: colors.border },
  externalDurationLabel: { color: colors.subtle, fontSize: 8, fontWeight: "800", letterSpacing: 1.5 },
  externalDuration: { color: colors.text, fontSize: 20, fontWeight: "700", fontVariant: ["tabular-nums"] },
  externalPlaybackHint: { color: colors.subtle, fontSize: 9, textAlign: "center" },
  progressTrack: { height: 5, borderRadius: 5, backgroundColor: colors.border, overflow: "visible", position: "relative" },
  progressTrackClassic: { height: 8, borderRadius: 8 },
  progressTrackWaveform: { height: 34, backgroundColor: "transparent", justifyContent: "center" },
  waveformBars: { width: "100%", height: 34, flexDirection: "row", alignItems: "center", justifyContent: "space-between", position: "relative" },
  waveformBar: { width: 3, borderRadius: 3 },
  waveformThumb: { position: "absolute", width: 7, height: 7, borderRadius: 4, top: 13, marginLeft: -3.5, borderWidth: 1, borderColor: "#FFFFFF" },
  progressHitArea: { position: "absolute", top: -14, bottom: -14, left: 0, right: 0 },
  progressFill: { height: 4, backgroundColor: colors.accent, borderRadius: 4 },
  progressFillClassic: { height: 8, borderRadius: 8 },
  progressThumb: { position: "absolute", width: 12, height: 12, borderRadius: 6, backgroundColor: colors.text, top: -4, marginLeft: -6, borderWidth: 2, borderColor: colors.accent },
  progressThumbClassic: { width: 14, height: 14, borderRadius: 7, top: -3, marginLeft: -7 },
  timeRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 8 },
  time: { color: colors.subtle, fontSize: 12, lineHeight: 16, minWidth: 44, flexShrink: 0, fontVariant: ["tabular-nums"] },
  timeRight: { textAlign: "right", alignSelf: "flex-end" },
  status: { color: colors.muted, fontSize: 10, textAlign: "center", marginTop: 12 },
  error: { color: colors.danger, fontSize: 10, textAlign: "center", marginTop: 12 },
  controls: { flexDirection: "row", justifyContent: "space-around", alignItems: "center", marginTop: 26, paddingHorizontal: 8 },
  play: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", shadowColor: "#000000", shadowOpacity: isDark ? 0.18 : 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 3 },
  playFace: { width: 58, height: 58, borderRadius: 29, backgroundColor: colors.surfaceSoft, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  extraControls: { flexDirection: "row", justifyContent: "center", gap: 10, marginTop: 14, flexShrink: 0 },
  extraButton: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 15, backgroundColor: isDark ? "rgba(255,255,255,0.075)" : "rgba(255,255,255,0.58)", borderWidth: 1, borderColor: colors.border },
  extraText: { color: colors.text, fontSize: 10, fontWeight: "700" },
  videoSwitchButton: { alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, minHeight: 32, paddingHorizontal: 13, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSoft },
  videoSwitchText: { color: colors.text, fontSize: 11, fontWeight: "700" },
  bottomGlass: { flexShrink: 0, marginBottom: 6, paddingVertical: 4 },
  bottomSheen: { position: "absolute", top: 0, left: 18, right: 18, height: 1, backgroundColor: surfaceStyle === "liquid" ? (isDark ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.95)") : "transparent" },
  bottom: { flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 8 },
  bottomAction: { flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 5, paddingVertical: 5 },
  bottomText: { color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: "center", includeFontPadding: false, flexShrink: 0, width: "100%" },
  stylePickerBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.62)", padding: 12 },
  stylePickerSheet: { borderRadius: 28, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 22, backgroundColor: isDark ? "#1B1B20" : "#F7F6F8", borderWidth: 1, borderColor: colors.border },
  stylePickerHandle: { alignSelf: "center", width: 38, height: 4, borderRadius: 3, backgroundColor: colors.subtle, marginBottom: 20 },
  stylePickerEyebrow: { color: colors.accent, fontSize: 9, fontWeight: "900", letterSpacing: 1.8 },
  stylePickerTitle: { color: colors.text, fontSize: 23, fontWeight: "900", letterSpacing: -0.7, marginTop: 5 },
  stylePickerSubtitle: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 6, marginBottom: 16 },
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
