import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { Alert, Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { deleteMuzoApiKey, hasMuzoApiKey, setMuzoApiKey } from "../services/muzoKeyStore";
import { isPlausibleMuzoKey } from "../services/muzoLossless";
import { useAudioEngine } from "../providers/AudioPlayerProvider";
import { sleepTimerRemainingMinutes, usePlayerStore } from "../store/player";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCustomizationStore } from "../store/customization";
import { usePreferencesStore, type AccentTheme, type PlayerStyle, type SurfaceStyle } from "../store/preferences";
import { useTheme } from "../theme/useTheme";
import { THEME_MODULES } from "../theme/themeModules";
import { LinearGradient } from "expo-linear-gradient";
import { validateModuleManifest, type ModuleManifest, type ModulePermission } from "../services/moduleManifest";
import { resolveModuleRuntime } from "../services/moduleRuntime";
import { useBottomContentPadding } from "../components/bottomChrome";

const accents: { id: AccentTheme; label: string; color: string }[] = [
  { id: "red", label: "Velvet", color: "#FA2D48" }, { id: "violet", label: "Amethyst", color: "#B69BFF" },
  { id: "blue", label: "Ocean", color: "#72B7F4" }, { id: "green", label: "Emerald", color: "#35B88A" },
  { id: "amber", label: "Amber", color: "#E7A84B" }, { id: "rose", label: "Rose", color: "#F080A8" },
  { id: "arctic", label: "Arctic", color: "#8BD9E8" }, { id: "mono", label: "Mono", color: "#D5D5D5" }
];
const surfaces: { id: SurfaceStyle; label: string }[] = [
  { id: "liquid", label: "Liquid glass" }, { id: "frosted", label: "Frosted" },
  { id: "clear", label: "Clear glass" }, { id: "matte", label: "Dark matte" }
];
const playerStyles: { id: PlayerStyle; label: string; detail: string; icon: string }[] = [
  { id: "standard", label: "Standard", detail: "Clean artwork and controls", icon: "albums-outline" },
  { id: "vinyl", label: "Vinyl", detail: "Round record-inspired artwork", icon: "disc-outline" },
  { id: "poster", label: "Poster", detail: "Tall editorial artwork", icon: "images-outline" },
  { id: "compact", label: "Compact", detail: "Smaller artwork with more room for controls", icon: "albums-outline" }
];
const catalog = [
  { id: "monochrome", name: "Monochrome", kind: "Appearance", detail: "A restrained black-and-white look", icon: "contrast-outline", accent: "mono" as AccentTheme, surface: "matte" as SurfaceStyle },
  { id: "liquid-glass", name: "Liquid Glass", kind: "Interface", detail: "Translucent layers and soft reflections", icon: "water-outline", accent: "red" as AccentTheme, surface: "liquid" as SurfaceStyle },
  { id: "frosted-ui", name: "Frosted UI", kind: "Interface", detail: "Blurred panels with a softer finish", icon: "layers-outline", accent: "arctic" as AccentTheme, surface: "frosted" as SurfaceStyle }
];
const sourceNames: Record<string, { name: string; detail: string; icon: string; version: string; status: string }> = {
  "youtube-music": { name: "YouTube Music", detail: "Songs", icon: "logo-youtube", version: "v1.0", status: "Core · Always on" },
  "local-library": { name: "Local Library", detail: "Songs", icon: "albums-outline", version: "v1.0", status: "Core · Always on" }
};

export default function ModulesScreen() {
  const { colors, isDark } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const installed = useCustomizationStore((s) => s.installedModules);
  const install = useCustomizationStore((s) => s.installModule);
  const remove = useCustomizationStore((s) => s.removeModule);
  const customLooks = useCustomizationStore((s) => s.customLooks);
  const saveLook = useCustomizationStore((s) => s.saveLook);
  const deleteLook = useCustomizationStore((s) => s.deleteLook);
  const userModules = useCustomizationStore((s) => s.userModules);
  const createUserModule = useCustomizationStore((s) => s.createUserModule);
  const deleteUserModule = useCustomizationStore((s) => s.deleteUserModule);
  const extensions = useCustomizationStore((s) => s.extensions);
  const installExtension = useCustomizationStore((s) => s.installExtension);
  const updateExtensionPermissions = useCustomizationStore((s) => s.updateExtensionPermissions);
  const removeExtension = useCustomizationStore((s) => s.removeExtension);
  const setAccent = usePreferencesStore((s) => s.setAccentTheme);
  const setSurface = usePreferencesStore((s) => s.setSurfaceStyle);
  const setPlayerStyle = usePreferencesStore((s) => s.setPlayerStyle);
  const activeAccent = usePreferencesStore((s) => s.accentTheme);
  const activeSurface = usePreferencesStore((s) => s.surfaceStyle);
  const activePlayerStyle = usePreferencesStore((s) => s.playerStyle);
  const activeThemeModule = usePreferencesStore((s) => s.themeModule);
  const setThemeModule = usePreferencesStore((s) => s.setThemeModule);
  const lyricsEnabled = usePreferencesStore((s) => s.lyricsEnabled);
  const setLyricsEnabled = usePreferencesStore((s) => s.setLyricsEnabled);
  const musicVideoEnabled = usePreferencesStore((s) => s.musicVideoEnabled);
  const setMusicVideoEnabled = usePreferencesStore((s) => s.setMusicVideoEnabled);
  const statsEnabled = usePreferencesStore((s) => s.statsEnabled);
  const setStatsEnabled = usePreferencesStore((s) => s.setStatsEnabled);
  const crossfadeEnabled = usePreferencesStore((s) => s.autoCrossfadeEnabled);
  const setCrossfadeEnabled = usePreferencesStore((s) => s.setAutoCrossfadeEnabled);
  const crossfadeSeconds = usePreferencesStore((s) => s.crossfadeDurationSeconds);
  const dataSaverEnabled = usePreferencesStore((s) => s.dataSaverEnabled);
  const setDataSaverEnabled = usePreferencesStore((s) => s.setDataSaverEnabled);
  const sleepTimerMinutes = usePlayerStore((s) => s.sleepTimerMinutes);
  const sleepRemaining = sleepTimerRemainingMinutes(usePlayerStore((s) => s.sleepTimerEndsAt));
  const muzoEnabled = usePreferencesStore((s) => s.muzoEnabled);
  const setMuzoEnabled = usePreferencesStore((s) => s.setMuzoEnabled);
  const muzoWifiOnly = usePreferencesStore((s) => s.muzoWifiOnly);
  const setMuzoWifiOnly = usePreferencesStore((s) => s.setMuzoWifiOnly);
  const audioQuality = usePreferencesStore((s) => s.audioQuality);
  const setAudioQuality = usePreferencesStore((s) => s.setAudioQuality);
  const [muzoKeyDraft, setMuzoKeyDraft] = useState("");
  const [muzoKeySaved, setMuzoKeySaved] = useState<boolean | null>(null);
  useEffect(() => { let live = true; void hasMuzoApiKey().then((saved) => { if (live) setMuzoKeySaved(saved); }); return () => { live = false; }; }, []);
  const toggleMuzo = (on: boolean) => {
    setMuzoEnabled(on);
    if (on) setAudioQuality("lossless");
    else if (audioQuality === "lossless") setAudioQuality("very_high");
  };
  const saveMuzoKey = async () => {
    if (!isPlausibleMuzoKey(muzoKeyDraft)) { Alert.alert("That key doesn't look right", "Muzo keys start with muzo_live_ (or muzo_app_). Copy the whole key from data.kouzu.in/console."); return; }
    const saved = await setMuzoApiKey(muzoKeyDraft);
    if (!saved) { Alert.alert("Couldn't save key", "Secure storage refused the key on this device."); return; }
    setMuzoKeyDraft(""); setMuzoKeySaved(true); toggleMuzo(true);
  };
  const removeMuzoKey = async () => { await deleteMuzoApiKey(); setMuzoKeySaved(false); toggleMuzo(false); };
  const { setSleepTimer } = useAudioEngine();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [moduleBuilderOpen, setModuleBuilderOpen] = useState(false);
  const [moduleName, setModuleName] = useState("");
  const [moduleDetail, setModuleDetail] = useState("");
  const [lookName, setLookName] = useState("");
  const [lookAccent, setLookAccent] = useState<AccentTheme>("red");
  const [lookSurface, setLookSurface] = useState<SurfaceStyle>("liquid");
  const [lookPlayerStyle, setLookPlayerStyle] = useState<PlayerStyle>("standard");
  const [pendingManifest, setPendingManifest] = useState<ModuleManifest | null>(null);
  const [approvedPermissions, setApprovedPermissions] = useState<ModulePermission[]>([]);
  const [permissionEditorId, setPermissionEditorId] = useState<string | null>(null);

  const importModule = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ["application/json", "text/json", "text/plain"], copyToCacheDirectory: true, multiple: false });
      if (result.canceled || !result.assets[0]) return;
      // Bound the read: a manifest is a few hundred bytes; an unbounded
      // read of an arbitrary picked file could OOM the app.
      const asset = result.assets[0];
      if (typeof asset.size === "number" && asset.size > 256 * 1024) {
        throw new Error("That manifest is too large. Module manifests must be under 256 KB.");
      }
      const raw = await FileSystem.readAsStringAsync(asset.uri);
      if (raw.length > 256 * 1024) {
        throw new Error("That manifest is too large. Module manifests must be under 256 KB.");
      }
      const manifest = validateModuleManifest(JSON.parse(raw));
      setPendingManifest(manifest);
      setApprovedPermissions([]);
    } catch (error) {
      Alert.alert("Couldn't import module", error instanceof Error ? error.message : "Choose a valid LumaMusic module manifest.");
    }
  };

  const applyLook = (accent: AccentTheme, surface: SurfaceStyle, playerStyle: PlayerStyle = "standard") => {
    // A theme module overrides accent/surface, so applying a look must also
    // leave the module — otherwise the look silently does nothing.
    setThemeModule("default");
    setAccent(accent); setSurface(surface); setPlayerStyle(playerStyle);
  };
  const createModule = () => {
    const name = moduleName.trim();
    if (!name) { Alert.alert("Name your module", "Add a name before creating your module."); return; }
    const id = "user-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    createUserModule({ id, name, detail: moduleDetail.trim() || "Personal module", createdAt: Date.now() });
    setModuleName(""); setModuleDetail(""); setModuleBuilderOpen(false);
  };
  const createLook = () => {
    const name = lookName.trim();
    if (!name) { Alert.alert("Give your look a name", "Add a name before saving your design."); return; }
    saveLook({ id: "look-" + Date.now().toString(36), name, accent: lookAccent, surface: lookSurface, playerStyle: lookPlayerStyle });
    setLookName(""); setBuilderOpen(false);
  };

  return <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <BackButton label="Back" fallback="/(tabs)/profile" />
        <Pressable onPress={() => setBuilderOpen(true)} style={styles.createButton} accessibilityRole="button" accessibilityLabel="Create a look"><Ionicons name="color-palette-outline" size={22} color={colors.accent} /></Pressable>
      </View>
      <Text style={styles.title}>Modules</Text>
    </View>
    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]} showsVerticalScrollIndicator={false}>
      <Text style={styles.intro}>Built-in features you can actually turn on and off. Every switch below changes how LumaMusic behaves right away.</Text>

      <Text style={styles.sectionTitle}>Theme Modules</Text>
      <Text style={styles.comingSoon}>One tap restyles the whole app — surfaces, accent, corners and glass. While a theme module is active it overrides the accent and surface-finish picks. Original LumaMusic implementations inspired by each module; design credit to the authors below.</Text>
      <View style={styles.themeGrid}>
        {THEME_MODULES.map((module) => {
          const active = activeThemeModule === module.id;
          return <Pressable key={module.id} onPress={() => setThemeModule(module.id)} style={[styles.themeCard, active && styles.themeCardActive]} accessibilityRole="radio" accessibilityState={{ selected: active }} accessibilityLabel={`${module.name} by ${module.author}. ${module.detail}`}>
            <LinearGradient colors={module.preview} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.themePreview, { borderRadius: module.radius.card }]}>
              <View style={[styles.themePreviewBar, { borderRadius: module.radius.mini, backgroundColor: module.glass.materialDark }]} />
              <View style={[styles.themePreviewDot, { backgroundColor: module.dark.accent }]} />
            </LinearGradient>
            <View style={styles.themeCopy}>
              <Text style={styles.moduleName}>{module.name}{module.id === "default" ? " (Default)" : ""}</Text>
              <Text style={styles.moduleMeta}>by {module.author}</Text>
              <Text style={styles.moduleFoot}>{module.detail}</Text>
            </View>
            <Ionicons name={active ? "radio-button-on" : "radio-button-off"} size={21} color={active ? colors.accent : colors.subtle} />
          </Pressable>;
        })}
      </View>

      <Text style={styles.sectionTitle}>Built-in Modules</Text>
      <View style={styles.featureCard}>
        {([
          { icon: "chatbubble-ellipses-outline", name: "Synced Lyrics", detail: lyricsEnabled ? "Lyrics button in the player" : "Lyrics hidden in the player", value: lyricsEnabled, set: setLyricsEnabled },
          { icon: "videocam-outline", name: "Music Video", detail: musicVideoEnabled ? "Switch to video when one exists" : "Video switch hidden", value: musicVideoEnabled, set: setMusicVideoEnabled },
          { icon: "git-compare-outline", name: "Crossfade", detail: crossfadeEnabled ? `Songs blend for ${crossfadeSeconds}s` : "Songs start and stop cleanly", value: crossfadeEnabled, set: setCrossfadeEnabled },
          { icon: "cellular-outline", name: "Data Saver", detail: dataSaverEnabled ? "Lower stream quality on mobile data" : "Best available stream quality", value: dataSaverEnabled, set: setDataSaverEnabled },
          { icon: "stats-chart-outline", name: "Stats & Re'cap", detail: statsEnabled ? "Listening time is recorded on this device" : "Nothing new is recorded", value: statsEnabled, set: setStatsEnabled },
          { icon: "water-outline", name: "Liquid Glass", detail: activeThemeModule !== "default" ? "Paused while a theme module sets the surface finish" : activeSurface === "liquid" ? "Translucent layers and soft reflections" : "Dark matte surfaces", value: activeSurface === "liquid", set: (on: boolean) => setSurface(on ? "liquid" : "matte"), disabled: activeThemeModule !== "default" }
        ] as const).map((feature, index, list) => (
          <View key={feature.name} style={[styles.featureRow, index === list.length - 1 && styles.featureRowLast]}>
            <View style={styles.moduleIcon}><Ionicons name={feature.icon as never} size={21} color={colors.accent} /></View>
            <View style={{ flex: 1 }}><Text style={styles.moduleName}>{feature.name}</Text><Text style={styles.moduleMeta}>{feature.detail}</Text></View>
            <Switch value={feature.value} disabled={"disabled" in feature ? feature.disabled : false} onValueChange={feature.set} trackColor={{ true: colors.accent }} accessibilityLabel={feature.name} />
          </View>
        ))}
        <View style={[styles.featureRow, styles.featureRowLast]}>
          <View style={styles.moduleIcon}><Ionicons name="moon-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={styles.moduleName}>Sleep Timer</Text><Text style={styles.moduleMeta}>{sleepTimerMinutes === null ? "Off" : sleepTimerMinutes === -1 ? "Stops at end of track" : `Stops in ${sleepRemaining ?? sleepTimerMinutes} min`}</Text></View>
          {[15, 30].map((minutes) => <Pressable key={minutes} onPress={() => setSleepTimer(sleepTimerMinutes === minutes ? null : minutes)} style={[styles.action, sleepTimerMinutes === minutes && styles.actionInstalled]} accessibilityRole="button" accessibilityLabel={`Sleep timer ${minutes} minutes`} accessibilityState={{ selected: sleepTimerMinutes === minutes }}><Text style={[styles.actionText, sleepTimerMinutes === minutes && styles.actionTextInstalled]}>{minutes}m</Text></Pressable>)}
        </View>
      </View>
      <Text style={styles.sectionTitle}>Lossless</Text>
      <View style={styles.featureCard}>
        <View style={styles.featureRow}>
          <View style={styles.moduleIcon}><Ionicons name="diamond-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={styles.moduleName}>Muzo Lossless</Text><Text style={styles.moduleMeta}>{muzoEnabled ? "FLAC first, standard stream as honest fallback" : "Off — standard YouTube Music streams"}</Text></View>
          <Switch value={muzoEnabled} onValueChange={toggleMuzo} trackColor={{ true: colors.accent }} accessibilityLabel="Muzo Lossless" />
        </View>
        <View style={[styles.featureRow, styles.featureRowLast]}>
          <View style={styles.moduleIcon}><Ionicons name="wifi-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={styles.moduleName}>Wi-Fi only</Text><Text style={styles.moduleMeta}>{muzoWifiOnly ? "FLAC is large — mobile data uses the standard stream" : "FLAC can stream on mobile data too"}</Text></View>
          <Switch value={muzoWifiOnly} onValueChange={setMuzoWifiOnly} trackColor={{ true: colors.accent }} accessibilityLabel="Lossless Wi-Fi only" />
        </View>
        <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
          <Text style={styles.moduleMeta}>{muzoKeySaved === null ? "Checking for a saved key…" : muzoKeySaved ? "Your Muzo API key is saved in this device's secure storage." : "No API key saved yet. Lossless needs your own free Muzo Data key (100 lookups/day; the music itself is unmetered)."}</Text>
          <TextInput value={muzoKeyDraft} onChangeText={setMuzoKeyDraft} placeholder="muzo_live_…" placeholderTextColor={colors.subtle} style={[styles.nameInput, { marginTop: 12 }]} autoCapitalize="none" autoCorrect={false} secureTextEntry accessibilityLabel="Muzo API key" />
          <View style={{ flexDirection: "row", gap: 10, marginTop: 12 }}>
            <Pressable onPress={saveMuzoKey} style={[styles.action, styles.actionInstalled]} accessibilityRole="button" accessibilityLabel="Save Muzo API key"><Text style={[styles.actionText, styles.actionTextInstalled]}>Save key</Text></Pressable>
            {muzoKeySaved ? <Pressable onPress={removeMuzoKey} style={styles.action} accessibilityRole="button" accessibilityLabel="Remove Muzo API key"><Text style={styles.actionText}>Remove key</Text></Pressable> : null}
            <Pressable onPress={() => void Linking.openURL("https://data.kouzu.in/console").catch(() => undefined)} style={styles.action} accessibilityRole="button" accessibilityLabel="Get a free Muzo API key"><Text style={styles.actionText}>Get free key</Text></Pressable>
          </View>
        </View>
      </View>
      <Pressable onPress={() => router.navigate("/stats")} style={styles.moreSettings}><Ionicons name="sparkles-outline" size={17} color={colors.accent} /><Text style={styles.moreSettingsText}>Open your Re'cap</Text><Ionicons name="chevron-forward" size={16} color={colors.subtle} /></Pressable>

      <Pressable onPress={() => setCatalogOpen((value) => !value)} style={[styles.addPanel, { marginTop: 24 }]}>
        <View style={{ flex: 1 }}>
          <Text style={styles.addTitle}>{catalogOpen ? "Close looks library" : "Looks library"}</Text>
          <Text style={styles.addSub}>Monochrome, Liquid Glass, Frosted UI and your own</Text>
        </View>
        <View style={styles.addIcon}><Ionicons name={catalogOpen ? "close" : "add"} size={30} color={colors.text} /></View>
      </Pressable>

      {catalogOpen ? <>
        <Text style={styles.sectionTitle}>Module Library</Text>
        {catalog.map((item) => {
          // "Active" reflects the look actually in effect, not a stale
          // installed flag that stayed "Added" after the user changed
          // accent/surface elsewhere.
          const active = activeAccent === item.accent && activeSurface === item.surface;
          return <View key={item.id} style={[styles.moduleCard, styles.moduleContent]}>
            <View style={styles.moduleIcon}><Ionicons name={item.icon as never} size={21} color={colors.accent} /></View>
            <View style={{ flex: 1 }}><Text style={styles.moduleName}>{item.name}</Text><Text style={styles.moduleMeta}>{item.kind} · {item.detail}</Text></View>
            <Pressable onPress={() => { if (!installed.includes(item.id)) install(item.id); applyLook(item.accent, item.surface); }} style={[styles.action, active && styles.actionInstalled]} accessibilityRole="button" accessibilityLabel={active ? `${item.name} look is active` : `Apply ${item.name} look`} accessibilityState={{ selected: active }}>
              <Text style={[styles.actionText, active && styles.actionTextInstalled]}>{active ? "Active" : "Apply"}</Text>
            </Pressable>
          </View>;
        })}
        
        <Pressable onPress={() => setModuleBuilderOpen(true)} style={styles.createModuleButton}><Ionicons name="add-circle-outline" size={17} color={colors.accent} /><Text style={styles.createModuleText}>Create your own module</Text></Pressable>
      </> : null}

      <View style={styles.sectionTop}><Text style={styles.sectionTitle}>Third-Party Modules</Text><Pressable onPress={importModule}><Text style={styles.link}>Import manifest</Text></Pressable></View>
      <Text style={styles.comingSoon}>Import a declarative appearance manifest. Modules are unsigned, run no code, and cannot access your library, queue or network.</Text>
      {extensions.map((extension) => <View key={extension.manifest.id} style={[styles.moduleCard, styles.moduleContent]}>
        <View style={styles.moduleIcon}><Ionicons name="extension-puzzle-outline" size={21} color={colors.accent} /></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.moduleName}>{extension.manifest.name}</Text>
          <Text style={styles.moduleMeta}>v{extension.manifest.version} · {extension.manifest.permissions.length ? `${extension.approvedPermissions.length}/${extension.manifest.permissions.length} legacy permissions granted` : "No permissions"}</Text>
          <Text style={styles.moduleFoot}>{extension.manifest.description}</Text>
        </View>
        {resolveModuleRuntime(extension.manifest, extension.approvedPermissions).status === "ready" ? <Pressable onPress={() => {
          const runtime = resolveModuleRuntime(extension.manifest, extension.approvedPermissions);
          if (runtime.status === "ready") applyLook(runtime.appearance.accent ?? activeAccent, runtime.appearance.surface ?? activeSurface);
        }} style={styles.action}><Text style={styles.actionText}>Apply</Text></Pressable> : null}
        <Pressable onPress={() => { setPermissionEditorId(extension.manifest.id); setApprovedPermissions([...extension.approvedPermissions]); }} style={styles.action}><Text style={styles.actionText}>Permissions</Text></Pressable>
        <Pressable onPress={() => Alert.alert("Remove module?", `Remove ${extension.manifest.name} and revoke its permissions?`, [{ text: "Cancel", style: "cancel" }, { text: "Remove", style: "destructive", onPress: () => removeExtension(extension.manifest.id) }])} style={styles.removeButton}><Ionicons name="trash-outline" size={16} color={colors.muted} /></Pressable>
      </View>)}

      <Text style={styles.sectionTitle}>Core Sources</Text>
      <Text style={styles.comingSoon}>Always on — these power search, playback and your local files.</Text>
      
      {installed.map((id) => {
        const item = sourceNames[id] ?? catalog.find((entry) => entry.id === id) ?? userModules.find((entry) => entry.id === id);
        if (!item) return null;
        return <View key={id} style={[styles.moduleCard, styles.moduleContent]}>
          <View style={[styles.moduleIcon, { backgroundColor: id === "youtube-music" ? "#F13B45" : id === "local-library" ? "#34343A" : "#25252A" }]}>
            <Ionicons name={(("icon" in item ? item.icon : "extension-puzzle-outline")) as never} size={23} color="#FFFFFF" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.moduleName}>{item.name}</Text>
            <Text style={styles.moduleMeta}>{id in sourceNames ? sourceNames[id].status : id.startsWith("user-") ? "On · Your custom module" : "On · Installed locally"}</Text>
            <Text style={styles.moduleFoot}>{id in sourceNames ? sourceNames[id].detail : "detail" in item ? item.detail : "Interface"}  |  {id in sourceNames ? sourceNames[id].version : "v1.0"}</Text>
          </View>
          {/* No reorder controls: module order affects nothing outside this
              list, so the old up/down buttons were dead UI. */}
          {id === "youtube-music" || id === "local-library" ? null : <Pressable onPress={() => id.startsWith("user-") ? deleteUserModule(id) : remove(id)} style={styles.removeButton} accessibilityRole="button" accessibilityLabel={`Remove ${item.name}`}><Ionicons name="close" size={17} color={colors.muted} /></Pressable>}
        </View>;
      })}

      <View style={styles.sectionTop}><Text style={styles.sectionTitle}>Your Custom Looks</Text><Pressable onPress={() => setBuilderOpen(true)}><Text style={styles.link}>Create new</Text></Pressable></View>
      {customLooks.length === 0 ? <View style={[styles.emptyCard, styles.emptyContent]}>
        <Ionicons name="color-palette-outline" size={24} color={colors.accent} />
        <Text style={styles.emptyTitle}>Design your own look</Text>
        <Text style={styles.emptyCopy}>Choose an accent and surface finish, name your design, and save it as a reusable module.</Text>
        <Pressable onPress={() => setBuilderOpen(true)} style={styles.primaryButton}><Text style={styles.primaryText}>Open look designer</Text></Pressable>
      </View> : customLooks.map((look) => <View key={look.id} style={[styles.moduleCard, styles.moduleContent]}>
        <View style={[styles.lookSwatch, { backgroundColor: accents.find((a) => a.id === look.accent)?.color }]} />
        <View style={{ flex: 1 }}><Text style={styles.moduleName}>{look.name}</Text><Text style={styles.moduleMeta}>{accents.find((a) => a.id === look.accent)?.label} · {surfaces.find((s) => s.id === look.surface)?.label} · {playerStyles.find((s) => s.id === (look.playerStyle ?? "standard"))?.label} player</Text></View>
        <Pressable onPress={() => applyLook(look.accent, look.surface, look.playerStyle ?? "standard")} style={[styles.action, activeThemeModule === "default" && activeAccent === look.accent && activeSurface === look.surface && activePlayerStyle === (look.playerStyle ?? "standard") && styles.actionInstalled]}><Text style={[styles.actionText, activeThemeModule === "default" && activeAccent === look.accent && activeSurface === look.surface && activePlayerStyle === (look.playerStyle ?? "standard") && styles.actionTextInstalled]}>{activeThemeModule === "default" && activeAccent === look.accent && activeSurface === look.surface && activePlayerStyle === (look.playerStyle ?? "standard") ? "Active" : "Apply"}</Text></Pressable>
        <Pressable onPress={() => deleteLook(look.id)} style={styles.removeButton}><Ionicons name="trash-outline" size={16} color={colors.muted} /></Pressable>
      </View>)}
      <Pressable onPress={() => router.navigate("/appearance")} style={styles.moreSettings}><Ionicons name="options-outline" size={17} color={colors.accent} /><Text style={styles.moreSettingsText}>Open all appearance controls</Text><Ionicons name="chevron-forward" size={16} color={colors.subtle} /></Pressable>
      <Text style={styles.footer}>Modules are managed locally. This build does not execute arbitrary third-party JavaScript or install unverified code.</Text>
    </ScrollView>

    <Modal visible={Boolean(pendingManifest || permissionEditorId)} transparent animationType="slide" onRequestClose={() => { setPendingManifest(null); setPermissionEditorId(null); }}>
      <View style={styles.modalBackdrop}><Pressable style={StyleSheet.absoluteFill} onPress={() => { setPendingManifest(null); setPermissionEditorId(null); }} accessibilityRole="button" accessibilityLabel="Close module permissions" /><View style={styles.sheet} accessibilityViewIsModal accessibilityLabel="Module permissions">
        <View style={styles.sheetHandle} />
        <View style={styles.sheetHeader}><View style={{ flex: 1 }}><Text style={styles.sheetEyebrow}>Module permissions</Text><Text style={styles.sheetTitle}>{pendingManifest ? "Review installation" : "Manage access"}</Text></View><Pressable onPress={() => { setPendingManifest(null); setPermissionEditorId(null); }} style={styles.closeSheet} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={20} color={colors.text} /></Pressable></View>
        <Text style={styles.moduleName}>{pendingManifest?.name ?? extensions.find((item) => item.manifest.id === permissionEditorId)?.manifest.name}</Text>
        <Text style={styles.moduleMeta}>{pendingManifest?.description ?? "Choose which capabilities this module may request."}</Text>
        {(pendingManifest ? pendingManifest.permissions : extensions.find((item) => item.manifest.id === permissionEditorId)?.manifest.permissions ?? []).map((permission) => {
          const labels: Partial<Record<ModulePermission, string>> = { read_library: "Read your music library (legacy)", manage_queue: "Add or reorder queue tracks (legacy)", network_access: "Connect to external network services (legacy)" };
          const checked = approvedPermissions.includes(permission);
          return <Pressable key={permission} onPress={() => setApprovedPermissions((current) => checked ? current.filter((item) => item !== permission) : [...current, permission])} style={styles.permissionRow}>
            <View style={{ flex: 1 }}><Text style={styles.surfaceText}>{labels[permission] ?? permission}</Text><Text style={styles.playerDetail}>{permission}</Text></View>
            <Ionicons name={checked ? "checkbox" : "square-outline"} size={22} color={checked ? colors.accent : colors.muted} />
          </Pressable>;
        })}
        <Text style={styles.moduleBuilderNote}>Declarative modules request no permissions and run no code. Legacy permission requests below can be revoked; nothing is granted by default.</Text>
        <Pressable onPress={() => {
          if (pendingManifest) installExtension(pendingManifest, approvedPermissions);
          else if (permissionEditorId) updateExtensionPermissions(permissionEditorId, approvedPermissions);
          setPendingManifest(null); setPermissionEditorId(null);
        }} style={styles.saveButton}><Text style={styles.saveText}>{pendingManifest ? "Install module" : "Save permissions"}</Text></Pressable>
      </View></View>
    </Modal>

    <Modal visible={moduleBuilderOpen} transparent animationType="slide" onRequestClose={() => setModuleBuilderOpen(false)}>
      <View style={styles.modalBackdrop}><Pressable style={StyleSheet.absoluteFill} onPress={() => setModuleBuilderOpen(false)} accessibilityRole="button" accessibilityLabel="Close create module" /><View style={styles.sheet} accessibilityViewIsModal accessibilityLabel="Create a module">
        <View style={styles.sheetHandle} />
        <View style={styles.sheetHeader}><View style={{ flex: 1 }}><Text style={styles.sheetEyebrow}>Personal extension</Text><Text style={styles.sheetTitle}>Create a module</Text></View><Pressable onPress={() => setModuleBuilderOpen(false)} style={styles.closeSheet} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={20} color={colors.text} /></Pressable></View>
        <Text style={styles.fieldLabel}>Module name</Text>
        <TextInput value={moduleName} onChangeText={setModuleName} placeholder="e.g. Study mix" placeholderTextColor={colors.subtle} style={styles.nameInput} maxLength={28} />
        <Text style={styles.fieldLabel}>Description</Text>
        <TextInput value={moduleDetail} onChangeText={setModuleDetail} placeholder="What is this module for?" placeholderTextColor={colors.subtle} style={[styles.nameInput, { height: 76, textAlignVertical: "top", paddingTop: 12 }]} maxLength={72} multiline />
        <Text style={styles.moduleBuilderNote}>This creates a personal module card in your setup. It does not execute external code or add an unsupported music source.</Text>
        <Pressable onPress={createModule} style={styles.saveButton}><Text style={styles.saveText}>Create module</Text></Pressable>
      </View></View>
    </Modal>
    <Modal visible={builderOpen} transparent animationType="slide" onRequestClose={() => setBuilderOpen(false)}>
      <View style={styles.modalBackdrop}><Pressable style={StyleSheet.absoluteFill} onPress={() => setBuilderOpen(false)} accessibilityRole="button" accessibilityLabel="Close create a look" /><View style={styles.sheet} accessibilityViewIsModal accessibilityLabel="Create a look">
        <View style={styles.sheetHandle} />
        <View style={styles.sheetHeader}><View style={{ flex: 1 }}><Text style={styles.sheetEyebrow}>Personal design</Text><Text style={styles.sheetTitle}>Create a look</Text></View><Pressable onPress={() => setBuilderOpen(false)} style={styles.closeSheet} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={20} color={colors.text} /></Pressable></View>
        <Text style={styles.fieldLabel}>Name your design</Text>
        <TextInput value={lookName} onChangeText={setLookName} placeholder="e.g. Midnight chrome" placeholderTextColor={colors.subtle} style={styles.nameInput} maxLength={28} />
        <Text style={styles.fieldLabel}>Accent colour</Text>
        <View style={styles.swatchGrid}>{accents.map((accent) => <Pressable key={accent.id} onPress={() => setLookAccent(accent.id)} style={[styles.swatchOption, lookAccent === accent.id && styles.swatchSelected]}><View style={[styles.swatchDot, { backgroundColor: accent.color }]} /><Text style={styles.swatchLabel}>{accent.label}</Text>{lookAccent === accent.id ? <Ionicons name="checkmark-circle" size={15} color={colors.accent} /> : null}</Pressable>)}</View>
        <Text style={styles.fieldLabel}>Surface finish</Text>
        <View style={styles.surfaceGrid}>{surfaces.map((surface) => <Pressable key={surface.id} onPress={() => setLookSurface(surface.id)} style={[styles.surfaceOption, lookSurface === surface.id && styles.surfaceSelected]}><Text style={styles.surfaceText}>{surface.label}</Text>{lookSurface === surface.id ? <Ionicons name="checkmark-circle" size={15} color={colors.accent} /> : null}</Pressable>)}</View>
        <Text style={styles.fieldLabel}>Player design</Text>
        <View style={styles.playerGrid}>{playerStyles.map((style) => <Pressable key={style.id} onPress={() => setLookPlayerStyle(style.id)} style={[styles.playerOption, lookPlayerStyle === style.id && styles.surfaceSelected]}><Ionicons name={style.icon as never} size={18} color={lookPlayerStyle === style.id ? colors.accent : colors.muted} /><View style={{ flex: 1 }}><Text style={styles.surfaceText}>{style.label}</Text><Text style={styles.playerDetail}>{style.detail}</Text></View>{lookPlayerStyle === style.id ? <Ionicons name="checkmark-circle" size={15} color={colors.accent} /> : null}</Pressable>)}</View>
        <Pressable onPress={createLook} style={styles.saveButton}><Text style={styles.saveText}>Save my look</Text></Pressable>
      </View></View>
    </Modal>
  </SafeAreaView>;
}

function makeStyles(c: ReturnType<typeof useTheme>["colors"], isDark: boolean) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.background },
  header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { flexDirection: "row", alignItems: "center", gap: 2, paddingBottom: 6 },
  backText: { color: c.accent, fontSize: 17 },
  title: { color: c.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  createButton: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 110 },
  intro: { color: c.muted, fontSize: 15, lineHeight: 20, marginBottom: 20 },
  addPanel: { minHeight: 76, borderRadius: 16, backgroundColor: c.surface, paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 },
  addIcon: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  addTitle: { color: c.text, fontSize: 17 }, addSub: { color: c.muted, fontSize: 15, marginTop: 2 },
  sectionTitle: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginBottom: 10, marginTop: 24 },
  sectionCopy: { color: c.muted, fontSize: 15, lineHeight: 20, marginBottom: 12 },
  moduleCard: { borderRadius: 16, marginBottom: 10, backgroundColor: c.surface }, moduleContent: { minHeight: 72, paddingHorizontal: 16, paddingVertical: 12, flexDirection: "row", alignItems: "center", gap: 12 },
  moduleIcon: { width: 44, height: 44, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  moduleName: { color: c.text, fontSize: 17 }, moduleMeta: { color: c.muted, fontSize: 15, lineHeight: 20, marginTop: 2 }, moduleFoot: { color: c.muted, fontSize: 13, marginTop: 2 },
  action: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999, backgroundColor: c.surfaceSoft }, actionInstalled: { backgroundColor: c.surfaceSoft },
  actionText: { color: c.accent, fontSize: 15, fontWeight: "600" }, actionTextInstalled: { color: c.muted },
  dragHandle: { width: 30, height: 42, alignItems: "center", justifyContent: "center" }, orderControls: { gap: 2, paddingLeft: 3 }, orderButton: { width: 30, height: 26, alignItems: "center", justifyContent: "center" },
  corePill: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 999, backgroundColor: c.surfaceSoft }, coreText: { color: c.muted, fontSize: 13 },
  removeButton: { width: 28, height: 30, alignItems: "center", justifyContent: "center" },
  comingSoon: { color: c.muted, fontSize: 13, lineHeight: 18, marginBottom: 12, marginTop: 2 },
  createModuleButton: { minHeight: 46, borderRadius: 12, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginBottom: 8 },
  createModuleText: { color: c.accent, fontSize: 17, fontWeight: "600" },
  moduleBuilderNote: { color: c.muted, fontSize: 13, lineHeight: 18, marginTop: 14 },
  permissionRow: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border, paddingVertical: 10 },
  sectionTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 24, marginBottom: 2 },
  link: { color: c.accent, fontSize: 15 },
  emptyCard: { borderRadius: 16, backgroundColor: c.surface }, emptyContent: { padding: 16, alignItems: "flex-start", gap: 8 },
  emptyTitle: { color: c.text, fontSize: 20, fontWeight: "600" }, emptyCopy: { color: c.muted, fontSize: 15, lineHeight: 20 },
  primaryButton: { backgroundColor: c.surfaceSoft, borderRadius: 12, paddingHorizontal: 18, minHeight: 46, justifyContent: "center", marginTop: 6 }, primaryText: { color: c.accent, fontSize: 17, fontWeight: "600" },
  lookSwatch: { width: 44, height: 44, borderRadius: 10 }, moreSettings: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 10, marginTop: 16, paddingHorizontal: 16, borderRadius: 16, backgroundColor: c.surface }, moreSettingsText: { color: c.text, fontSize: 17, flex: 1 },
  themeGrid: { gap: 10 },
  themeCard: { flexDirection: "row", alignItems: "center", gap: 14, padding: 14, borderRadius: 16, backgroundColor: c.surface, borderWidth: 1, borderColor: "transparent" },
  themeCardActive: { borderColor: c.accent },
  themePreview: { width: 64, height: 64, overflow: "hidden", justifyContent: "flex-end", padding: 8 },
  themePreviewBar: { height: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.35)" },
  themePreviewDot: { position: "absolute", top: 8, right: 8, width: 12, height: 12, borderRadius: 6 },
  themeCopy: { flex: 1, minWidth: 0 },
  featureCard: { borderRadius: 16, backgroundColor: c.surface, paddingHorizontal: 16 },
  featureRow: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
  featureRowLast: { borderBottomWidth: 0 },
  footer: { color: c.muted, fontSize: 13, lineHeight: 18, textAlign: "center", marginTop: 20 },
  modalBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.64)" },
  sheet: { backgroundColor: c.surfaceElevated, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 30 },
  sheetHandle: { width: 38, height: 4, borderRadius: 3, backgroundColor: c.subtle, alignSelf: "center", marginBottom: 17 },
  sheetHeader: { flexDirection: "row", alignItems: "center", marginBottom: 20 },
  sheetEyebrow: { color: c.muted, fontSize: 15 }, sheetTitle: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginTop: 2 },
  closeSheet: { width: 36, height: 36, borderRadius: 18, backgroundColor: c.surfaceSoft, alignItems: "center", justifyContent: "center" },
  fieldLabel: { color: c.text, fontSize: 17, fontWeight: "600", marginBottom: 8, marginTop: 18 },
  nameInput: { minHeight: 48, borderRadius: 12, backgroundColor: c.surface, color: c.text, paddingHorizontal: 14, fontSize: 17 },
  swatchGrid: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  swatchOption: { minWidth: "23%", flexGrow: 1, borderRadius: 12, backgroundColor: c.surface, padding: 10, flexDirection: "row", alignItems: "center", gap: 6 },
  swatchSelected: { backgroundColor: c.surfaceSoft },
  swatchDot: { width: 16, height: 16, borderRadius: 8 }, swatchLabel: { color: c.text, fontSize: 15, flex: 1 },
  surfaceGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  surfaceOption: { width: "48%", minHeight: 46, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  surfaceSelected: { backgroundColor: c.surfaceSoft },
  surfaceText: { color: c.text, fontSize: 17 },
  playerGrid: { gap: 8 }, playerOption: { minHeight: 60, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", gap: 10 }, playerDetail: { color: c.muted, fontSize: 13, marginTop: 2 },
  saveButton: { height: 50, borderRadius: 12, backgroundColor: c.surface, alignItems: "center", justifyContent: "center", marginTop: 24 },
  saveText: { color: c.accent, fontSize: 17, fontWeight: "600" }
}); }
