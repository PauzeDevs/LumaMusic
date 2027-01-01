import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { goBackOr } from "../components/navigation";
import { LumaWordmark } from "../components/LumaWordmark";
import { router } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Animated, Easing, Image, ImageBackground, Linking, Modal, Pressable, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { AppDialog, type AppDialogAction } from "../components/AppDialog";
import { LinearGradient } from "expo-linear-gradient";
import ViewShot, { captureRef } from "react-native-view-shot";
import * as Sharing from "expo-sharing";
import * as Clipboard from "expo-clipboard";
import { buildLyricShareText, contiguousSelection } from "../services/lyricSelection";
import { SafeAreaView } from "react-native-safe-area-context";
import { Artwork } from "../components/Artwork";
import { AudioQualityBadge } from "../components/AudioQualityBadge";
import { PageEntrance } from "../components/PageEntrance";
import { getLyrics, getLyricSeekPosition, preferSyncedLyrics, stableActiveLyricIndex, type LyricLine as LyricLineData, type LyricsState } from "../services/lyrics";
import { artworkUrlForSize, bestArtworkUrl } from "../services/artworkUrl";
import { translateLyricLines } from "../services/lyricsTranslation";
import { usePlayerStore } from "../store/player";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";
import { usePreferencesStore } from "../store/preferences";
import { useAudioEngine } from "../providers/AudioPlayerProvider";

export default function LyricsScreen() {
  const { colors, blurTint } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const lyricsProvider = usePreferencesStore((state) => state.lyricsProvider);
  const setLyricsProvider = usePreferencesStore((state) => state.setLyricsProvider);
  const lyricsSyncOffsetMs = usePreferencesStore((state) => state.lyricsSyncOffsetMs);
  const setLyricsSyncOffsetMs = usePreferencesStore((state) => state.setLyricsSyncOffsetMs);
  const track = usePlayerStore((state) => state.displayTrack ?? state.currentTrack);
  const { seekTo } = useAudioEngine();
  const position = usePlayerStore((state) => state.playbackPosition);
  const adjustedPosition = position - lyricsSyncOffsetMs / 1000;
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const [lyrics, setLyrics] = useState<LyricsState>({ status: "unconfigured" });
  const [translationLanguage, setTranslationLanguage] = useState<string | null>(null);
  const [translatedLines, setTranslatedLines] = useState<string[] | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<number | null>(null);
  const [selectedLines, setSelectedLines] = useState<number[]>([]);
  const [sharePreviewOpen, setSharePreviewOpen] = useState(false);
  // Menus with >3 options use the custom sheet: Android Alert may truncate
  // extra buttons, which would hide languages/providers entirely.
  const [menuDialog, setMenuDialog] = useState<{ title: string; message?: string; actions: AppDialogAction[] } | null>(null);
  // Auto-scroll hold: once the user drags, auto-scroll stops fighting them
  // until they tap "Back to current line" (or the track changes).
  const [scrollHeld, setScrollHeld] = useState(false);
  const scrollHeldRef = useRef(false);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // Share-card artwork load state, keyed by URI so a previous track's load
  // can never green-light capturing this track's still-blank artwork.
  const [cardArtworkState, setCardArtworkState] = useState<{ uri: string; status: "loaded" | "failed" } | null>(null);
  const lyricCardRef = useRef<never>(null);
  const scrollRef = useRef<ScrollView>(null);
  const lyricsRequestId = useRef(0);
  const lineOffsets = useRef<number[]>([]);
  const scrollViewportHeight = useRef(0);
  const activeLineProgress = useRef(new Animated.Value(1)).current;
  const isSynced = lyrics.status === "available" && lyrics.lines.some((line) => line.time !== null);
  const prevActiveRef = useRef(-1);
  const activeIndex = useMemo(() => {
    if (lyrics.status !== "available") { prevActiveRef.current = -1; return -1; }
    const active = stableActiveLyricIndex(lyrics.lines, adjustedPosition, prevActiveRef.current);
    prevActiveRef.current = active;
    return active;
  }, [lyrics, adjustedPosition]);

  const activeWordIndex = useMemo(() => {
    if (lyrics.status !== "available" || activeIndex < 0) return -1;
    const words = lyrics.lines[activeIndex]?.words;
    if (!words?.length) return -1;
    let active = -1;
    words.forEach((word, index) => { if (word.time <= adjustedPosition) active = index; });
    return active;
  }, [lyrics, activeIndex, adjustedPosition]);

  // Selection/share state is index-based into the previous track's lines;
  // carrying it across a track change would share lines from the new song
  // that the user never picked. Reset everything track-scoped on change.
  useEffect(() => {
    setSelectionAnchor(null);
    setSelectedLines([]);
    setSharePreviewOpen(false);
    setTranslatedLines(null);
    setTranslationError(null);
    lineOffsets.current = [];
  }, [track?.id]);

  useEffect(() => {
    const requestId = ++lyricsRequestId.current;
    if (!track) {
      setLyrics({ status: "not_found" });
      return () => {
        if (lyricsRequestId.current === requestId) lyricsRequestId.current += 1;
      };
    }
    scrollHeldRef.current = false;
    setScrollHeld(false);
    setLyrics((prev) => prev.status === "available" ? prev : { status: "loading" });
    getLyrics(track, lyricsProvider).then((result) => {
      if (lyricsRequestId.current === requestId) setLyrics((prev) => preferSyncedLyrics(prev, result));
    }).catch(() => {
      if (lyricsRequestId.current === requestId) setLyrics({ status: "error" });
    });
    return () => {
      if (lyricsRequestId.current === requestId) lyricsRequestId.current += 1;
    };
  }, [track?.id, lyricsProvider]);

  useEffect(() => {
    if (activeIndex >= 0) {
      activeLineProgress.stopAnimation();
      if (motionStyle === "off") {
        activeLineProgress.setValue(1);
      } else {
        // Never fade from 0: the active line vanished on every change.
        activeLineProgress.setValue(0.55);
        Animated.timing(activeLineProgress, {
          toValue: 1,
          duration: motionStyle === "subtle" ? 160 : 260,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true
        }).start();
      }
      if (scrollHeldRef.current) return;
      const lineTop = lineOffsets.current[activeIndex];
      if (lineTop !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, lineTop - scrollViewportHeight.current * 0.43), animated: motionStyle !== "off" });
    }
  }, [activeIndex, activeLineProgress, motionStyle]);

  const retry = () => {
    if (!track) return;
    const requestId = ++lyricsRequestId.current;
    setLyrics({ status: "loading" });
    getLyrics(track, lyricsProvider).then((result) => {
      if (lyricsRequestId.current === requestId) setLyrics(result);
    }).catch(() => {
      if (lyricsRequestId.current === requestId) setLyrics({ status: "error" });
    });
  };
  const chooseProvider = () => {
    const options = [
      { text: "Auto · Best available", value: "auto" as const },
      { text: "LRCLIB · Synced-first", value: "lrclib" as const },
      { text: "Lyrics.ovh · Plain-text fallback", value: "lyrics-ovh" as const }
    ];
    setMenuDialog({
      title: "Lyrics provider",
      message: "Choose which source LumaMusic should try first.",
      actions: [
        ...options.map((option) => ({ label: option.text, selected: lyricsProvider === option.value, onPress: () => { setMenuDialog(null); setLyricsProvider(option.value); } })),
        { label: "Cancel", quiet: true, onPress: () => setMenuDialog(null) }
      ]
    });
  };
  const openAttribution = () => {
    if (lyrics.status === "available" && lyrics.attribution?.url) void Linking.openURL(lyrics.attribution.url).catch(() => undefined);
  };

  useEffect(() => {
    if (!translationLanguage || lyrics.status !== "available") {
      setTranslatedLines(null);
      setTranslationError(null);
      return;
    }
    const controller = new AbortController();
    setTranslatedLines(null);
    setTranslationError(null);
    translateLyricLines(lyrics.lines, translationLanguage, controller.signal, { songKey: track?.id ?? track?.title ?? "shared" })
      .then(setTranslatedLines)
      .catch((error) => { if (!controller.signal.aborted) setTranslationError(error instanceof Error ? error.message : "Translation unavailable. Try again later."); });
    return () => controller.abort();
  }, [lyrics, translationLanguage, track?.id, track?.title]);

  const chooseTranslation = () => {
    const options = [
      { text: "Off · Original lyrics", value: null },
      { text: "Hindi", value: "hi" },
      { text: "Punjabi", value: "pa" },
      { text: "English", value: "en" },
      { text: "Spanish", value: "es" },
      { text: "French", value: "fr" },
      { text: "German", value: "de" },
      { text: "Arabic", value: "ar" }
    ] as const;
    setMenuDialog({
      title: "Translate lyrics",
      message: "Translated lines appear under the originals. Lyric text is sent to a translation service; timing stays unchanged.",
      actions: [
        ...options.map((option) => ({
          label: option.text,
          selected: translationLanguage === option.value,
          onPress: () => { setMenuDialog(null); setTranslationLanguage(option.value); }
        })),
        { label: "Cancel", quiet: true, onPress: () => setMenuDialog(null) }
      ]
    });
  };

  const selectedTexts = lyrics.status === "available" ? selectedLines.map((i) => lyrics.lines[i]?.text ?? "").filter(Boolean) : [];
  const toggleSelectLine = (index: number) => {
    if (lyrics.status !== "available") return;
    if (selectionAnchor === null) { setSelectionAnchor(index); setSelectedLines([index]); return; }
    setSelectedLines(contiguousSelection(selectionAnchor, index, lyrics.lines.length));
  };
  const clearSelection = () => { setSelectionAnchor(null); setSelectedLines([]); };
  const selectedSet = useMemo(() => new Set(selectedLines), [selectedLines]);
  // Stable line callbacks (via refs) so memoized lines are not invalidated
  // by the per-tick position re-render of this screen.
  const lineActionRef = useRef({ selectionAnchor, toggleSelectLine, seekTo, lyricsSyncOffsetMs });
  lineActionRef.current = { selectionAnchor, toggleSelectLine, seekTo, lyricsSyncOffsetMs };
  const onPressLine = useCallback((index: number, time: number | null) => {
    const action = lineActionRef.current;
    if (action.selectionAnchor !== null) { action.toggleSelectLine(index); return; }
    const seekPosition = getLyricSeekPosition(time, action.lyricsSyncOffsetMs);
    if (seekPosition !== null) void action.seekTo(seekPosition);
  }, []);
  const onLongPressLine = useCallback((index: number) => { lineActionRef.current.toggleSelectLine(index); }, []);
  const onLayoutLine = useCallback((index: number, y: number) => { lineOffsets.current[index] = y; }, []);
  const shareLyricImage = async () => {
    if (!track || !selectedTexts.length || !cardArtworkReady) return;
    try {
      const uri = await captureRef(lyricCardRef, { format: "png", quality: 1, result: "tmpfile", width: 1080, height: 1920 });
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: "image/png", dialogTitle: "Share lyrics", UTI: "public.png" });
      else await Share.share({ url: uri, title: "Share lyrics" });
    } catch {
      await Share.share({ message: buildLyricShareText(selectedTexts, track.title, track.artist) }).catch(() => undefined);
    }
  };
  const copyLyricText = async () => {
    if (!track || !selectedTexts.length) return;
    await Clipboard.setStringAsync(buildLyricShareText(selectedTexts, track.title, track.artist));
    Alert.alert("Copied", "Selected lyrics copied to clipboard.");
  };
  const activeLineStyle = { opacity: activeLineProgress.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }), transform: [{ scale: activeLineProgress.interpolate({ inputRange: [0, 1], outputRange: [0.975, 1] }) }] };
  const returnToCurrentLine = () => {
    scrollHeldRef.current = false;
    setScrollHeld(false);
    const lineTop = lineOffsets.current[activeIndex];
    if (lineTop !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, lineTop - scrollViewportHeight.current * 0.43), animated: motionStyle !== "off" });
  };
  // Explicit 9:16 card geometry (was width 100% + maxHeight 82%, which
  // distorted/clipped on short screens) and type that scales with how much
  // text was selected, so 6 long lines still fit the card.
  const cardWidth = Math.max(220, Math.min(windowWidth - 40, windowHeight * 0.78 * 9 / 16, 400));
  const cardHeight = cardWidth * 16 / 9;
  const selectedChars = selectedTexts.reduce((sum, text) => sum + text.length, 0);
  const cardFontSize = selectedTexts.length <= 2 && selectedChars <= 90 ? 34 : selectedTexts.length <= 4 && selectedChars <= 220 ? 29 : 24;
  const cardArtworkUri = track?.artwork ?? "";
  const cardArtworkStatus = cardArtworkState?.uri === cardArtworkUri ? cardArtworkState.status : null;
  const cardArtworkReady = !cardArtworkUri || cardArtworkStatus !== null;

  return (
    <PageEntrance>
    <ImageBackground source={track?.artwork ? { uri: artworkUrlForSize(track.artwork, 384) } : require("../assets/lumamusic-icon.png")} style={styles.backdrop} imageStyle={styles.backdropImage} blurRadius={34}>
      <View pointerEvents="none" style={styles.backdropScrim} />
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.topBar}>
        <Pressable onPress={() => goBackOr("/now-playing")} style={styles.iconButton} accessibilityRole="button" accessibilityLabel="Back to player"><Ionicons name="chevron-down" size={23} color={colors.text} /></Pressable>
        <View style={styles.topTitle}><Text style={styles.heading}>Lyrics</Text></View>
        <View style={styles.topActions}>
          <Pressable onPress={chooseTranslation} style={styles.iconButton} accessibilityLabel="Translate lyrics"><Ionicons name="language-outline" size={19} color={translationLanguage ? colors.accent : colors.muted} /></Pressable>
          <Pressable onPress={chooseProvider} style={styles.iconButton} accessibilityLabel="Choose lyrics provider"><Ionicons name="options-outline" size={20} color={colors.muted} /></Pressable>
        </View>
      </View>

      {track ? <View style={styles.trackCard}>
        <Artwork uri={track.artwork} size={48} radius={6} />
        <View style={styles.trackCopy}><Text numberOfLines={1} style={styles.trackTitle}>{track.title}</Text><Text numberOfLines={1} style={styles.artist}>{track.artist}</Text><AudioQualityBadge compact /></View>
        <View style={styles.livePill}><View style={[styles.liveDot, { opacity: isPlaying ? 1 : 0.45 }]} /><Text style={styles.liveText}>{isSynced ? (isPlaying ? "Synced" : "Paused") : "Not synced"}</Text></View>
      </View> : null}

      <View style={styles.lyricsSurface}>
        {lyrics.status === "loading" ? <View style={styles.centerState}><ActivityIndicator color={colors.accent} /><Text style={styles.stateTitle}>Finding your lyrics</Text><Text style={styles.stateBody}>Trying {lyricsProvider === "auto" ? "the best available source" : lyricsProvider === "lrclib" ? "LRCLIB first" : "Lyrics.ovh first"}.</Text></View> : null}
        {lyrics.status === "unconfigured" ? <View style={styles.centerState}><View style={styles.stateIcon}><Ionicons name="musical-notes" size={25} color={colors.accent} /></View><Text style={styles.stateTitle}>Lyrics are getting ready</Text><Text style={styles.stateBody}>LumaMusic checks the free LRCLIB catalogue for synced or plain lyrics. Some tracks may not be available yet.</Text></View> : null}
        {lyrics.status === "not_found" ? <View style={styles.centerState}><View style={styles.stateIcon}><Ionicons name="text-outline" size={25} color={colors.muted} /></View><Text style={styles.stateTitle}>Lyrics unavailable</Text><Text style={styles.stateBody}>No lyrics were found for this track in the available providers.</Text></View> : null}
        {lyrics.status === "restricted" ? <View style={styles.centerState}><View style={styles.stateIcon}><Ionicons name="lock-closed-outline" size={24} color={colors.muted} /></View><Text style={styles.stateTitle}>Not available here</Text><Text style={styles.stateBody}>Lyrics for this recording cannot be displayed in your region.</Text></View> : null}
        {lyrics.status === "error" ? <View style={styles.centerState}><View style={styles.stateIcon}><Ionicons name="cloud-offline-outline" size={25} color={colors.muted} /></View><Text style={styles.stateTitle}>Couldn't load lyrics</Text><Text style={styles.stateBody}>Check your connection and try again.</Text><Pressable onPress={retry} style={styles.retryButton}><Text style={styles.retryText}>Try again</Text></Pressable></View> : null}
        {lyrics.status === "available" ? <>
          <ScrollView ref={scrollRef} removeClippedSubviews={false} onLayout={(event) => { scrollViewportHeight.current = event.nativeEvent.layout.height; }} contentContainerStyle={styles.lyricList} showsVerticalScrollIndicator={false}
            onScrollBeginDrag={() => { if (isSynced) { scrollHeldRef.current = true; setScrollHeld(true); } }}>
            <View style={styles.topFadeSpace} />
            {lyrics.lines.map((line, index) => (
              <LyricLineRow
                key={`${line.time ?? "plain"}-${index}`}
                styles={styles}
                index={index}
                line={line}
                active={index === activeIndex}
                past={activeIndex >= 0 && index < activeIndex}
                selected={selectedSet.has(index)}
                plain={!isSynced}
                selecting={selectionAnchor !== null}
                activeWordIndex={index === activeIndex ? activeWordIndex : -1}
                translated={translatedLines?.[index] && translatedLines[index] !== line.text ? translatedLines[index] : undefined}
                activeLineStyle={index === activeIndex ? activeLineStyle : undefined}
                onPressLine={onPressLine}
                onLongPressLine={onLongPressLine}
                onLayoutLine={onLayoutLine}
              />
            ))}
            {translationError ? <Text style={styles.translationNotice}>Translation unavailable. Try again later.</Text> : null}
            {translationLanguage && !translatedLines && !translationError ? <Text style={styles.translationNotice}>Translating lyrics…</Text> : null}
            <View style={styles.bottomFadeSpace} />
          </ScrollView>
          {scrollHeld && isSynced ? <Pressable onPress={returnToCurrentLine} style={styles.returnPill} accessibilityRole="button" accessibilityLabel="Back to current line"><Ionicons name="locate-outline" size={15} color="#FFFFFF" /><Text style={styles.returnPillText}>Back to current line</Text></Pressable> : null}
          {translationLanguage && !translatedLines && !translationError ? <View style={styles.translationPill}><ActivityIndicator size="small" color="#FFFFFF" /><Text style={styles.translationPillText}>Translating lyrics…</Text></View> : null}
          {translationError ? <View style={styles.translationPill}><Text style={styles.translationPillText}>{translationError}</Text></View> : null}
          <View style={styles.providerFooter}>
            <Text style={styles.providerText}>{selectionAnchor !== null ? "Tap more lines to extend your selection (up to 6)" : "Tap a synced line to jump · long-press to share lyrics"}</Text>
            {isSynced ? <View style={styles.syncControlRow}>
              <Text style={styles.syncCaption}>SYNC OFFSET</Text>
              <View style={styles.syncControls}>
                <Pressable accessibilityLabel="Advance lyrics by 0.25 seconds" onPress={() => setLyricsSyncOffsetMs(lyricsSyncOffsetMs - 250)} style={styles.syncButton}><Ionicons name="remove" size={16} color={colors.text} /></Pressable>
                <Text style={styles.syncValue}>{lyricsSyncOffsetMs > 0 ? "+" : ""}{(lyricsSyncOffsetMs / 1000).toFixed(2)}s</Text>
                <Pressable accessibilityLabel="Delay lyrics by 0.25 seconds" onPress={() => setLyricsSyncOffsetMs(lyricsSyncOffsetMs + 250)} style={styles.syncButton}><Ionicons name="add" size={16} color={colors.text} /></Pressable>
                <Pressable accessibilityLabel="Reset lyric timing" onPress={() => setLyricsSyncOffsetMs(0)} style={styles.syncReset}><Text style={styles.syncResetText}>RESET</Text></Pressable>
              </View>
            </View> : null}
            <Text style={styles.providerText}>{lyrics.copyright ?? `Lyrics provided by ${lyrics.provider}`}</Text>
            {lyrics.attribution?.text ? <Pressable onPress={openAttribution}><Text style={styles.attribution}>{lyrics.attribution.text}</Text></Pressable> : null}
          </View>
        </> : null}
      </View>
      {selectedLines.length ? <View style={styles.bottomBar}>
        <Pressable onPress={clearSelection} style={styles.backToPlayer} accessibilityRole="button" accessibilityLabel="Cancel lyric selection"><Ionicons name="close" size={16} color={colors.text} /><Text style={styles.backText}>Cancel</Text></Pressable>
        <Pressable onPress={() => void copyLyricText()} style={styles.backToPlayer} accessibilityRole="button" accessibilityLabel="Copy selected lyrics"><Ionicons name="copy-outline" size={16} color={colors.text} /><Text style={styles.backText}>Copy</Text></Pressable>
        <Pressable onPress={() => setSharePreviewOpen(true)} style={styles.shareLyricsButton} accessibilityRole="button" accessibilityLabel="Share selected lyrics as image"><Ionicons name="share-outline" size={16} color="#FFFFFF" /><Text style={styles.shareLyricsText}>Share {selectedLines.length} {selectedLines.length === 1 ? "line" : "lines"}</Text></Pressable>
      </View> : <View style={styles.bottomBar}><Pressable onPress={() => goBackOr("/now-playing")} style={styles.backToPlayer}><Ionicons name="chevron-down" size={16} color={colors.text} /><Text style={styles.backText}>Back to player</Text></Pressable><Text style={styles.syncLabel}>{isSynced ? "Synced lyrics" : "Plain lyrics · not synced"}</Text></View>}
      <Modal visible={sharePreviewOpen && Boolean(track)} animationType="fade" onRequestClose={() => setSharePreviewOpen(false)}>
        <View style={styles.shareRoot}>
          <ViewShot ref={lyricCardRef} options={{ format: "png", quality: 1 }} style={[styles.lyricCard, { width: cardWidth, height: cardHeight }]}>
            {track?.artwork && cardArtworkStatus !== "failed" ? <Image source={{ uri: bestArtworkUrl(track.artwork) }} style={[StyleSheet.absoluteFill, { transform: [{ scale: 1.35 }] }]} blurRadius={55} onLoad={() => setCardArtworkState({ uri: track.artwork, status: "loaded" })} onError={() => setCardArtworkState({ uri: track.artwork, status: "failed" })} /> : null}
            <LinearGradient colors={["rgba(0,0,0,0.12)", "rgba(0,0,0,0.38)", "rgba(0,0,0,0.62)"]} locations={[0, 0.55, 1]} style={StyleSheet.absoluteFill} />
            <View style={styles.lyricInnerCard}>
              <View style={styles.lyricCardBody}>
                {selectedTexts.map((text, i) => <Text key={i} adjustsFontSizeToFit minimumFontScale={0.6} style={[styles.lyricCardLine, { fontSize: cardFontSize, lineHeight: Math.round(cardFontSize * 1.22) }]}>{text}</Text>)}
              </View>
              <View style={styles.lyricCardFooter}>
                {track?.artwork && cardArtworkStatus !== "failed" ? <Image source={{ uri: artworkUrlForSize(track.artwork, 192) }} style={styles.lyricCardArtwork} onLoad={() => setCardArtworkState({ uri: track.artwork, status: "loaded" })} onError={() => setCardArtworkState({ uri: track.artwork, status: "failed" })} /> : <View style={[styles.lyricCardArtwork, styles.lyricCardArtworkFallback]}><Ionicons name="musical-notes" size={26} color="#FFFFFF" /></View>}
                <View style={{ flex: 1 }}>
                  <Text style={styles.lyricCardTitle} numberOfLines={1}>{track?.title?.toUpperCase()}</Text>
                  <Text style={styles.lyricCardArtist} numberOfLines={1}>{track?.artist}</Text>
                </View>
              </View>
            </View>
            <View style={styles.lyricCardLogoPill}><LumaWordmark height={38} /></View>
          </ViewShot>
          <View style={styles.shareActions}>
            <Pressable onPress={() => void shareLyricImage()} disabled={!cardArtworkReady} style={[styles.shareLyricsButton, !cardArtworkReady && styles.shareButtonDisabled]} accessibilityRole="button" accessibilityLabel="Share lyric card image" accessibilityState={{ disabled: !cardArtworkReady }}><Ionicons name="share-outline" size={17} color="#FFFFFF" /><Text style={styles.shareLyricsText}>{cardArtworkReady ? "Share image" : "Loading artwork…"}</Text></Pressable>
            <Pressable onPress={() => void copyLyricText()} style={styles.backToPlayer} accessibilityRole="button" accessibilityLabel="Copy lyric text"><Text style={styles.backText}>Copy text</Text></Pressable>
            <Pressable onPress={() => setSharePreviewOpen(false)} style={styles.backToPlayer} accessibilityRole="button" accessibilityLabel="Close share preview"><Ionicons name="close" size={20} color="#FFFFFF" /></Pressable>
          </View>
        </View>
      </Modal>
      <AppDialog visible={menuDialog !== null} title={menuDialog?.title ?? ""} message={menuDialog?.message} actions={menuDialog?.actions ?? []} onDismiss={() => setMenuDialog(null)} />
    </SafeAreaView>
    </ImageBackground>
    </PageEntrance>
  );
}

type LyricsStyles = ReturnType<typeof createStyles>;

/**
 * One lyric line, memoized: the screen re-renders on every position tick,
 * but only the active/past/selected lines change props, so the rest of a
 * long lyric sheet does not re-render (or re-map its words) per tick.
 */
const LyricLineRow = memo(function LyricLineRow({ styles, index, line, active, past, selected, plain, selecting, activeWordIndex, translated, activeLineStyle, onPressLine, onLongPressLine, onLayoutLine }: {
  styles: LyricsStyles;
  index: number;
  line: LyricLineData;
  active: boolean;
  past: boolean;
  selected: boolean;
  plain: boolean;
  selecting: boolean;
  activeWordIndex: number;
  translated?: string;
  activeLineStyle?: object;
  onPressLine: (index: number, time: number | null) => void;
  onLongPressLine: (index: number) => void;
  onLayoutLine: (index: number, y: number) => void;
}) {
  const seekable = line.time !== null;
  return (
    <Animated.Text
      onLayout={(event) => onLayoutLine(index, event.nativeEvent.layout.y)}
      onPress={selecting || seekable ? () => onPressLine(index, line.time) : undefined}
      onLongPress={() => onLongPressLine(index)}
      accessibilityRole={seekable ? "button" : undefined}
      accessibilityLabel={seekable ? `Seek to lyric: ${line.text}` : undefined}
      accessibilityHint={seekable ? "Jumps playback to this line" : undefined}
      style={[styles.lyricLine, plain ? styles.plainLine : null, active ? [styles.activeLine, activeLineStyle] : null, past ? styles.pastLine : null, selected ? styles.selectedLine : null]}
    >
      {active && line.words?.length
        ? line.words.map((word, wordIndex) => <Text key={`${word.time}-${wordIndex}`} style={wordIndex === activeWordIndex ? styles.activeWord : undefined}>{word.text}</Text>)
        : line.text}
      {translated ? <Text style={styles.translatedLine}>{"\n"}{translated}</Text> : null}
    </Animated.Text>
  );
});

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "#090A0D" },
  backdropImage: { opacity: 0.62, transform: [{ scale: 1.12 }] },
  backdropScrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(7,8,12,0.78)" },
  safe: { flex: 1, backgroundColor: "transparent", paddingHorizontal: 22 },
  topBar: { height: 58, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  iconButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  topTitle: { alignItems: "center", gap: 2 },
  topActions: { flexDirection: "row", alignItems: "center", gap: 7 },
  eyebrow: { color: "rgba(255,255,255,0.62)", fontSize: 8, fontWeight: "800", letterSpacing: 2 },
  heading: { color: "#FFFFFF", fontSize: 17, fontWeight: "600" },
  trackCard: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 10, marginBottom: 10, paddingVertical: 8, backgroundColor: "transparent" },
  trackCopy: { flex: 1, gap: 1 },
  trackTitle: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },
  artist: { color: "rgba(255,255,255,0.62)", fontSize: 13 },
  livePill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.09)" },
  liveDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: "#B7E4C7" },
  liveText: { color: "rgba(255,255,255,0.68)", fontSize: 12, fontWeight: "500" },
  lyricsSurface: { flex: 1, overflow: "hidden", backgroundColor: "transparent" },
  centerState: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 34 },
  stateIcon: { width: 58, height: 58, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.08)", alignItems: "center", justifyContent: "center", marginBottom: 18, borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  stateTitle: { color: "#FFFFFF", fontSize: 20, fontWeight: "600", textAlign: "center" },
  stateBody: { color: "rgba(255,255,255,0.66)", fontSize: 15, lineHeight: 20, textAlign: "center", marginTop: 8, maxWidth: 300 },
  retryButton: { marginTop: 18, borderRadius: 18, paddingHorizontal: 18, minHeight: 48, justifyContent: "center", backgroundColor: "rgba(255,255,255,0.12)" },
  retryText: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
  lyricList: { paddingHorizontal: 4 },
  topFadeSpace: { height: 190 },
  bottomFadeSpace: { height: 240 },
  lyricLine: { width: "100%", color: "rgba(255,255,255,0.52)", fontSize: 28, lineHeight: 35, fontWeight: "700", letterSpacing: -0.4, marginBottom: 24, textAlign: "left" },
  activeLine: { color: "#FFFFFF", textShadowColor: "rgba(255,255,255,0.22)", textShadowRadius: 16 },
  activeWord: { color: "#FFFFFF", textShadowColor: "rgba(255,255,255,0.55)", textShadowRadius: 18 },
  selectedLine: { color: "#FFFFFF", backgroundColor: "rgba(250,45,72,0.28)", borderRadius: 8, overflow: "hidden" },
  shareLyricsButton: { flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: "#FA2D48", borderRadius: 999, paddingHorizontal: 16, minHeight: 48 },
  shareLyricsText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700" },
  shareRoot: { flex: 1, backgroundColor: "#000000", alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  lyricCard: { borderRadius: 28, overflow: "hidden", backgroundColor: "#1C1C1E", padding: 22, justifyContent: "center" },
  lyricCardArtworkFallback: { backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center" },
  shareButtonDisabled: { opacity: 0.5 },
  plainLine: { color: "rgba(255,255,255,0.92)" },
  returnPill: { position: "absolute", alignSelf: "center", bottom: 92, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(28,28,30,0.92)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.28)", borderRadius: 999, paddingHorizontal: 14, minHeight: 38, zIndex: 3 },
  returnPillText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
  lyricInnerCard: { backgroundColor: "rgba(0,0,0,0.34)", borderRadius: 22, padding: 22, gap: 26 },
  lyricCardBody: { gap: 12 },
  lyricCardLine: { color: "#FFFFFF", fontSize: 30, lineHeight: 36, fontWeight: "800", letterSpacing: -0.5 },
  lyricCardFooter: { flexDirection: "row", alignItems: "center", gap: 12 },
  lyricCardArtwork: { width: 64, height: 64, borderRadius: 8 },
  lyricCardTitle: { color: "#FFFFFF", fontSize: 17, fontWeight: "700" },
  lyricCardArtist: { color: "rgba(255,255,255,0.75)", fontSize: 15, marginTop: 2 },
  lyricCardLogoPill: { position: "absolute", right: 18, bottom: 18 },
  lyricCardLogo: { width: 104, height: 21 },
  shareActions: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 20 },
  translatedLine: { color: "rgba(255,255,255,0.78)", fontSize: 18, lineHeight: 24, fontWeight: "600", letterSpacing: 0, textAlign: "left" },
  translationPill: { position: "absolute", alignSelf: "center", bottom: 96, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(28,28,30,0.94)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.28)", borderRadius: 999, paddingHorizontal: 14, minHeight: 38, zIndex: 3 },
  translationPillText: { color: "#FFFFFF", fontSize: 13, fontWeight: "600" },
  translationNotice: { color: "rgba(255,255,255,0.52)", fontSize: 10, textAlign: "center", paddingVertical: 8 },
  pastLine: { color: "rgba(255,255,255,0.42)" },
  providerFooter: { paddingHorizontal: 10, paddingVertical: 12, backgroundColor: "rgba(8,9,13,0.26)" },
  syncControlRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 9 },
  syncCaption: { color: "rgba(255,255,255,0.66)", fontSize: 10, fontWeight: "800", letterSpacing: 1.2 },
  syncControls: { flexDirection: "row", alignItems: "center", gap: 9 },
  syncButton: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.11)" },
  syncValue: { color: "#FFFFFF", fontSize: 13, fontWeight: "700", minWidth: 43, textAlign: "center", fontVariant: ["tabular-nums"] },
  syncReset: { paddingHorizontal: 10, minHeight: 48, justifyContent: "center" },
  syncResetText: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 0.8 },
  providerText: { color: "rgba(255,255,255,0.66)", fontSize: 11, textAlign: "center" },
  attribution: { color: "#FFFFFF", fontSize: 10, textAlign: "center", marginTop: 5, fontWeight: "600" },
  bottomBar: { height: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  backToPlayer: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 48, paddingHorizontal: 4 },
  backText: { color: "rgba(255,255,255,0.75)", fontSize: 15, fontWeight: "500" },
  syncLabel: { color: "rgba(255,255,255,0.5)", fontSize: 13, fontWeight: "400" }
}); }
