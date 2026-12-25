import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useEffect, useRef } from "react";
import { LiquidGlassView } from "../modules/liquid-glass/src";
import { router } from "expo-router";
import { useTheme } from "../theme/useTheme";
import { Artwork } from "./Artwork";
import { usePlayerStore } from "../store/player";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { usePreferencesStore } from "../store/preferences";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const tabs = [
  { name: "index", label: "Home", icon: "home-outline", activeIcon: "home" },
  { name: "search", label: "Search", icon: "search-outline", activeIcon: "search" },
  { name: "library", label: "Library", icon: "library-outline", activeIcon: "library" },
  { name: "profile", label: "Profile", icon: "person-circle-outline", activeIcon: "person-circle" }
] as const;
type TabBarProps = { state: { index: number; routes: Array<{ name: string }> }; navigation: { navigate: (...args: any[]) => void } };

export function LumaTabBar({ state, navigation }: TabBarProps) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playbackPosition = usePlayerStore((s) => s.playbackPosition);
  const playbackDuration = usePlayerStore((s) => s.playbackDuration);
  const { togglePlayback, playNext } = useAudioEngine();
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const progress = playbackDuration > 0 ? Math.min(100, (playbackPosition / playbackDuration) * 100) : 0;
  const tabScales = useRef(tabs.map(() => new Animated.Value(1))).current;
  useEffect(() => {
    if (motionStyle === "off") { tabScales.forEach((value, index) => value.setValue(index === state.index ? 1.04 : 1)); return; }
    const animations = tabScales.map((value, index) => Animated.spring(value, { toValue: index === state.index ? 1.04 : 1, damping: 19, stiffness: 280, mass: 0.7, useNativeDriver: true }));
    Animated.parallel(animations).start();
  }, [state.index, motionStyle, tabScales]);
  const miniEntrance = useRef(new Animated.Value(track ? 1 : 0)).current;
  useEffect(() => {
    if (!track) { miniEntrance.setValue(0); return; }
    if (motionStyle === "off") { miniEntrance.setValue(1); return; }
    miniEntrance.setValue(0);
    const entrance = Animated.spring(miniEntrance, { toValue: 1, damping: motionStyle === "subtle" ? 25 : 19, stiffness: motionStyle === "subtle" ? 145 : 190, mass: 0.8, useNativeDriver: true });
    entrance.start();
    return () => entrance.stop();
  }, [track?.id, motionStyle, miniEntrance]);

  const material = isDark ? "rgba(28,28,30,0.84)" : "rgba(249,249,249,0.88)";
  return <View style={[styles.wrap, { marginBottom: Math.max(insets.bottom, 10) }]}>
    {track ? <Animated.View style={[styles.mini, { backgroundColor: material, borderColor: colors.border, opacity: miniEntrance, transform: [{ translateY: miniEntrance.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }, { scale: miniEntrance.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) }] }]}>
      <LiquidGlassView cornerRadius={19} style={StyleSheet.absoluteFill} />
      <Pressable style={styles.miniMain} onPress={() => router.push("/now-playing")}><Artwork uri={track.artwork} size={44} radius={8} /><View style={styles.miniCopy}><Text numberOfLines={1} style={[styles.miniTitle, { color: colors.text }]}>{track.title}</Text><Text numberOfLines={1} style={[styles.miniArtist, { color: colors.muted }]}>{track.artist}</Text></View></Pressable>
      <Pressable onPress={togglePlayback} hitSlop={10} style={styles.transportButton} accessibilityRole="button" accessibilityLabel={isPlaying ? "Pause" : "Play"}><Ionicons name={isPlaying ? "pause" : "play"} size={28} color={colors.text} /></Pressable>
      <Pressable onPress={() => void playNext()} hitSlop={10} style={styles.transportButton} accessibilityRole="button" accessibilityLabel="Next track"><Ionicons name="play-forward" size={24} color={colors.text} /></Pressable>
      <View style={[styles.progressTrack, { backgroundColor: colors.border }]}><View style={[styles.progressFill, { width: (progress + "%") as `${number}%`, backgroundColor: colors.accent }]} /></View>
    </Animated.View> : null}
    <View style={[styles.shell, { backgroundColor: material, borderColor: colors.border }]}>
      <LiquidGlassView cornerRadius={30} style={StyleSheet.absoluteFill} />
      <View style={styles.tabs}>{tabs.map((tab) => {
        const routeIndex = state.routes.findIndex((route) => route.name === tab.name);
        const focused = state.routes[state.index]?.name === tab.name;
        return <Pressable key={tab.name} onPress={() => navigation.navigate(tab.name)} style={styles.tab} accessibilityRole="tab" accessibilityState={{ selected: focused }} accessibilityLabel={tab.label}>
          <Animated.View style={{ alignItems: "center", gap: 2, transform: [{ scale: tabScales[routeIndex] ?? 1 }] }}>
            <Ionicons name={(focused ? tab.activeIcon : tab.icon) as never} size={24} color={focused ? colors.accent : colors.muted} />
            <Text style={[styles.label, { color: focused ? colors.accent : colors.muted }]}>{tab.label}</Text>
          </Animated.View>
        </Pressable>;
      })}</View>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  wrap: { marginHorizontal: 16, gap: 8 },
  shell: { borderRadius: 30, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 6, paddingVertical: 4, shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
  mini: { height: 62, paddingHorizontal: 10, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden", shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
  miniMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  miniCopy: { flex: 1, gap: 1 }, miniTitle: { fontSize: 15, fontWeight: "600" }, miniArtist: { fontSize: 13 },
  transportButton: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
  progressTrack: { position: "absolute", bottom: 0, left: 0, right: 0, height: 2 }, progressFill: { height: 2 },
  tabs: { flexDirection: "row", alignItems: "center" },
  tab: { flex: 1, minWidth: 0, height: 52, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 10, fontWeight: "500" }
});
