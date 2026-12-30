import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useEffect, useRef } from "react";
import { LiquidGlassView } from "../modules/liquid-glass/src";
import { useTheme } from "../theme/useTheme";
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
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const tabScales = useRef(tabs.map(() => new Animated.Value(1))).current;
  const focusedName = state.routes[state.index]?.name;
  useEffect(() => {
    const animations = tabs.map((tab, index) => {
      const target = tab.name === focusedName ? 1.04 : 1;
      if (motionStyle === "off") {
        tabScales[index].setValue(target);
        return null;
      }
      return Animated.spring(tabScales[index], { toValue: target, damping: 19, stiffness: 280, mass: 0.7, useNativeDriver: true });
    }).filter(Boolean) as Animated.CompositeAnimation[];
    if (animations.length) Animated.parallel(animations).start();
  }, [focusedName, motionStyle, tabScales]);

  const material = isDark ? "rgba(28,28,30,0.84)" : "rgba(249,249,249,0.88)";
  return (
    <View style={[styles.wrap, { marginBottom: Math.max(insets.bottom, 10) }]}>
      <View style={[styles.shell, { backgroundColor: material, borderColor: colors.border }]}>
        <LiquidGlassView cornerRadius={30} style={StyleSheet.absoluteFill} />
        <View style={styles.tabs} accessibilityRole="tablist">
          {tabs.map((tab, index) => {
            const focused = focusedName === tab.name;
            return (
              <Pressable
                key={tab.name}
                onPress={() => { if (!focused) navigation.navigate(tab.name); }}
                style={styles.tab}
                accessibilityRole="tab"
                accessibilityState={{ selected: focused }}
                accessibilityLabel={tab.label}
              >
                <Animated.View style={{ alignItems: "center", gap: 2, transform: [{ scale: tabScales[index] }] }}>
                  <Ionicons name={(focused ? tab.activeIcon : tab.icon) as never} size={24} color={focused ? colors.accent : colors.muted} />
                  <Text style={[styles.label, { color: focused ? colors.accent : colors.muted }]}>{tab.label}</Text>
                </Animated.View>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  wrap: { marginHorizontal: 16 },
  shell: { borderRadius: 30, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 6, paddingVertical: 4, shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
  tabs: { flexDirection: "row", alignItems: "center" },
  tab: { flex: 1, minWidth: 0, height: 52, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 10, fontWeight: "500" }
});
