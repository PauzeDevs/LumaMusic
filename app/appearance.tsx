import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import { router } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { usePreferencesStore, type AccentTheme, type AppearanceMode, type MotionStyle, type PlayerStyle, type ProgressBarStyle, type SurfaceStyle } from "../store/preferences";
import { THEME_MODULES } from "../theme/themeModules";
import { useTheme } from "../theme/useTheme";
import { darkAccents, lightAccents } from "../theme/colors";
import { useMemo } from "react";
import { useBottomContentPadding } from "../components/bottomChrome";

const accents: { id: AccentTheme; label: string }[] = [
  { id: "red", label: "Velvet" }, { id: "violet", label: "Amethyst" },
  { id: "blue", label: "Ocean" }, { id: "green", label: "Emerald" },
  { id: "amber", label: "Amber" }, { id: "rose", label: "Rose" },
  { id: "arctic", label: "Arctic" }, { id: "mono", label: "Mono" }
];
const appearanceModes: { id: AppearanceMode; label: string; detail: string; icon: string }[] = [
  { id: "system", label: "System", detail: "Follow your device appearance", icon: "phone-portrait-outline" },
  { id: "light", label: "Light", detail: "Bright surfaces and dark typography", icon: "sunny-outline" },
  { id: "dark", label: "Dark", detail: "Deep black surfaces and white typography", icon: "moon-outline" }
];
const motions: { id: MotionStyle; label: string; detail: string }[] = [
  { id: "full", label: "Expressive", detail: "Full scroll reveals and spring transitions" },
  { id: "subtle", label: "Subtle", detail: "Quieter movement and shorter transitions" },
  { id: "off", label: "Reduced motion", detail: "Keep the interface still" }
];

export default function AppearanceScreen() {
  const { colors, isDark } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const appearanceMode = usePreferencesStore((s) => s.appearanceMode);
  const setAppearanceMode = usePreferencesStore((s) => s.setAppearanceMode);
  const accentTheme = usePreferencesStore((s) => s.accentTheme);
  const motionStyle = usePreferencesStore((s) => s.motionStyle);
  const compactRows = usePreferencesStore((s) => s.compactRows);
  const playerStyle = usePreferencesStore((s) => s.playerStyle);
  const surfaceStyle = usePreferencesStore((s) => s.surfaceStyle);
  const animationIntensity = usePreferencesStore((s) => s.animationIntensity);
  const setAccentTheme = usePreferencesStore((s) => s.setAccentTheme);
  const setMotionStyle = usePreferencesStore((s) => s.setMotionStyle);
  const setCompactRows = usePreferencesStore((s) => s.setCompactRows);
  const setPlayerStyle = usePreferencesStore((s) => s.setPlayerStyle);
  const setSurfaceStyle = usePreferencesStore((s) => s.setSurfaceStyle);
  const setAnimationIntensity = usePreferencesStore((s) => s.setAnimationIntensity);
  const progressBarStyle = usePreferencesStore((s) => s.progressBarStyle);
  const setProgressBarStyle = usePreferencesStore((s) => s.setProgressBarStyle);
  const themeModuleId = usePreferencesStore((s) => s.themeModule);
  const setThemeModule = usePreferencesStore((s) => s.setThemeModule);
  // A non-default theme module brings its own accent + surface finish
  // (theme/useTheme.ts), so those two pickers cannot take effect while it
  // is active. Say so and disable them instead of silently ignoring taps.
  const activeModule = THEME_MODULES.find((module) => module.id === themeModuleId);
  const moduleOverrides = Boolean(activeModule && activeModule.id !== "default");
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);

  return <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
    <View style={styles.header}>
      <BackButton label="Back" fallback="/(tabs)/profile" />
      <Text style={styles.title}>Appearance</Text>
    </View>
    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]} showsVerticalScrollIndicator={false}>
      <Text style={styles.copy}>Choose how LumaMusic looks. System follows your phone setting.</Text>
      {moduleOverrides ? <View style={[styles.panel, styles.moduleBanner]}>
        <Ionicons name="color-palette-outline" size={20} color={colors.accent} />
        <View style={{ flex: 1 }}>
          <Text style={styles.optionText}>{activeModule?.name} theme module is active</Text>
          <Text style={styles.optionDetail}>It sets the accent colour and surface finish, so those pickers below are paused. Your saved picks return when you switch back.</Text>
        </View>
        <Pressable onPress={() => setThemeModule("default")} accessibilityRole="button" accessibilityLabel="Turn off theme module and use my accent and surface picks" style={styles.moduleBannerButton}><Text style={styles.moduleBannerButtonText}>Use my picks</Text></Pressable>
      </View> : null}
      <View style={[styles.panel, styles.motionPanel]}>
        {appearanceModes.map((item, index) => <Pressable key={item.id} onPress={() => setAppearanceMode(item.id)} style={[styles.motionOption, index === appearanceModes.length - 1 && styles.last]} accessibilityRole="radio" accessibilityLabel={item.label} accessibilityHint={item.detail} accessibilityState={{ selected: appearanceMode === item.id }}>
          <View style={styles.modeIcon}><Ionicons name={item.icon as never} size={18} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={styles.optionText}>{item.label}</Text><Text style={styles.optionDetail}>{item.detail}</Text></View>
          <Ionicons name={appearanceMode === item.id ? "radio-button-on" : "radio-button-off"} size={19} color={appearanceMode === item.id ? colors.accent : colors.subtle} />
        </Pressable>)}
      </View>
      <Text style={styles.heading}>Choose your accent</Text>
      <Text style={styles.copy}>{moduleOverrides ? `Paused while ${activeModule?.name} is active — the module provides its own accent.` : "A little colour, without changing the character of the interface."}</Text>
      <View style={[styles.panel, styles.accentGrid, moduleOverrides && styles.pausedPanel]}>
        {accents.map((item) => <Pressable key={item.id} disabled={moduleOverrides} onPress={() => setAccentTheme(item.id)} style={[styles.accentOption, accentTheme === item.id && styles.selected]} accessibilityRole="radio" accessibilityLabel={`${item.label} accent`} accessibilityState={{ selected: accentTheme === item.id, disabled: moduleOverrides }}>
          <View style={[styles.swatch, { backgroundColor: isDark ? darkAccents[item.id] : lightAccents[item.id] }]} /><Text style={styles.optionText}>{item.label}</Text>
          {accentTheme === item.id ? <Ionicons name="checkmark-circle" size={17} color={colors.accent} /> : null}
        </Pressable>)}
      </View>
      <Text style={styles.heading}>Motion & animation</Text>
      <Text style={styles.copy}>Tune how LumaMusic moves.</Text>
      <View style={[styles.panel, styles.motionPanel]}>
        {motions.map((item, index) => <Pressable key={item.id} onPress={() => setMotionStyle(item.id)} style={[styles.motionOption, index === motions.length - 1 && styles.last]} accessibilityRole="radio" accessibilityLabel={item.label} accessibilityHint={item.detail} accessibilityState={{ selected: motionStyle === item.id }}>
          <View style={{ flex: 1 }}><Text style={styles.optionText}>{item.label}</Text><Text style={styles.optionDetail}>{item.detail}</Text></View>
          <Ionicons name={motionStyle === item.id ? "radio-button-on" : "radio-button-off"} size={19} color={motionStyle === item.id ? colors.accent : colors.subtle} />
        </Pressable>)}
      </View>

      <Text style={styles.heading}>Player design</Text>
      <Text style={styles.copy}>Choose the shape and personality of your Now Playing screen.</Text>
      <View style={[styles.panel, styles.motionPanel]}>
        {([{ id: "standard", label: "Classic", detail: "Balanced artwork and controls" }, { id: "vinyl", label: "Vinyl", detail: "Round record-inspired artwork" }, { id: "poster", label: "Poster", detail: "Bold edge-to-edge artwork" }, { id: "compact", label: "Compact", detail: "Smaller artwork with more room for controls" }] as { id: PlayerStyle; label: string; detail: string }[]).map((item, index, all) => <Pressable key={item.id} onPress={() => setPlayerStyle(item.id)} style={[styles.motionOption, index === all.length - 1 && styles.last]} accessibilityRole="radio" accessibilityLabel={item.label} accessibilityHint={item.detail} accessibilityState={{ selected: playerStyle === item.id }}>
          <View style={{ flex: 1 }}><Text style={styles.optionText}>{item.label}</Text><Text style={styles.optionDetail}>{item.detail}</Text></View>
          <Ionicons name={playerStyle === item.id ? "radio-button-on" : "radio-button-off"} size={19} color={playerStyle === item.id ? colors.accent : colors.subtle} />
        </Pressable>)}
      </View>
      <Text style={styles.heading}>Surface finish</Text>
      <Text style={styles.copy}>{moduleOverrides ? `Paused while ${activeModule?.name} is active — the module provides its own surface finish.` : "Choose how cards and surfaces catch the light."}</Text>
      <View style={[styles.panel, styles.motionPanel, moduleOverrides && styles.pausedPanel]}>
        {([{ id: "liquid", label: "Liquid glass", detail: "Glossy edges, depth and soft reflections" }, { id: "frosted", label: "Frosted glass", detail: "Soft blur with a quieter finish" }, { id: "clear", label: "Clear glass", detail: "More transparent floating surfaces" }, { id: "matte", label: "Matte", detail: "Minimal reflection and solid surfaces" }] as { id: SurfaceStyle; label: string; detail: string }[]).map((item, index, all) => <Pressable key={item.id} disabled={moduleOverrides} onPress={() => setSurfaceStyle(item.id)} style={[styles.motionOption, index === all.length - 1 && styles.last]} accessibilityRole="radio" accessibilityLabel={item.label} accessibilityHint={item.detail} accessibilityState={{ selected: surfaceStyle === item.id, disabled: moduleOverrides }}>
          <View style={{ flex: 1 }}><Text style={styles.optionText}>{item.label}</Text><Text style={styles.optionDetail}>{item.detail}</Text></View>
          <Ionicons name={surfaceStyle === item.id ? "radio-button-on" : "radio-button-off"} size={19} color={surfaceStyle === item.id ? colors.accent : colors.subtle} />
        </Pressable>)}
      </View>
      <Text style={styles.heading}>Animation intensity</Text>
      <Text style={styles.copy}>Set how much the artwork floats and breathes while a song plays.</Text>
      <View style={[styles.panel, styles.motionPanel]}>
        <View style={styles.intensityRow}>
          {([{ value: 20, label: "Quiet" }, { value: 60, label: "Balanced" }, { value: 100, label: "Expressive" }] as const).map((item) => <Pressable key={item.value} onPress={() => setAnimationIntensity(item.value)} style={[styles.intensityOption, animationIntensity === item.value && styles.selected]} accessibilityRole="radio" accessibilityLabel={`${item.label} animation intensity`} accessibilityState={{ selected: animationIntensity === item.value }}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[styles.optionText, { textAlign: "center" }, animationIntensity === item.value && { color: colors.accent }]}>{item.label}</Text>
          </Pressable>)}
        </View>
      </View>
      <Text style={styles.heading}>Progress bar</Text>
      <Text style={styles.copy}>Choose how the Now Playing seek bar looks.</Text>
      <View style={[styles.panel, styles.motionPanel]}>
        {([{ id: "apple", label: "Apple", detail: "Thin bar with a scrub thumb" }, { id: "classic", label: "Classic", detail: "Rounded bar with a larger thumb" }, { id: "waveform", label: "Waveform", detail: "Bars that fill as the song plays" }] as { id: ProgressBarStyle; label: string; detail: string }[]).map((item, index, all) => <Pressable key={item.id} onPress={() => setProgressBarStyle(item.id)} style={[styles.motionOption, index === all.length - 1 && styles.last]} accessibilityRole="radio" accessibilityLabel={`${item.label} progress bar`} accessibilityHint={item.detail} accessibilityState={{ selected: progressBarStyle === item.id }}>
          <View style={{ flex: 1 }}><Text style={styles.optionText}>{item.label}</Text><Text style={styles.optionDetail}>{item.detail}</Text></View>
          <Ionicons name={progressBarStyle === item.id ? "radio-button-on" : "radio-button-off"} size={19} color={progressBarStyle === item.id ? colors.accent : colors.subtle} />
        </Pressable>)}
      </View>
      <Text style={styles.heading}>Listening layout</Text>
      <View style={[styles.panel, styles.switchRow]}>
        <View style={{ flex: 1 }}><Text style={styles.optionText}>Compact track rows</Text><Text style={styles.optionDetail}>Fit more music on screen with tighter spacing.</Text></View>
        <Switch value={compactRows} accessibilityLabel="Compact track rows" onValueChange={setCompactRows} trackColor={{ false: isDark ? "#343840" : "#D1D1D6", true: colors.accentStrong }} thumbColor="#FFFFFF" />
      </View>
      <View style={styles.note}><Ionicons name="sparkles-outline" size={16} color={colors.accent} /><Text style={styles.noteText}>Your choices are saved on this device.</Text></View>
    </ScrollView>
  </SafeAreaView>;
}

function makeStyles(c: ReturnType<typeof useTheme>["colors"], isDark: boolean) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.background }, header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4, backgroundColor: c.background, zIndex: 2, elevation: 2 },
    back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingBottom: 6 },
    backText: { color: c.accent, fontSize: 17 },
    title: { color: c.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
    content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 110 }, heading: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginTop: 28, marginBottom: 4 },
    copy: { color: c.muted, fontSize: 15, lineHeight: 20, marginBottom: 12 }, panel: { borderRadius: 16, backgroundColor: c.surface },
    accentGrid: { padding: 8 }, accentOption: { minHeight: 52, borderRadius: 12, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 12 },
    selected: { backgroundColor: c.surfaceSoft },
    swatch: { width: 24, height: 24, borderRadius: 12 }, optionText: { color: c.text, fontSize: 17, flex: 1, minWidth: 0 },
    motionPanel: { paddingHorizontal: 16 }, motionOption: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    last: { borderBottomWidth: 0 }, optionDetail: { color: c.muted, fontSize: 15, lineHeight: 20, marginTop: 2 },
    modeIcon: { width: 30, alignItems: "center", justifyContent: "center" },
    switchRow: { minHeight: 64, paddingHorizontal: 16, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 12 },
    intensityRow: { flexDirection: "row", gap: 8, paddingVertical: 12 },
    intensityOption: { flex: 1, minWidth: 0, minHeight: 46, paddingHorizontal: 2, borderRadius: 12, alignItems: "center", justifyContent: "center" },
    moduleBanner: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, marginBottom: 4 },
    moduleBannerButton: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, backgroundColor: c.surfaceSoft },
    moduleBannerButtonText: { color: c.accent, fontSize: 14, fontWeight: "700" },
    pausedPanel: { opacity: 0.45 },
    note: { flexDirection: "row", gap: 9, alignItems: "center", marginTop: 24 },
    noteText: { color: c.muted, fontSize: 13, lineHeight: 18, flex: 1 }
  });
}
