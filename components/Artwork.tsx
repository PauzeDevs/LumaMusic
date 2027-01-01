import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { memo, useEffect, useRef, useState } from "react";
import { Animated, Easing, PixelRatio, StyleSheet, View } from "react-native";
import { usePreferencesStore } from "../store/preferences";
import { useTheme } from "../theme/useTheme";
import * as FileSystem from "expo-file-system/legacy";
import { resolveManagedUri, toRelativeManagedPath } from "../services/localStorage";
import { artworkUrlForSize, bestArtworkUrl } from "../services/artworkUrl";

type ArtworkProps = { uri: string; size: number; radius?: number };

export const Artwork = memo(function Artwork({ uri: rawUri, size, radius = 16 }: ArtworkProps) {
  // Playlist covers are stored as relative managed paths so they survive
  // container-path changes; resolve them against the current directory.
  const resolved = rawUri && toRelativeManagedPath(rawUri)
    ? resolveManagedUri(rawUri, FileSystem.documentDirectory) ?? ""
    : rawUri;
  // Best quality for the surface, whatever the connection or where the URL
  // came from: stored artwork is upgraded to 1200px, but a 44dp thumb only
  // downloads/decodes its size bucket (display dp x pixel ratio, capped so
  // 3x phones still get a crisp image) instead of the full hero file.
  // Fallback chain on error: bucket -> best (1200px) -> original URL, so a
  // missing named size (e.g. no maxresdefault) never blanks the artwork.
  const best = resolved ? bestArtworkUrl(resolved) : resolved;
  const sized = resolved ? artworkUrlForSize(resolved, size * Math.min(PixelRatio.get(), 3)) : resolved;
  const [fallbackStep, setFallbackStep] = useState<{ forUri: string; step: number }>({ forUri: "", step: 0 });
  const step = fallbackStep.forUri === resolved ? fallbackStep.step : 0;
  const uri = step === 0 ? sized : step === 1 && best !== sized ? best : resolved;
  // State is keyed by uri so a late onLoad/onError from a previous image
  // cannot reveal or fail the image that replaced it (list recycling).
  const [state, setState] = useState<{ uri: string; failed: boolean; loaded: boolean }>({ uri, failed: false, loaded: false });
  const fade = useRef(new Animated.Value(0)).current;
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const { colors } = useTheme();
  const current = state.uri === uri ? state : { uri, failed: false, loaded: false };

  useEffect(() => {
    fade.stopAnimation();
    fade.setValue(motionStyle === "off" ? 1 : 0);
    // Only a new image restarts the fade; a motion-style change must not
    // blank artwork that is already on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, fade]);

  const reveal = (forUri: string) => {
    if (forUri !== uri) return;
    setState((prev) => (prev.uri === forUri && prev.loaded ? prev : { uri: forUri, failed: false, loaded: true }));
    if (motionStyle === "off") { fade.setValue(1); return; }
    Animated.timing(fade, { toValue: 1, duration: motionStyle === "subtle" ? 180 : 300, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  };

  return (
    <View style={[styles.frame, { width: size, height: size, borderRadius: radius, backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
      {current.failed || !uri ? (
        <View style={[styles.fallback, { backgroundColor: colors.surfaceSoft }]}>
          <Ionicons name="musical-notes" size={Math.max(18, size * 0.28)} color={colors.accent} />
        </View>
      ) : (
        <Animated.Image
          key={uri}
          source={{ uri }}
          resizeMethod="resize"
          resizeMode="cover"
          onLoad={() => reveal(uri)}
          onError={() => {
            if (step === 0 && best !== sized) setFallbackStep({ forUri: resolved, step: 1 });
            else if (step <= 1 && resolved !== uri) setFallbackStep({ forUri: resolved, step: 2 });
            else setState({ uri, failed: true, loaded: false });
          }}
          style={{ width: size, height: size, borderRadius: radius, opacity: fade }}
        />
      )}
    </View>
  );
});
const styles = StyleSheet.create({
  frame: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  fallback: { flex: 1, alignItems: "center", justifyContent: "center" }
});
