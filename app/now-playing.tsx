import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Animated, Easing, Image, Modal, PanResponder, Pressable, Share, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { darkColors, type ThemePalette } from "../theme/colors";
import type { PlayerStyle, SurfaceStyle } from "../store/preferences";
import { usePlayerStore } from "../store/player";
import { useLibraryStore } from "../store/library";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePreferencesStore } from "../store/preferences";
import { useNowPlayingSeeking } from "../hooks/useNowPlayingSeeking";
import { useNowPlayingArtworkMotion } from "../hooks/useNowPlayingArtworkMotion";
import { GlassActionPill } from "../components/GlassPills";
import { YouTubeMusicVideoPlayer, type YouTubeMusicVideoPlayerHandle } from "../components/YouTubeMusicVideoPlayer";
import { findMatchingYouTubeMusicVideo } from "../services/youtubeMusicVideoMatch";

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
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return Math.floor(safeSeconds / 60) + ":" + String(safeSeconds % 60).padStart(2, "0");
}

export default function NowPlayingScreen() {
  // Now Playing keeps a consistent dark, artwork-first identity in both app themes.
  const colors = darkColors;
  const isDark = true;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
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
  const animationIntensity = usePreferencesStore((s) => s.animationIntensity);
  const accentColor = colors.accent;
  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const toggleLike = useLibraryStore((s) => s.toggleLike);
  const { togglePlayback, playNext, playPrevious, toggleShuffle, cycleRepeat, seekTo, setPlaybackRate, setSleepTimer } = useAudioEngine();
  const duration = playbackDuration || (track?.durationMs ?? 0) / 1000;
  const isLocalPlayback = track?.source === "local";
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [stylePickerVisible, setStylePickerVisible] = useState(false);
  const [sleepTimerVisible, setSleepTimerVisible] = useState(false);
  const [previousArtwork, setPreviousArtwork] = useState<string | null>(null);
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
    setArtworkFailed(false);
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
  const displayDuration = videoMode && videoDuration > 0 ? videoDuration : duration;
  const displayPosition = videoMode ? videoPosition : playbackPosition;
  const displayIsPlaying = videoMode ? videoPlaying : isPlaying;
  const displayIsBuffering = videoMode ? videoBuffering : isBuffering;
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
    if (!videoId || !track || videoMatchTrackId !== track.id || isBuffering) return;
    videoStartPositionRef.current = Number.isFinite(playbackPosition) ? Math.max(0, playbackPosition) : 0;
    wasAudioPlayingRef.current = isPlaying;
    if (isPlaying) togglePlayback();
    setVideoPosition(videoStartPositionRef.current);
    setVideoDuration(0);
    setVideoPlaying(false);
    setVideoBuffering(true);
    setVideoAutoplayBlocked(false);
    setVideoMode(true);
  }, [videoId, track?.id, videoMatchTrackId, playbackPosition, isPlaying, isBuffering, togglePlayback]);
  const switchToAudio = useCallback(async () => {
    const resumeAudio = videoPlaying || ((videoBuffering || videoAutoplayBlocked) && wasAudioPlayingRef.current);
    const position = Number.isFinite(videoPosition) ? Math.max(0, videoPosition) : videoStartPositionRef.current;
    setVideoMode(false);
    setVideoPlaying(false);
    setVideoBuffering(false);
    setVideoAutoplayBlocked(false);
    await seekTo(position);
    if (resumeAudio) togglePlayback();
  }, [videoPlaying, videoBuffering, videoAutoplayBlocked, videoPosition, seekTo, togglePlayback]);
  const recoverAudioFromVideoError = useCallback(async () => {
    const resumeAudio = wasAudioPlayingRef.current;
    const position = Number.isFinite(videoPosition) ? Math.max(0, videoPosition) : videoStartPositionRef.current;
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
  const chooseSleepTimer = () => setSleepTimerVisible(true);
  const applySleepTimer = (minutes: number | null) => { setSleepTimer(minutes); setSleepTimerVisible(false); };
  const sleepTimerOptions = [{ minutes: 15, label: "15 minutes" }, { minutes: 30, label: "30 minutes" }, { minutes: 45, label: "45 minutes" }, { minutes: 60, label: "1 hour" }, { minutes: -1, label: "End of this track" }];

  return (
    <SafeAreaView style={styles.safe} edges={["bottom"]}>
      {/* Blurred artwork wash anchored to the physical top edge. The sharp
          artwork card floats over it below the header. */}
      {previousArtwork ? <Image source={{ uri: previousArtwork }} resizeMode="cover" blurRadius={36} style={styles.ambientArtwork} /> : null}
      {track.artwork && !artworkFailed ? <Animated.Image source={{ uri: track.artwork }} resizeMode="cover" blurRadius={36} style={[styles.ambientArtwork, { opacity: artworkCrossfade }]} /> : null}
      <View pointerEvents="none" style={styles.ambientScrim} />
      <View style={[styles.content, { paddingTop: insets.top }]}>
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
        <View style={[styles.artworkSlot, { width: artworkSize, height: artworkSize }]}>
          <View style={[styles.artworkStage, { top: 0, width: artworkSize, height: artworkSize }]}>
          <View pointerEvents="none" style={[styles.artworkGlow, { borderRadius: videoMode ? 18 : playerStyle === "vinyl" ? 999 : playerStyle === "poster" ? 16 : 28 }]} />
          <Animated.View {...(!videoMode ? artworkGesture.panHandlers : {})} accessibilityRole={videoMode ? undefined : "image"} accessibilityLabel={videoMode ? `${track.title} music video` : `${track.title} artwork. Swipe left or right to change tracks, swipe down to close, or hold to change player style.`} style={[styles.artworkShadow, { borderRadius: videoMode ? 18 : playerStyle === "vinyl" ? 999 : playerStyle === "poster" ? 16 : 28, transform: [{ translateY: artworkTranslateY }, { scale: artworkTransformScale }, { rotate: !videoMode && playerStyle === "vinyl" ? vinylRotate : "0deg" }] }]}>
          <View style={[styles.artFrame, { borderRadius: videoMode ? 18 : playerStyle === "vinyl" ? 999 : playerStyle === "poster" ? 16 : 28 }]}>
          {videoMode && videoId && videoMatchTrackId === track.id ? (
            <YouTubeMusicVideoPlayer ref={videoPlayerRef} videoId={videoId} startAt={videoStartPositionRef.current} autoPlay={wasAudioPlayingRef.current} onReady={handleVideoReady} onProgress={handleVideoProgress} onStateChange={handleVideoStateChange} onError={handleVideoError} onAutoplayBlocked={handleVideoAutoplayBlocked} />
          ) : (
            <Pressable onLongPress={() => setStylePickerVisible(true)} delayLongPress={420} style={StyleSheet.absoluteFill}>
              {previousArtwork ? <Image source={{ uri: previousArtwork }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, StyleSheet.absoluteFill]} /> : null}
              {track.artwork && !artworkFailed ? <Animated.Image source={{ uri: track.artwork }} resizeMethod="resize" resizeMode="cover" style={[styles.artwork, { opacity: artworkCrossfade }]} onError={() => setArtworkFailed(true)} /> : <View style={styles.artworkFallback}><Ionicons name="musical-notes" size={56} color={colors.accent} /></View>}
              {playerStyle === "vinyl" ? <View pointerEvents="none" style={styles.vinylGrooves}><View style={styles.vinylGrooveOuter} /><View style={styles.vinylGrooveInner} /><View style={styles.vinylSpindle} /></View> : null}
            </Pressable>
          )}
          </View>
          </Animated.View>
          </View>
        </View>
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
          <Pressable style={styles.videoSwitchButton} onPress={() => { void switchToAudio(); }} accessibilityRole="button" accessibilityLabel="Switch to audio"><Ionicons name="musical-notes" size={14} color={colors.accent} /><Text style={styles.videoSwitchText}>Switch to Audio</Text></Pressable>
        ) : videoId && videoMatchTrackId === track.id && windowWidth >= 244 && sleepTimerMinutes === null && !isBuffering ? (
          <Pressable style={styles.videoSwitchButton} onPress={switchToVideo} accessibilityRole="button" accessibilityLabel="Switch to music video"><Ionicons name="videocam-outline" size={14} color={colors.accent} /><Text style={styles.videoSwitchText}>Switch to Music Video</Text></Pressable>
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
                  <View style={[styles.progressFill, { width: `${progress}%` }]} />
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
          <Pressable style={styles.skipButton} onPress={handlePreviousTrack} accessibilityRole="button" accessibilityLabel="Previous track"><Ionicons name="play-back" size={34} color={colors.text} /></Pressable>
          <Pressable style={styles.play} onPress={handlePlaybackToggle} accessibilityRole="button" accessibilityLabel={displayIsPlaying ? "Pause playback" : "Start playback"}><Ionicons name={displayIsPlaying ? "pause" : "play"} size={31} color={colors.text} /></Pressable>
          <Pressable style={styles.skipButton} onPress={handleNextTrack} accessibilityRole="button" accessibilityLabel="Next track"><Ionicons name="play-forward" size={34} color={colors.text} /></Pressable>
        </View>
        <View style={styles.transportOptions}>
          <Pressable onPress={toggleShuffle} accessibilityRole="button" accessibilityLabel="Toggle shuffle"><Ionicons name="shuffle" size={19} color={isShuffled ? colors.accent : colors.muted} /></Pressable>
          <Pressable onPress={cycleRepeat} accessibilityRole="button" accessibilityLabel="Change repeat mode"><Ionicons name="repeat" size={19} color={repeatMode === "off" ? colors.muted : colors.accent} /></Pressable>
        </View>
        {!videoMode ? (
        <View style={styles.extraControls}>
            <Pressable style={styles.extraButton} onPress={cycleSpeed}><Ionicons name="speedometer-outline" size={16} color={colors.accent} /><Text style={styles.extraText}>{playbackRate}× speed</Text></Pressable>
            <Pressable style={styles.extraButton} onPress={chooseSleepTimer}><Ionicons name="moon-outline" size={16} color={colors.accent} /><Text style={styles.extraText}>{sleepTimerMinutes === -1 ? "End of track" : sleepTimerMinutes !== null ? `${sleepTimerMinutes} min timer` : "Sleep timer"}</Text></Pressable>
        </View>
        ) : null}
      </View>
      <View style={styles.bottomGlass}>
        <Pressable onPress={() => router.push("/queue")} accessibilityRole="button" accessibilityLabel="Queue" style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <Ionicons name="list" size={23} color="#F5F3F4" />
        </Pressable>
        <Pressable onPress={() => Share.share({ message: track.title + " by " + track.artist + " · " + (track.permalink ?? track.youtubeUrl ?? "LumaMusic") })} accessibilityRole="button" accessibilityLabel="Share" style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <Ionicons name="share-social-outline" size={22} color="#F5F3F4" />
        </Pressable>
        <Pressable onPress={() => router.push("/lyrics")} accessibilityRole="button" accessibilityLabel="Lyrics" style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <Ionicons name="text" size={23} color="#F5F3F4" />
        </Pressable>
        <Pressable onPress={() => router.push("/audio-settings")} accessibilityRole="button" accessibilityLabel="Audio settings" style={({ pressed }) => [styles.bottomPillAction, pressed && styles.bottomPillActionPressed]}>
          <Ionicons name="options-outline" size={23} color="#F5F3F4" />
        </Pressable>
      </View>
      <Text style={styles.disclaimer}>{isLocalPlayback ? "LumaMusic · Local audio" : "LumaMusic"}</Text>
      </View>
      <Modal visible={sleepTimerVisible} transparent animationType="slide" onRequestClose={() => setSleepTimerVisible(false)}>
        <Pressable style={styles.stylePickerBackdrop} onPress={() => setSleepTimerVisible(false)}>
          <Pressable style={styles.stylePickerSheet} onPress={() => undefined}>
            <View style={{ height: 4, width: 38, borderRadius: 3, backgroundColor: colors.subtle, alignSelf: "center", marginBottom: 18 }} />
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View><Text style={styles.stylePickerEyebrow}>LISTEN ON YOUR TERMS</Text><Text style={styles.stylePickerTitle}>Sleep timer</Text></View>
              <Pressable onPress={() => setSleepTimerVisible(false)} accessibilityRole="button" accessibilityLabel="Close sleep timer" style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceSoft }}><Ionicons name="close" size={21} color={colors.text} /></Pressable>
            </View>
            <Text style={styles.stylePickerSubtitle}>{sleepTimerMinutes === null ? "No timer is active" : sleepTimerMinutes === -1 ? "Playback stops at the end of this track" : "Timer set · " + sleepTimerMinutes + " minutes"}</Text>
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
  content: { flex: 1, minWidth: 0, alignSelf: "stretch", paddingHorizontal: 22 },
  ambientArtwork: { ...StyleSheet.absoluteFill, width: "100%", height: "100%", pointerEvents: "none" },
  ambientScrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(7,8,10,0.52)" },
  header: { height: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between", position: "relative", zIndex: 3, elevation: 3 },
  headerLeading: { flexDirection: "row", alignItems: "center", gap: 10 },
  headerButton: { width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 21, backgroundColor: isDark ? "rgba(255,255,255,0.075)" : "rgba(255,255,255,0.52)", borderWidth: 1, borderColor: isDark ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.82)" },
  brand: { flexDirection: "row", alignItems: "center", gap: 9 },
  brandLogo: { width: 30, height: 30, borderRadius: 9 },
  brandName: { color: colors.text, fontSize: 15, fontWeight: "800", letterSpacing: -0.3 },
  headerCopy: { position: "absolute", left: 52, right: 52, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 3 },
  overline: { color: colors.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1.7 },
  headerTitle: { color: colors.muted, fontSize: 12, lineHeight: 16, fontWeight: "600", includeFontPadding: false, textAlign: "center" },
  main: { flex: 1, minHeight: 0, alignSelf: "stretch", justifyContent: "space-between", paddingTop: 8, paddingBottom: 6, zIndex: 1 },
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
  trackInfo: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 4 },
  trackTitle: { color: colors.text, fontSize: 21, lineHeight: 27, fontWeight: "800", letterSpacing: -0.55 },
  artist: { color: colors.muted, fontSize: 13, marginTop: 4 },
  qualityBadge: { alignSelf: "flex-start", marginTop: 7, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, backgroundColor: colors.surfaceSoft, borderWidth: 1, borderColor: colors.border },
  qualityText: { color: colors.muted, fontSize: 10, fontWeight: "700", letterSpacing: 0.35 },
  like: { padding: 8 },
  progressArea: { marginTop: 12 },
  externalPlayback: { marginTop: 24, minHeight: 92, alignItems: "center", justifyContent: "center", gap: 10 },
  externalPlaybackHeader: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  externalPlaybackText: { color: colors.muted, fontSize: 10 },
  externalDurationPanel: { alignItems: "center", gap: 3, paddingHorizontal: 22, paddingVertical: 10, borderRadius: 14, backgroundColor: isDark ? "rgba(255,255,255,0.065)" : "rgba(255,255,255,0.52)", borderWidth: 1, borderColor: colors.border },
  externalDurationLabel: { color: colors.subtle, fontSize: 8, fontWeight: "800", letterSpacing: 1.5 },
  externalDuration: { color: colors.text, fontSize: 20, fontWeight: "700", fontVariant: ["tabular-nums"] },
  externalPlaybackHint: { color: colors.subtle, fontSize: 9, textAlign: "center" },
  progressTrack: { height: 4, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.28)", overflow: "hidden", position: "relative" },
  progressTrackClassic: { height: 4, borderRadius: 4 },
  progressTrackWaveform: { height: 34, backgroundColor: "transparent", justifyContent: "center" },
  waveformBars: { width: "100%", height: 34, flexDirection: "row", alignItems: "center", justifyContent: "space-between", position: "relative" },
  waveformBar: { width: 3, borderRadius: 3 },
  waveformThumb: { position: "absolute", width: 7, height: 7, borderRadius: 4, top: 13, marginLeft: -3.5, borderWidth: 1, borderColor: "#FFFFFF" },
  progressHitArea: { position: "absolute", top: -14, bottom: -14, left: 0, right: 0 },
  progressFill: { height: 4, backgroundColor: "#FFFFFF", borderRadius: 4 },
  progressFillClassic: { height: 4, borderRadius: 4 },
  progressThumb: { position: "absolute", width: 12, height: 12, borderRadius: 6, backgroundColor: colors.text, top: -4, marginLeft: -6, borderWidth: 2, borderColor: colors.accent },
  progressThumbClassic: { width: 14, height: 14, borderRadius: 7, top: -3, marginLeft: -7 },
  timeRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 8 },
  time: { color: colors.subtle, fontSize: 12, lineHeight: 16, minWidth: 44, flexShrink: 0, fontVariant: ["tabular-nums"] },
  timeRight: { textAlign: "right", alignSelf: "flex-end" },
  status: { color: colors.muted, fontSize: 10, textAlign: "center", marginTop: 12 },
  error: { color: colors.danger, fontSize: 10, textAlign: "center", marginTop: 12 },
  controls: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 58, marginTop: 22, paddingHorizontal: 8, minHeight: 66 },
  skipButton: { width: 48, height: 56, alignItems: "center", justifyContent: "center" },
  play: { width: 52, height: 56, alignItems: "center", justifyContent: "center" },
  transportOptions: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 22, marginTop: 4 },
  extraControls: { flexDirection: "row", justifyContent: "center", gap: 10, marginTop: 10, flexShrink: 0 },
  extraButton: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 11, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.075)", borderWidth: 1, borderColor: "rgba(255,255,255,0.14)" },
  extraText: { color: colors.text, fontSize: 10, fontWeight: "700" },
  videoSwitchButton: { alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, minHeight: 32, paddingHorizontal: 13, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSoft },
  videoSwitchText: { color: colors.text, fontSize: 11, fontWeight: "700" },
  bottomGlass: { width: "100%", maxWidth: 420, height: 64, flexShrink: 0, alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "space-around", marginBottom: 8, paddingHorizontal: 6, borderRadius: 0, overflow: "visible", borderWidth: 0, borderColor: "transparent", backgroundColor: "transparent", shadowOpacity: 0, shadowRadius: 0, shadowOffset: { width: 0, height: 0 }, elevation: 0 },
  bottomPillAction: { flex: 1, height: 50, marginHorizontal: 3, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  bottomPillActionPressed: { backgroundColor: "rgba(255,255,255,0.17)", transform: [{ scale: 0.94 }] },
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
