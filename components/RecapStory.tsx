import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { LinearGradient } from "expo-linear-gradient";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo, Animated, Easing, Image, Modal, PanResponder, Pressable,
  Share, StyleSheet, Text, View, useWindowDimensions
} from "react-native";
import ViewShot, { captureRef } from "react-native-view-shot";
import type { RecapCard } from "../services/recapCards";
import { gradientForCard, relativeLuminance, type RecapCardTheme } from "../services/recapTheme";
import { usePreferencesStore } from "../store/preferences";
import { LumaWordmark } from "./LumaWordmark";

/**
 * Re'cap story player: original Wrapped-style decoration (bold type,
 * artwork-tinted gradients, sticker shapes) built from plain RN views.
 * Card colours come only from services/recapTheme tokens.
 *
 * Navigation: tap right/left, swipe, or auto-advance (paused while the
 * finger is held down, while sharing, and entirely when motion is off).
 * Share capture first settles every animation and waits for artwork to
 * load, so the 1080x1920 image matches the finished on-screen card.
 */

const AUTO_ADVANCE_MS = 5200;
const GHOST_WORDS: Record<string, string> = {
  intro: "RE'CAP", minutes: "MINUTES", "top-song": "ON REPEAT", "top-songs": "TOP 5",
  "top-artist": "NUMBER ONE", "top-artists": "HEAVY ROTATION", "top-album": "FULL ALBUM",
  days: "EVERY DAY", genre: "YOUR SOUND", share: "RE'CAP"
};

type Props = {
  visible: boolean;
  cards: RecapCard[];
  periodLabel: string;
  onClose: () => void;
  /** Text recap used when image capture/share is unavailable. */
  onShareFallback: () => Promise<void>;
  /** True while the top artist's photo is still resolving; capture waits. */
  artistImagePending?: boolean;
};

export function RecapStory({ visible, cards, periodLabel, onClose, onShareFallback, artistImagePending }: Props) {
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [index, setIndex] = useState(0);
  const [holding, setHolding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [settled, setSettled] = useState(false);
  const [countDisplay, setCountDisplay] = useState<number | null>(null);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const cardRef = useRef<never>(null);
  // Load state per image URI: sharing waits for this card's artwork (and
  // its blurred background wash) instead of capturing a blank rectangle,
  // and a failed artist photo swaps to its fallback cover.
  const [imageState, setImageState] = useState<Record<string, "loaded" | "failed">>({});
  const pressStartedAt = useRef(0);
  const segmentElapsed = useRef(0);

  const entrance = useRef(new Animated.Value(0)).current;
  const countAnim = useRef(new Animated.Value(0)).current;
  const segmentAnim = useRef(new Animated.Value(0)).current;

  const motionOff = motionStyle === "off" || reduceMotion;
  const card = cards[Math.min(index, Math.max(0, cards.length - 1))];
  const theme = useMemo(
    () => (card ? gradientForCard(card.kind, { artwork: card.backgroundArtwork || card.artwork, artworkColours: card.artworkColours }) : null),
    [card]
  );
  // True 9:16 card that always fits with the controls underneath.
  const cardWidth = Math.max(260, Math.min(windowWidth - 32, (windowHeight - 210) * (9 / 16), 420));
  const cardHeight = cardWidth * (16 / 9);
  const scale = cardWidth / 360;

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (mounted) setReduceMotion(enabled); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => { mounted = false; subscription.remove(); };
  }, []);

  const goTo = useCallback((next: number) => {
    segmentElapsed.current = 0;
    segmentAnim.setValue(0);
    setSettled(false);
    setIndex(Math.max(0, Math.min(next, cards.length - 1)));
  }, [cards.length, segmentAnim]);

  useEffect(() => {
    if (visible) { setIndex(0); segmentElapsed.current = 0; segmentAnim.setValue(0); setSettled(false); }
  }, [visible, segmentAnim]);

  useEffect(() => {
    if (index > cards.length - 1 && cards.length > 0) setIndex(cards.length - 1);
  }, [index, cards.length]);

  // Entrance + count-up per card. Settled (share capture) and reduced
  // motion jump straight to the final frame.
  useEffect(() => {
    if (!visible || !card) return;
    entrance.stopAnimation();
    countAnim.stopAnimation();
    if (motionOff || settled) {
      entrance.setValue(1);
      setCountDisplay(card.value ?? null);
      return;
    }
    entrance.setValue(0);
    const entranceAnim = Animated.timing(entrance, {
      toValue: 1, duration: motionStyle === "subtle" ? 300 : 560,
      easing: Easing.out(Easing.cubic), useNativeDriver: true
    });
    entranceAnim.start();
    let countListener: string | undefined;
    let countTiming: Animated.CompositeAnimation | undefined;
    if (card.value !== undefined) {
      setCountDisplay(0);
      countAnim.setValue(0);
      countListener = countAnim.addListener(({ value }) => {
        setCountDisplay(Math.round((card.value as number) * value));
      });
      countTiming = Animated.timing(countAnim, {
        toValue: 1, duration: 950, easing: Easing.out(Easing.quad), useNativeDriver: false
      });
      countTiming.start();
    } else {
      setCountDisplay(null);
    }
    return () => {
      entranceAnim.stop();
      countTiming?.stop();
      if (countListener) countAnim.removeListener(countListener);
    };
  }, [visible, card, motionOff, motionStyle, settled, entrance, countAnim]);

  // Auto-advance with a filling progress segment. Holding a finger down,
  // sharing, or motion-off pauses it; the last card simply stays.
  useEffect(() => {
    if (!visible || !card || motionOff || holding || sharing) {
      segmentAnim.stopAnimation((value) => { segmentElapsed.current = value * AUTO_ADVANCE_MS; });
      return;
    }
    const remaining = Math.max(0, AUTO_ADVANCE_MS - segmentElapsed.current);
    const anim = Animated.timing(segmentAnim, {
      toValue: 1, duration: remaining, easing: Easing.linear, useNativeDriver: false
    });
    anim.start(({ finished }) => {
      if (finished && index < cards.length - 1) goTo(index + 1);
    });
    return () => anim.stop();
  }, [visible, card, motionOff, holding, sharing, index, cards.length, segmentAnim, goTo]);

  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, gesture) =>
      Math.abs(gesture.dx) > 28 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.4,
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dx <= -48) goToRef.current(indexRef.current + 1);
      else if (gesture.dx >= 48) goToRef.current(indexRef.current - 1);
    }
  })).current;
  const indexRef = useRef(index);
  indexRef.current = index;
  const goToRef = useRef(goTo);
  goToRef.current = goTo;

  const markImage = useCallback((uri: string | undefined, status: "loaded" | "failed") => {
    if (!uri) return;
    setImageState((previous) => previous[uri] === status ? previous : { ...previous, [uri]: status });
  }, []);

  // Foreground artwork, swapping to the fallback (song cover) if the
  // artist photo itself fails to load.
  const foregroundUri = card?.artwork && imageState[card.artwork] !== "failed"
    ? card.artwork
    : card?.fallbackArtwork && imageState[card.fallbackArtwork] !== "failed"
      ? card.fallbackArtwork
      : undefined;
  const backgroundUri = card?.backgroundArtwork && imageState[card.backgroundArtwork] !== "failed"
    ? card.backgroundArtwork
    : undefined;
  const requiredUris = card ? [...new Set([
    card.backgroundArtwork,
    card.artwork,
    card.artwork && imageState[card.artwork] === "failed" ? card.fallbackArtwork : undefined,
    ...(card.artworks ?? []),
    ...(card.list ?? []).map((item) => item.artwork)
  ].filter((uri): uri is string => Boolean(uri)))] : [];
  const imagesReady = Boolean(card)
    && !(artistImagePending && (card?.kind === "top-artist" || card?.kind === "share"))
    && requiredUris.every((uri) => imageState[uri] !== undefined);

  const shareCardImage = async () => {
    if (!card || sharing || !imagesReady) return;
    setSharing(true);
    try {
      // Settle animations + count-up, then wait for this card's artwork so
      // the capture is the finished card, never a mid-animation frame.
      setSettled(true);
      entrance.setValue(1);
      if (card.value !== undefined) setCountDisplay(card.value);
      // Belt-and-braces: make sure the card's images are in the cache
      // before capture, without hanging forever on a dead URL.
      await Promise.race([
        Promise.all(requiredUris.map((uri) => Image.prefetch(uri).catch(() => false))),
        new Promise((resolve) => setTimeout(resolve, 3000))
      ]);
      await new Promise((resolve) => setTimeout(resolve, 160));
      const uri = await captureRef(cardRef, { format: "png", quality: 1, result: "tmpfile", width: 1080, height: 1920 });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: "image/png", dialogTitle: "Share your LumaMusic Re'cap", UTI: "public.png" });
      } else {
        await Share.share({ url: uri, title: "Your LumaMusic Re'cap" });
      }
    } catch {
      await onShareFallback();
    } finally {
      setSharing(false);
    }
  };

  if (!card || !theme) return null;
  const darkInk = relativeLuminance(theme.ink) < 0.5;
  const rowBg = darkInk ? "rgba(0,0,0,0.14)" : "rgba(255,255,255,0.15)";
  const fadeUp = (delaySlice: number) => ({
    opacity: entrance.interpolate({
      inputRange: [delaySlice, Math.min(1, delaySlice + 0.45)], outputRange: [0, 1], extrapolate: "clamp" as const
    }),
    transform: [{
      translateY: entrance.interpolate({
        inputRange: [delaySlice, Math.min(1, delaySlice + 0.45)],
        outputRange: [motionStyle === "subtle" ? 8 : 22, 0], extrapolate: "clamp" as const
      })
    }]
  });

  const eyebrowChip = (
    <View style={[styles.chip, { backgroundColor: theme.chipBg }]}>
      <Text style={[styles.chipText, { color: theme.chipInk, fontSize: 13 * scale }]} numberOfLines={1}>
        {card.eyebrow.toUpperCase()}
      </Text>
    </View>
  );
  const sticker = card.detail ? (
    <View style={[styles.sticker, { backgroundColor: theme.accent }]}>
      <Text style={[styles.stickerText, { color: theme.onAccent, fontSize: 14 * scale }]} numberOfLines={1}>
        {card.detail}
      </Text>
    </View>
  ) : null;
  const heroArtwork = (size: number, rotate: string) => (
    <Animated.View style={{
      opacity: entrance,
      transform: [
        { scale: entrance.interpolate({ inputRange: [0, 1], outputRange: [motionStyle === "subtle" ? 1.02 : 1.09, 1] }) },
        { rotate }
      ]
    }}>
      {foregroundUri ? (
        <Image
          source={{ uri: foregroundUri }}
          style={{ width: size, height: size, borderRadius: 20, borderWidth: 6, borderColor: "#FFFFFF" }}
          resizeMode="cover"
          onLoad={() => markImage(foregroundUri, "loaded")}
          onError={() => markImage(foregroundUri, "failed")}
        />
      ) : (
        <View style={[styles.artworkFallback, { width: size, height: size, backgroundColor: theme.accent }]}>
          <Text style={{ color: theme.onAccent, fontSize: size * 0.42, fontWeight: "900" }}>
            {(card.headline.trim()[0] ?? "♪").toUpperCase()}
          </Text>
        </View>
      )}
    </Animated.View>
  );
  const headline = (fontSize: number, lines = 3) => (
    <Text
      style={[styles.headline, { color: theme.ink, fontSize: fontSize * scale, lineHeight: fontSize * 1.04 * scale }]}
      numberOfLines={lines}
      adjustsFontSizeToFit
      minimumFontScale={0.5}
    >
      {card.headline}
    </Text>
  );
  const subline = (
    <Text style={[styles.subline, { color: theme.subInk, fontSize: 16 * scale, lineHeight: 21 * scale }]} numberOfLines={3}>
      {card.subline}
    </Text>
  );

  const listRows = (card.list ?? []).map((item, rowIndex) => (
    <Animated.View key={item.title + rowIndex} style={[styles.listRow, { backgroundColor: rowBg, paddingVertical: 9 * scale }, fadeUp(0.12 + rowIndex * 0.09)]}>
      <Text style={[styles.rank, { color: theme.accent, fontSize: 22 * scale }]}>{rowIndex + 1}</Text>
      {item.artwork ? (
        <Image
          source={{ uri: item.artwork }} style={[styles.thumb, { width: 46 * scale, height: 46 * scale }]} resizeMode="cover"
          onLoad={() => markImage(item.artwork, "loaded")} onError={() => markImage(item.artwork, "failed")}
        />
      ) : (
        <View style={[styles.thumb, styles.thumbFallback, { backgroundColor: theme.accent, width: 46 * scale, height: 46 * scale }]}>
          <Text style={{ color: theme.onAccent, fontWeight: "900", fontSize: 17 * scale }}>
            {(item.title.trim()[0] ?? "♪").toUpperCase()}
          </Text>
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.listTitle, { color: theme.ink, fontSize: 16 * scale }]} numberOfLines={1}>{item.title}</Text>
        {item.subtitle ? (
          <Text style={[styles.listSub, { color: theme.subInk, fontSize: 13 * scale }]} numberOfLines={1}>{item.subtitle}</Text>
        ) : null}
      </View>
      {item.valueLabel ? (
        <Text style={[styles.listValue, { color: theme.subInk, fontSize: 13 * scale }]} numberOfLines={1}>{item.valueLabel}</Text>
      ) : null}
    </Animated.View>
  ));

  let body: React.ReactNode;
  switch (card.kind) {
    case "intro":
      body = (
        <View style={styles.bodyBottom}>
          <Animated.View style={fadeUp(0)}>{eyebrowChip}</Animated.View>
          <Animated.View style={fadeUp(0.08)}>
            <Text style={[styles.headline, { color: theme.ink, fontSize: 58 * scale, lineHeight: 60 * scale }]}>
              Your{"\n"}Re'cap{"\n"}is here
            </Text>
          </Animated.View>
          <Animated.View style={fadeUp(0.18)}>{subline}</Animated.View>
          {card.artworks?.length ? (
            <Animated.View style={[styles.collage, fadeUp(0.26)]}>
              {card.artworks.map((uri, i) => (
                <Image
                  key={uri} source={{ uri }} resizeMode="cover"
                  style={[styles.collageArt, {
                    width: cardWidth * 0.24, height: cardWidth * 0.24,
                    transform: [{ rotate: i % 2 ? "5deg" : "-5deg" }], zIndex: i
                  }]}
                  onLoad={() => markImage(uri, "loaded")} onError={() => markImage(uri, "failed")}
                />
              ))}
            </Animated.View>
          ) : null}
        </View>
      );
      break;
    case "minutes":
    case "days":
      body = (
        <View style={styles.bodyCenter}>
          <Animated.View style={fadeUp(0)}>{eyebrowChip}</Animated.View>
          <Animated.View style={fadeUp(0.06)}>
            <Text
              style={[styles.giantNumber, { color: theme.ink, fontSize: (card.kind === "minutes" ? 104 : 92) * scale, lineHeight: 108 * scale }]}
              numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.45}
            >
              {(countDisplay ?? card.value ?? 0).toLocaleString("en-IN")}
            </Text>
            <Text style={[styles.unit, { color: theme.ink, fontSize: 30 * scale }]} numberOfLines={2}>{card.unit}</Text>
          </Animated.View>
          {sticker ? <Animated.View style={fadeUp(0.16)}>{sticker}</Animated.View> : null}
          <Animated.View style={fadeUp(0.22)}>{subline}</Animated.View>
        </View>
      );
      break;
    case "top-song":
    case "top-album":
      body = (
        <View style={styles.bodyBottom}>
          <View style={styles.heroWrap}>{heroArtwork(cardWidth * 0.6, card.kind === "top-song" ? "-3deg" : "2deg")}</View>
          <Animated.View style={fadeUp(0.1)}>{eyebrowChip}</Animated.View>
          <Animated.View style={fadeUp(0.16)}>{headline(44)}</Animated.View>
          <Animated.View style={fadeUp(0.22)}>{subline}</Animated.View>
          {sticker ? <Animated.View style={fadeUp(0.28)}>{sticker}</Animated.View> : null}
        </View>
      );
      break;
    case "top-artist":
      body = (
        <View style={styles.bodyBottom}>
          <Animated.View style={fadeUp(0.08)}>{eyebrowChip}</Animated.View>
          <Animated.View style={fadeUp(0.14)}>{headline(52)}</Animated.View>
          <Animated.View style={fadeUp(0.2)}>{subline}</Animated.View>
          {sticker ? <Animated.View style={fadeUp(0.26)}>{sticker}</Animated.View> : null}
        </View>
      );
      break;
    case "top-songs":
    case "top-artists":
      body = (
        <View style={styles.bodyTop}>
          <Animated.View style={fadeUp(0)}>{eyebrowChip}</Animated.View>
          <Animated.View style={fadeUp(0.06)}>{headline(42, 2)}</Animated.View>
          <Animated.View style={fadeUp(0.1)}>{subline}</Animated.View>
          <View style={styles.list}>{listRows}</View>
        </View>
      );
      break;
    case "genre":
      body = (
        <View style={styles.bodyCenter}>
          <Animated.View style={fadeUp(0)}>{eyebrowChip}</Animated.View>
          {card.sharePercent !== undefined ? (
            <Animated.View style={[styles.genreRing, { borderColor: theme.accent, width: cardWidth * 0.52, height: cardWidth * 0.52, borderRadius: cardWidth * 0.26 }, fadeUp(0.08)]}>
              <Text style={[styles.genrePercent, { color: theme.ink, fontSize: 56 * scale }]}>
                {(countDisplay ?? card.sharePercent)}%
              </Text>
            </Animated.View>
          ) : (
            <Animated.View style={fadeUp(0.08)}>
              <Ionicons name="musical-notes" size={72 * scale} color={theme.accent} />
            </Animated.View>
          )}
          <Animated.View style={fadeUp(0.16)}>{headline(48, 2)}</Animated.View>
          <Animated.View style={fadeUp(0.22)}>{subline}</Animated.View>
        </View>
      );
      break;
    default: // share / finale
      body = (
        <View style={styles.bodyBottom}>
          <View style={styles.heroWrap}>{heroArtwork(cardWidth * 0.46, "-2deg")}</View>
          <Animated.View style={fadeUp(0.08)}>{eyebrowChip}</Animated.View>
          <Animated.View style={fadeUp(0.14)}>{headline(40, 2)}</Animated.View>
          <Animated.View style={[styles.statsGrid, fadeUp(0.2)]}>
            {(card.list ?? []).map((stat) => (
              <View key={stat.subtitle} style={[styles.statBox, { backgroundColor: rowBg }]}>
                <Text style={[styles.statValue, { color: theme.ink, fontSize: 24 * scale }]} numberOfLines={1} adjustsFontSizeToFit>
                  {stat.title}
                </Text>
                <Text style={[styles.statLabel, { color: theme.subInk, fontSize: 12 * scale }]} numberOfLines={1}>
                  {stat.subtitle}
                </Text>
              </View>
            ))}
          </Animated.View>
          <Animated.View style={fadeUp(0.26)}>{subline}</Animated.View>
        </View>
      );
  }

  const tapHandlers = (direction: 1 | -1) => ({
    onPressIn: () => { pressStartedAt.current = Date.now(); setHolding(true); },
    onPressOut: () => setHolding(false),
    onPress: () => {
      // A long hold pauses the story; releasing it must not also navigate.
      if (Date.now() - pressStartedAt.current > 350) return;
      if (direction === 1 && index >= cards.length - 1) onClose();
      else goTo(index + direction);
    }
  });

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose}>
      <View style={styles.root} {...swipe.panHandlers}>
        <ViewShot
          ref={cardRef}
          options={{ format: "png", quality: 1 }}
          style={[styles.card, { width: cardWidth, height: cardHeight }]}
        >
          <LinearGradient colors={theme.gradient} locations={[0, 0.55, 1]} style={StyleSheet.absoluteFill} />
          {backgroundUri && card.kind !== "top-artist" ? (
            <>
              <Image
                source={{ uri: backgroundUri }} style={[StyleSheet.absoluteFill, { opacity: 0.32 }]}
                resizeMode="cover" blurRadius={60}
                onLoad={() => markImage(backgroundUri, "loaded")} onError={() => markImage(backgroundUri, "failed")}
              />
              <LinearGradient
                colors={["rgba(0,0,0,0)", theme.gradient[2]]} locations={[0.3, 1]}
                style={StyleSheet.absoluteFill}
              />
            </>
          ) : null}
          {card.kind === "top-artist" && foregroundUri ? (
            <>
              <Animated.Image
                source={{ uri: foregroundUri }} resizeMode="cover"
                style={[styles.artistHero, {
                  opacity: entrance,
                  transform: [{ scale: entrance.interpolate({ inputRange: [0, 1], outputRange: [motionStyle === "subtle" ? 1.01 : 1.06, 1] }) }]
                }]}
                onLoad={() => markImage(foregroundUri, "loaded")} onError={() => markImage(foregroundUri, "failed")}
              />
              <LinearGradient
                colors={["rgba(0,0,0,0)", theme.gradient[2]]} locations={[0.32, 0.72]}
                style={StyleSheet.absoluteFill}
              />
            </>
          ) : null}
          {card.kind === "top-artist" && !foregroundUri ? (
            <View style={[styles.artistFallback, { backgroundColor: theme.accent }]}>
              <Text style={{ color: theme.onAccent, fontSize: cardWidth * 0.34, fontWeight: "900" }}>
                {(card.headline.trim()[0] ?? "♪").toUpperCase()}
              </Text>
            </View>
          ) : null}
          <Decorations theme={theme} scale={scale} />
          <Text
            style={[styles.ghost, { color: theme.ink, fontSize: 64 * scale }]}
            numberOfLines={1}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {GHOST_WORDS[card.kind] ?? "RE'CAP"}
          </Text>
          <View
            style={[styles.content, { padding: 24 * scale, paddingBottom: 64 * scale }]}
            accessible
            accessibilityLabel={`${card.eyebrow}. ${card.headline}. ${card.subline}`}
          >{body}</View>
          <View style={[styles.footer, { paddingHorizontal: 24 * scale, bottom: 20 * scale }]}>
            <Text style={[styles.footerPeriod, { color: theme.subInk, fontSize: 12 * scale }]} numberOfLines={1}>
              {periodLabel}
            </Text>
            <LumaWordmark height={36 * scale} />
          </View>
        </ViewShot>

        <View style={[styles.segments, { width: cardWidth }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {cards.map((entry, segmentIndex) => (
            <View key={entry.id} style={styles.segmentTrack}>
              {segmentIndex < index ? <View style={[styles.segmentFill, { width: "100%" }]} /> : null}
              {segmentIndex === index ? (
                <Animated.View style={[styles.segmentFill, {
                  width: motionOff ? "100%" : segmentAnim.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] })
                }]} />
              ) : null}
            </View>
          ))}
        </View>

        <Pressable
          style={styles.tapLeft} {...tapHandlers(-1)}
          accessibilityRole="button" accessibilityLabel="Previous card"
        />
        <Pressable
          style={styles.tapRight} {...tapHandlers(1)}
          accessibilityRole="button"
          accessibilityLabel={index >= cards.length - 1 ? "Close Re'cap" : "Next card"}
        />
        <Pressable onPress={onClose} style={styles.close} accessibilityRole="button" accessibilityLabel="Close Re'cap" hitSlop={8}>
          <Ionicons name="close" size={24} color="#FFFFFF" />
        </Pressable>
        <View style={styles.actions}>
          <Pressable
            onPress={() => void shareCardImage()} disabled={sharing || !imagesReady}
            style={[styles.share, (sharing || !imagesReady) && { opacity: 0.55 }]}
            accessibilityRole="button" accessibilityLabel="Share this Re'cap card as an image"
            accessibilityState={{ disabled: sharing || !imagesReady, busy: sharing }}
          >
            <Ionicons name="share-outline" size={19} color="#FFFFFF" />
            <Text style={styles.shareText}>{sharing ? "Preparing…" : imagesReady ? "Share to Stories" : "Loading artwork…"}</Text>
          </Pressable>
        </View>
        <Text style={styles.hint}>Tap or swipe · hold to pause · shares as a 9:16 image</Text>
      </View>
    </Modal>
  );
}

/** Pure-view decoration per card token: rings, stripes, dots, checker, burst, arc. */
function Decorations({ theme, scale }: { theme: RecapCardTheme; scale: number }) {
  const accent = theme.accent;
  const ink = theme.ink;
  let shapes: React.ReactNode = null;
  switch (theme.decoration) {
    case "rings":
      shapes = (
        <>
          <View style={[styles.ring, { top: -70 * scale, right: -60 * scale, width: 230 * scale, height: 230 * scale, borderRadius: 115 * scale, borderWidth: 26 * scale, borderColor: ink, opacity: 0.22 }]} />
          <View style={[styles.ring, { top: 90 * scale, right: -110 * scale, width: 200 * scale, height: 200 * scale, borderRadius: 100 * scale, borderWidth: 18 * scale, borderColor: accent, opacity: 0.5 }]} />
          <View style={[styles.ring, { bottom: 120 * scale, left: -90 * scale, width: 190 * scale, height: 190 * scale, borderRadius: 95 * scale, borderWidth: 20 * scale, borderColor: accent, opacity: 0.35 }]} />
        </>
      );
      break;
    case "stripes":
      shapes = (
        <View style={[styles.stripes, { top: -40 * scale, right: -70 * scale }]}>
          {[0, 1, 2, 3, 4].map((i) => (
            <View key={i} style={{ width: 260 * scale, height: 16 * scale, marginBottom: 14 * scale, backgroundColor: i % 2 ? accent : ink, opacity: i % 2 ? 0.55 : 0.2, transform: [{ rotate: "-24deg" }] }} />
          ))}
        </View>
      );
      break;
    case "dots":
      shapes = (
        <View style={[styles.dotGrid, { top: 26 * scale, right: 22 * scale }]}>
          {Array.from({ length: 24 }, (_, i) => (
            <View key={i} style={{ width: 9 * scale, height: 9 * scale, borderRadius: 5 * scale, margin: 5 * scale, backgroundColor: i % 3 === 0 ? accent : ink, opacity: i % 3 === 0 ? 0.8 : 0.3 }} />
          ))}
        </View>
      );
      break;
    case "checker":
      shapes = (
        <View style={[styles.checker, { top: 0 }]}>
          {Array.from({ length: 16 }, (_, i) => (
            <View key={i} style={{ flex: 1, height: 22 * scale, backgroundColor: i % 2 ? ink : "transparent", opacity: 0.85 }} />
          ))}
        </View>
      );
      break;
    case "arc":
      shapes = (
        <>
          <View style={[styles.ring, { bottom: -120 * scale, right: -80 * scale, width: 300 * scale, height: 300 * scale, borderRadius: 150 * scale, borderWidth: 30 * scale, borderColor: accent, opacity: 0.4 }]} />
          <View style={[styles.ring, { top: -60 * scale, left: -70 * scale, width: 180 * scale, height: 180 * scale, borderRadius: 90 * scale, borderWidth: 16 * scale, borderColor: ink, opacity: 0.18 }]} />
        </>
      );
      break;
    default: // burst
      shapes = (
        <View style={[styles.burst, { top: -90 * scale, right: -90 * scale, width: 280 * scale, height: 280 * scale }]}>
          {[0, 30, 60, 90, 120, 150].map((deg) => (
            <View key={deg} style={[styles.burstBar, { backgroundColor: accent, opacity: 0.4, transform: [{ rotate: `${deg}deg` }] }]} />
          ))}
          <View style={[styles.burstCore, { backgroundColor: ink, opacity: 0.25 }]} />
        </View>
      );
  }
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {shapes}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000000", alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  card: { borderRadius: 28, overflow: "hidden" },
  content: { flex: 1 },
  bodyBottom: { flex: 1, justifyContent: "flex-end", gap: 12 },
  bodyCenter: { flex: 1, justifyContent: "center", gap: 16 },
  bodyTop: { flex: 1, justifyContent: "flex-start", gap: 10, paddingTop: 18 },
  heroWrap: { alignItems: "center", marginBottom: 10 },
  artworkFallback: { borderRadius: 20, borderWidth: 6, borderColor: "#FFFFFF", alignItems: "center", justifyContent: "center" },
  artistHero: { position: "absolute", top: 0, left: 0, right: 0, height: "58%" },
  artistFallback: {
    position: "absolute", top: 56, alignSelf: "center", width: "62%", aspectRatio: 1,
    borderRadius: 999, alignItems: "center", justifyContent: "center"
  },
  chip: { alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, transform: [{ rotate: "-2deg" }] },
  chipText: { fontWeight: "900", letterSpacing: 0.6 },
  sticker: {
    alignSelf: "flex-start", paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999,
    borderWidth: 2, borderColor: "rgba(255,255,255,0.85)", transform: [{ rotate: "2deg" }],
    shadowColor: "#000000", shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 6
  },
  stickerText: { fontWeight: "900" },
  headline: { fontWeight: "900", letterSpacing: -1 },
  subline: { fontWeight: "600" },
  giantNumber: { fontWeight: "900", letterSpacing: -3 },
  unit: { fontWeight: "900", letterSpacing: -0.5, marginTop: 2 },
  collage: { flexDirection: "row", marginTop: 14, paddingLeft: 6 },
  collageArt: { borderRadius: 14, borderWidth: 4, borderColor: "#FFFFFF", marginLeft: -14 },
  list: { gap: 9, marginTop: 12 },
  listRow: { flexDirection: "row", alignItems: "center", gap: 11, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 9 },
  rank: { fontWeight: "900", width: 24, textAlign: "center" },
  thumb: { width: 46, height: 46, borderRadius: 10 },
  thumbFallback: { alignItems: "center", justifyContent: "center" },
  listTitle: { fontWeight: "800" },
  listSub: { marginTop: 1, fontWeight: "600" },
  listValue: { fontWeight: "700", fontVariant: ["tabular-nums"] },
  genreRing: { borderWidth: 14, alignItems: "center", justifyContent: "center", alignSelf: "center" },
  genrePercent: { fontWeight: "900", letterSpacing: -1 },
  statsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
  statBox: { width: "48%", borderRadius: 16, paddingHorizontal: 14, paddingVertical: 11 },
  statValue: { fontWeight: "900" },
  statLabel: { fontWeight: "700", marginTop: 2, textTransform: "uppercase", letterSpacing: 0.5 },
  ghost: {
    position: "absolute", top: 34, left: -6, fontWeight: "900", letterSpacing: -1,
    opacity: 0.13, transform: [{ rotate: "-4deg" }]
  },
  footer: {
    position: "absolute", left: 0, right: 0, flexDirection: "row",
    alignItems: "center", justifyContent: "space-between", gap: 12
  },
  footerPeriod: { fontWeight: "700", flexShrink: 1 },
  ring: { position: "absolute" },
  stripes: { position: "absolute" },
  dotGrid: { position: "absolute", flexDirection: "row", flexWrap: "wrap", width: 120 },
  checker: { position: "absolute", left: 0, right: 0, flexDirection: "row" },
  burst: { position: "absolute", alignItems: "center", justifyContent: "center" },
  burstBar: { position: "absolute", width: "100%", height: 20, borderRadius: 10 },
  burstCore: { width: 64, height: 64, borderRadius: 32 },
  segments: { flexDirection: "row", gap: 5, marginTop: 16 },
  segmentTrack: { flex: 1, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.28)", overflow: "hidden" },
  segmentFill: { height: "100%", borderRadius: 2, backgroundColor: "#FFFFFF" },
  tapLeft: { position: "absolute", left: 0, top: 0, bottom: 120, width: "32%" },
  tapRight: { position: "absolute", right: 0, top: 0, bottom: 120, width: "68%" },
  close: {
    position: "absolute", top: 48, right: 18, width: 48, height: 48, borderRadius: 24,
    backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center", zIndex: 5
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 16, zIndex: 5 },
  share: {
    flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#FA2D48",
    borderRadius: 999, paddingHorizontal: 22, minHeight: 50, justifyContent: "center"
  },
  shareText: { color: "#FFFFFF", fontSize: 16, fontWeight: "800" },
  hint: { color: "rgba(255,255,255,0.65)", fontSize: 12, marginTop: 11 }
});
