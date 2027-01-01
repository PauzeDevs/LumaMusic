import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { deleteOpenRouterApiKey, hasOpenRouterApiKey, setOpenRouterApiKey } from "../services/openRouterKeyStore";
import { addNativeAudioStateListener, isNativeAudioEngineAvailable } from "../modules/luma-audio-engine/src";
import { SafeAreaView } from "react-native-safe-area-context";
import { usePlayerStore, type StreamQuality } from "../store/player";
import { usePreferencesStore, type ReverbPreset } from "../store/preferences";
import type { ThemePalette } from "../theme/colors";
import type { MusicTrack } from "../types/music";
import { useTheme } from "../theme/useTheme";
import { createCoalescedCall } from "../services/coalescedCall";
import { useBottomContentPadding } from "../components/bottomChrome";

const BANDS = [
  { label: "60", detail: "SUB BASS", frequency: "60 Hz" },
  { label: "250", detail: "BASS", frequency: "250 Hz" },
  { label: "1K", detail: "MIDS", frequency: "1 kHz" },
  { label: "4K", detail: "PRESENCE", frequency: "4 kHz" },
  { label: "12K", detail: "AIR", frequency: "12 kHz" }
];
const PRESETS = [
  { label: "Flat", values: [0, 0, 0, 0, 0] },
  { label: "Bass", values: [7, 5, 0, -1, 1] },
  { label: "Vocal", values: [-2, 0, 4, 3, 1] },
  { label: "Bright", values: [0, -1, 1, 4, 6] }
];
const REVERB_OPTIONS: { value: ReverbPreset; label: string; detail: string }[] = [
  { value: "off", label: "Off", detail: "Original" },
  { value: "room", label: "Room", detail: "Intimate" },
  { value: "studio", label: "Studio", detail: "Controlled" },
  { value: "hall", label: "Hall", detail: "Wide space" }
];

function GainSlider({ label, detail, value, onChange, accent, muted, styles, minGain = -12, maxGain = 12 }: { label: string; detail?: string; value: number; onChange: (value: number) => void; accent: string; muted: string; styles: ReturnType<typeof makeStyles>; minGain?: number; maxGain?: number }) {
  const width = useRef(1);
  // Local drag value: the thumb follows the finger instantly, but the store
  // (and therefore persistence + the native DSP bridge) only receives
  // coalesced updates. Forwarding every PanResponder move crashed Audio Lab.
  const [dragValue, setDragValue] = useState<number | null>(null);
  const shownValue = dragValue ?? value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const coalescedRef = useRef<ReturnType<typeof createCoalescedCall<number>> | null>(null);
  if (!coalescedRef.current) coalescedRef.current = createCoalescedCall<number>((next) => onChangeRef.current(next), 80);
  useEffect(() => () => coalescedRef.current?.cancel(), []);
  const zeroPercent = (0 - minGain) / (maxGain - minGain) * 100;
  const valuePercent = (shownValue - minGain) / (maxGain - minGain) * 100;
  const update = (x: number) => {
    const next = Math.round((Math.max(0, Math.min(width.current, x)) / width.current * (maxGain - minGain) + minGain) * 10) / 10;
    setDragValue(next);
    coalescedRef.current?.push(next);
  };
  const finish = () => { coalescedRef.current?.flush(); setDragValue(null); };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => update(event.nativeEvent.locationX),
    onPanResponderMove: (event) => update(event.nativeEvent.locationX),
    onPanResponderRelease: finish,
    onPanResponderTerminate: finish
  }), [minGain, maxGain]);
  return <View style={styles.bandRow}>
    <View style={styles.bandLabels}><Text style={styles.bandFrequency}>{label}<Text style={styles.bandHint}>  {detail ?? BANDS.find((band) => band.label === label)?.detail}</Text></Text><Text style={styles.bandValue}>{shownValue > 0 ? "+" : ""}{shownValue.toFixed(1)} dB</Text></View>
    <View
      onLayout={(event) => { width.current = event.nativeEvent.layout.width; }}
      {...responder.panHandlers}
      style={styles.sliderTouch}
      accessibilityRole="adjustable"
      accessibilityLabel={`${label} gain`}
      accessibilityValue={{ min: minGain, max: maxGain, now: Math.round(shownValue), text: `${shownValue > 0 ? "+" : ""}${shownValue.toFixed(1)} decibels` }}
      accessibilityActions={[{ name: "increment", label: "Increase by 1 decibel" }, { name: "decrement", label: "Decrease by 1 decibel" }]}
      onAccessibilityAction={(event) => {
        const delta = event.nativeEvent.actionName === "increment" ? 1 : event.nativeEvent.actionName === "decrement" ? -1 : 0;
        if (delta !== 0) onChange(Math.max(minGain, Math.min(maxGain, Math.round((value + delta) * 10) / 10)));
      }}
    >
      <View style={[styles.sliderTrack, { backgroundColor: muted }]} />
      <View style={[styles.sliderZero, { left: `${zeroPercent}%` }]} />
      <View style={[styles.sliderFill, { width: `${Math.abs(valuePercent - zeroPercent)}%`, left: `${Math.min(valuePercent, zeroPercent)}%`, backgroundColor: accent }]} />
      <View style={[styles.sliderThumb, { left: `${valuePercent}%`, borderColor: accent }]} />
    </View>
  </View>;
}

type SourceQualityInfo = { title: string; detail: string; format: string; mimeType: string; bitrate: string; status: string; note: string };

function getSourceQuality(track: MusicTrack | null, streamQuality: StreamQuality | null): SourceQualityInfo {
  if (!track) return { title: "No active source", detail: "Play a track to inspect its source.", format: "UNKNOWN", mimeType: "Unknown", bitrate: "Unknown", status: "WAITING", note: "Quality information appears when a source is active." };
  if (track.source === "youtube_music") {
    if (streamQuality?.label === "Lossless") {
      return {
        title: "Muzo lossless stream",
        detail: "FLAC from Muzo Data, passed through untouched.",
        format: "FLAC",
        mimeType: "AUDIO/FLAC",
        bitrate: "Lossless",
        status: "LOSSLESS",
        note: "Bit depth and sample rate are the source file's own; Muzo does not transcode or upsample. FLAC uses far more data than the standard stream."
      };
    }
    const bitrate = streamQuality?.bitrateKbps ? `${streamQuality.bitrateKbps} kbps` : "Unknown";
    return {
      title: "Provider stream",
      detail: streamQuality?.note ?? (streamQuality?.bitrateKbps ? `Resolver-reported stream bitrate: ${bitrate}.` : "Lossless delivery is not confirmed."),
      format: "YOUTUBE MUSIC",
      mimeType: streamQuality?.codec?.toUpperCase() ?? "Not exposed",
      bitrate,
      status: streamQuality?.bitrateKbps ? streamQuality.label.toUpperCase() : "NOT VERIFIED",
      note: "These are the stream details exposed by the resolver, not a decoded-output measurement. LumaMusic labels a stream lossless only when Muzo actually returned FLAC."
    };
  }
  if (track.source === "local" && track.localUri) {
    const cleanUri = track.localUri.split(/[?#]/)[0];
    const extension = cleanUri.includes(".") ? cleanUri.split(".").pop()!.toLowerCase() : "";
    const losslessFormats = ["flac", "wav", "aiff", "aif", "ape", "wv", "tta", "dsf", "dff"];
    const lossyFormats = ["mp3", "aac", "ogg", "opus", "m4a", "wma"];
    if (losslessFormats.includes(extension)) return { title: "Lossless-capable format", detail: `${extension.toUpperCase()} file detected by extension.`, format: extension.toUpperCase(), mimeType: "Not read", bitrate: "Unknown", status: "FORMAT DETECTED", note: "The file extension suggests a lossless format, but the actual codec, bit depth, sample rate, and integrity have not been read from the file yet. Hi-Res is not assumed." };
    if (lossyFormats.includes(extension)) return { title: "Lossy format", detail: `${extension.toUpperCase()} file detected by extension.`, format: extension.toUpperCase(), mimeType: "Not read", bitrate: "Unknown", status: "FORMAT DETECTED", note: "This extension normally indicates a lossy format. The exact codec profile and bitrate are not exposed by the current player." };
    return { title: "Local audio file", detail: "Audio format not identified.", format: extension ? extension.toUpperCase() : "UNKNOWN", mimeType: "Not exposed", bitrate: "Unknown", status: "UNKNOWN", note: "The current player does not expose codec or stream metadata for this file." };
  }
  return { title: "Source metadata unavailable", detail: "No verified audio format information.", format: track.source.toUpperCase(), mimeType: "Not exposed", bitrate: "Unknown", status: "UNKNOWN", note: "The current source does not expose enough metadata to classify its audio quality." };
}

export default function AudioSettingsScreen() {
  const { colors, isDark } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const stylesForScreen = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const equalizerEnabled = usePreferencesStore((state) => state.equalizerEnabled);
  const equalizerBands = usePreferencesStore((state) => state.equalizerBands);
  const setEqualizerEnabled = usePreferencesStore((state) => state.setEqualizerEnabled);
  const setEqualizerBand = usePreferencesStore((state) => state.setEqualizerBand);
  const setEqualizerBands = usePreferencesStore((state) => state.setEqualizerBands);
  const resetEqualizer = usePreferencesStore((state) => state.resetEqualizer);
  const preampDb = usePreferencesStore((state) => state.preampDb);
  const setPreampDb = usePreferencesStore((state) => state.setPreampDb);
  const limiterEnabled = usePreferencesStore((state) => state.limiterEnabled);
  const setLimiterEnabled = usePreferencesStore((state) => state.setLimiterEnabled);
  const autoCrossfadeEnabled = usePreferencesStore((state) => state.autoCrossfadeEnabled);
  const setAutoCrossfadeEnabled = usePreferencesStore((state) => state.setAutoCrossfadeEnabled);
  const crossfadeDurationSeconds = usePreferencesStore((state) => state.crossfadeDurationSeconds);
  const dataSaverEnabled = usePreferencesStore((state) => state.dataSaverEnabled);
  const setDataSaverEnabled = usePreferencesStore((state) => state.setDataSaverEnabled);
  const audioQuality = usePreferencesStore((state) => state.audioQuality);
  const setAudioQuality = usePreferencesStore((state) => state.setAudioQuality);
  const setCrossfadeDurationSeconds = usePreferencesStore((state) => state.setCrossfadeDurationSeconds);
  const automixEnabled = usePreferencesStore((state) => state.automixEnabled);
  const setAutomixEnabled = usePreferencesStore((state) => state.setAutomixEnabled);
  const automixDurationSeconds = usePreferencesStore((state) => state.automixDurationSeconds);
  const setAutomixDurationSeconds = usePreferencesStore((state) => state.setAutomixDurationSeconds);
  const automixAiEnabled = usePreferencesStore((state) => state.automixAiEnabled);
  const setAutomixAiEnabled = usePreferencesStore((state) => state.setAutomixAiEnabled);
  const autoplayEnabled = usePreferencesStore((state) => state.autoplayEnabled);
  const setAutoplayEnabled = usePreferencesStore((state) => state.setAutoplayEnabled);
  const [openRouterKeyDraft, setOpenRouterKeyDraft] = useState("");
  const [openRouterKeySaved, setOpenRouterKeySaved] = useState(false);
  useEffect(() => { void hasOpenRouterApiKey().then(setOpenRouterKeySaved).catch(() => undefined); }, []);
  const spatialBalance = usePreferencesStore((state) => state.spatialBalance);
  const setSpatialBalance = usePreferencesStore((state) => state.setSpatialBalance);
  const reverbPreset = usePreferencesStore((state) => state.reverbPreset);
  const setReverbPreset = usePreferencesStore((state) => state.setReverbPreset);
  const spatialAudioEnabled = usePreferencesStore((state) => state.spatialAudioEnabled);
  const setSpatialAudioEnabled = usePreferencesStore((state) => state.setSpatialAudioEnabled);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const streamQuality = usePlayerStore((state) => state.streamQuality);
  const decodedAudioFormat = usePlayerStore((state) => state.decodedAudioFormat);
  const [tempoReadout, setTempoReadout] = useState<{ outgoing: number | null; incoming: number | null }>({ outgoing: null, incoming: null });
  useEffect(() => {
    if (Platform.OS !== "android" || !isNativeAudioEngineAvailable) return;
    const subscription = addNativeAudioStateListener((state) => {
      // Native emits state ~4x/sec during playback; only re-render this
      // screen when the BPM readout actually changes.
      setTempoReadout((previous) => {
        const outgoing = state.estimatedBpm ?? null;
        const incoming = state.incomingEstimatedBpm ?? null;
        return previous.outgoing === outgoing && previous.incoming === incoming ? previous : { outgoing, incoming };
      });
    });
    return () => subscription?.remove();
  }, []);
  const sourceQuality = getSourceQuality(currentTrack, streamQuality);
  const localPlayback = currentTrack?.source === "local";
  const streamingPlayback = currentTrack?.source === "youtube_music";
  // Android YouTube streams use the native Media3 + PCM DSP path. Other
  // streaming routes still bypass the Web Audio graph to protect playback.
  const nativeDspActive = streamingPlayback && Platform.OS === "android" && isNativeAudioEngineAvailable;
  const effectsUnavailableForStream = streamingPlayback && !nativeDspActive;
  // Preamp and limiter exist only in the native Android DSP path. Local
  // playback (Web Audio graph) has EQ/reverb/balance but no preamp or
  // limiter, and with no track nothing is being processed at all — so these
  // controls are disabled, not just dimmed, whenever native DSP is not live.
  const advancedDspUnavailable = !nativeDspActive;
  const [balanceRailWidth, setBalanceRailWidth] = useState(1);
  const balanceCallRef = useRef<ReturnType<typeof createCoalescedCall<number>> | null>(null);
  if (!balanceCallRef.current) balanceCallRef.current = createCoalescedCall<number>((next) => setSpatialBalance(next), 80);
  const setBalanceFromX = (x: number) => balanceCallRef.current?.push(Math.max(-1, Math.min(1, (x / balanceRailWidth) * 2 - 1)));
  const balanceResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => setBalanceFromX(event.nativeEvent.locationX),
    onPanResponderMove: (event) => setBalanceFromX(event.nativeEvent.locationX),
    onPanResponderRelease: () => balanceCallRef.current?.flush(),
    onPanResponderTerminate: () => balanceCallRef.current?.flush()
  }), [balanceRailWidth]);
  const balancePercent = Math.round(Math.abs(spatialBalance) * 100);
  const balanceLabel = spatialBalance < -0.015 ? "Left " + balancePercent + "%" : spatialBalance > 0.015 ? "Right " + balancePercent + "%" : "Centred";

  const applyPreset = (values: number[]) => setEqualizerBands(values);

  return <SafeAreaView style={stylesForScreen.safe} edges={["top", "bottom"]}>
    <View style={stylesForScreen.header}>
      <BackButton label="Back" fallback="/(tabs)/profile" />
      <Text style={stylesForScreen.title}>Audio Lab</Text>
    </View>
    <ScrollView contentContainerStyle={[stylesForScreen.content, { paddingBottom: bottomPadding }]} showsVerticalScrollIndicator={false}>
      <Text style={stylesForScreen.intro}>Shape the sound, tune the space, and keep your settings saved on this device.</Text>
      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="pulse-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>LumaMusic DSP engine</Text><Text style={stylesForScreen.cardTitle}>powered by LumaSonicX Technology</Text></View>
        </View>
        <Text style={stylesForScreen.cardSub}>Our own decoded-PCM DSP layer, running on-device in the native player: 5-band EQ, preamp and limiter, reverb, stereo balance, 3D Spatial widening (not Dolby Atmos), live BPM analysis, and the Automix transition engine. Bit-transparent bypass when everything is off — no processing, no colouration.</Text>
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="options" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>Tone control</Text><Text style={stylesForScreen.cardTitle}>Equalizer</Text></View>
          <Pressable disabled={effectsUnavailableForStream} accessibilityRole="switch" accessibilityLabel="Equalizer" accessibilityState={{ checked: equalizerEnabled, disabled: effectsUnavailableForStream }} onPress={() => setEqualizerEnabled(!equalizerEnabled)} style={[stylesForScreen.toggle, equalizerEnabled && stylesForScreen.toggleOn, effectsUnavailableForStream && { opacity: 0.35 }]}>
            <View style={[stylesForScreen.toggleDot, equalizerEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <View style={stylesForScreen.eqArtwork}>
          {[18, 35, 24, 46, 30, 52, 38, 25, 43, 34, 49, 28, 40, 20, 33, 46, 26, 39, 18].map((height, index) => <View key={index} style={[stylesForScreen.eqArtBar, { height, backgroundColor: index % 3 === 0 ? colors.accent : colors.subtle }]} />)}
        </View>
        <View style={[stylesForScreen.presetRow, effectsUnavailableForStream && { opacity: 0.35 }]} pointerEvents={effectsUnavailableForStream ? "none" : "auto"}>{PRESETS.map((preset) => <Pressable key={preset.label} onPress={() => applyPreset(preset.values)} style={stylesForScreen.presetChip} accessibilityRole="button" accessibilityLabel={`${preset.label} equalizer preset`}><Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={stylesForScreen.presetText}>{preset.label}</Text></Pressable>)}</View>
        <View style={[stylesForScreen.bandGrid, (!equalizerEnabled || effectsUnavailableForStream) && { opacity: 0.42 }]} pointerEvents={equalizerEnabled && !effectsUnavailableForStream ? "auto" : "none"}>
          {BANDS.map((band, index) => <GainSlider key={band.label} label={band.label} value={equalizerBands[index] ?? 0} onChange={(value) => setEqualizerBand(index, value)} accent={colors.accent} muted={colors.surfaceSoft} styles={stylesForScreen} />)}
        </View>
        <View style={{ marginTop: 18, opacity: advancedDspUnavailable ? 0.4 : 1 }} pointerEvents={advancedDspUnavailable ? "none" : "auto"}><GainSlider label="Preamp" detail={advancedDspUnavailable ? "Unavailable on this playback route · Android streaming only" : "Input gain · −12 to +6 dB"} minGain={-12} maxGain={6} value={preampDb} onChange={setPreampDb} accent={colors.accent} muted={colors.surfaceSoft} styles={stylesForScreen} /></View>
        <View style={[stylesForScreen.cardHeader, { marginTop: 14 }]}>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.sectionLabel}>Peak protection</Text><Text style={stylesForScreen.cardSub}>{advancedDspUnavailable ? "Unavailable on this playback route · Android streaming only." : "Prevent digital clipping after tone adjustments."}</Text></View>
          <Pressable disabled={advancedDspUnavailable} accessibilityRole="switch" accessibilityLabel="Peak protection limiter" accessibilityState={{ disabled: advancedDspUnavailable, checked: limiterEnabled }} onPress={() => setLimiterEnabled(!limiterEnabled)} style={[stylesForScreen.toggle, limiterEnabled && stylesForScreen.toggleOn, advancedDspUnavailable && { opacity: 0.4 }]}><View style={[stylesForScreen.toggleDot, limiterEnabled && stylesForScreen.toggleDotOn]} /></Pressable>
        </View>
        {advancedDspUnavailable ? <Text style={stylesForScreen.sourceNote}>Preamp and peak protection only run in the native Android streaming engine, so they are disabled here and are not applied to {localPlayback ? "this local track" : currentTrack ? "this playback route" : "anything right now"}. Your saved values ({preampDb > 0 ? "+" : ""}{preampDb.toFixed(1)} dB, limiter {limiterEnabled ? "on" : "off"}) will apply unchanged during Android streaming, where you can adjust them live.</Text> : null}
        <View style={stylesForScreen.cardFooter}>
          <Text style={stylesForScreen.smallNote}>{equalizerEnabled ? "Equalizer on" : "Equalizer off"} · ±12 dB</Text>
          <Pressable onPress={resetEqualizer} accessibilityRole="button" accessibilityLabel="Reset equalizer"><Text style={stylesForScreen.reset}>Reset</Text></Pressable>
        </View>
        {streamingPlayback && effectsUnavailableForStream ? <Text style={stylesForScreen.sourceNote}>Live EQ is not available on this streaming route. Your saved settings remain available for supported playback.</Text> : streamingPlayback ? <Text style={stylesForScreen.sourceNote}>Live five-band EQ, preamp and limiting are processed by LumaMusic’s native Android audio engine.</Text> : localPlayback ? <Text style={stylesForScreen.sourceNote}>Live EQ is active for this imported local track. Preamp and peak protection are not part of local playback and stay disabled above.</Text> : <Text style={stylesForScreen.sourceNote}>No track is playing, so nothing is being processed right now. Your EQ settings are saved and will apply to the next supported track.</Text>}
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="water-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>Space & depth</Text><Text style={stylesForScreen.cardTitle}>Audio effects</Text></View>
          <View style={stylesForScreen.activePill}><Text style={stylesForScreen.activePillText}>{effectsUnavailableForStream ? "UNAVAILABLE" : currentTrack ? reverbPreset.toUpperCase() : `SAVED · ${reverbPreset.toUpperCase()}`}</Text></View>
        </View>
        <Text style={stylesForScreen.sectionLabel}>Reverb preset</Text>
        <View style={[stylesForScreen.reverbGrid, effectsUnavailableForStream && { opacity: 0.4 }]} pointerEvents={effectsUnavailableForStream ? "none" : "auto"}>{REVERB_OPTIONS.map((option) => <Pressable key={option.value} onPress={() => setReverbPreset(option.value)} style={[stylesForScreen.reverbOption, reverbPreset === option.value && stylesForScreen.reverbActive]} accessibilityRole="radio" accessibilityLabel={`Reverb ${option.label}`} accessibilityState={{ selected: reverbPreset === option.value }}><Text style={[stylesForScreen.reverbTitle, reverbPreset === option.value && stylesForScreen.reverbTitleActive]}>{option.label}</Text><Text style={stylesForScreen.reverbDetail}>{option.detail}</Text></Pressable>)}</View>
        <View style={stylesForScreen.separator} />
        <View style={stylesForScreen.balanceHeading}><View style={{ flex: 1 }}><Text style={stylesForScreen.sectionLabel}>Stereo balance</Text><Text style={stylesForScreen.cardSub}>Shift the mix between left and right.</Text></View><Text style={stylesForScreen.balanceValue}>{balanceLabel}</Text></View>
        <View
          style={[stylesForScreen.balanceTouch, effectsUnavailableForStream && { opacity: 0.4 }]}
          pointerEvents={effectsUnavailableForStream ? "none" : "auto"}
          onLayout={(event) => { setBalanceRailWidth(Math.max(1, event.nativeEvent.layout.width)); }}
          {...balanceResponder.panHandlers}
          accessibilityRole="adjustable"
          accessibilityLabel="Stereo balance"
          accessibilityValue={{ min: -100, max: 100, now: Math.round(spatialBalance * 100), text: balanceLabel }}
          accessibilityActions={[{ name: "increment", label: "Move right" }, { name: "decrement", label: "Move left" }]}
          onAccessibilityAction={(event) => {
            const delta = event.nativeEvent.actionName === "increment" ? 0.1 : event.nativeEvent.actionName === "decrement" ? -0.1 : 0;
            if (delta !== 0) setSpatialBalance(Math.max(-1, Math.min(1, Math.round((spatialBalance + delta) * 100) / 100)));
          }}
        >
          <View style={stylesForScreen.balanceRail}><View style={stylesForScreen.balanceCenter} /><View style={[stylesForScreen.balanceThumb, { left: `${((spatialBalance + 1) / 2) * 100}%` }]} /></View>
        </View>
        <View style={stylesForScreen.balanceLabels}><Text style={stylesForScreen.balanceLabel}>Left</Text><Text style={stylesForScreen.balanceLabel}>Center</Text><Text style={stylesForScreen.balanceLabel}>Right</Text></View>
        <Pressable disabled={effectsUnavailableForStream} style={[stylesForScreen.resetBalance, effectsUnavailableForStream && { opacity: 0.35 }]} onPress={() => setSpatialBalance(0)} accessibilityRole="button" accessibilityLabel="Reset stereo balance" accessibilityState={{ disabled: effectsUnavailableForStream }}><Text style={stylesForScreen.reset}>Reset balance</Text></Pressable>
        <View style={stylesForScreen.separator} />
        <View style={[stylesForScreen.cardHeader, advancedDspUnavailable && { opacity: 0.4 }]}>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.sectionLabel}>3D Spatial</Text><Text style={stylesForScreen.cardSub}>{advancedDspUnavailable ? "Unavailable on this playback route · Android streaming only." : "Stereo widening with virtual-surround crossfeed. Best on headphones — this is widening, not Dolby Atmos."}</Text></View>
          <Pressable disabled={advancedDspUnavailable} accessibilityRole="switch" accessibilityLabel="3D Spatial" accessibilityState={{ disabled: advancedDspUnavailable, checked: spatialAudioEnabled }} onPress={() => setSpatialAudioEnabled(!spatialAudioEnabled)} style={[stylesForScreen.toggle, spatialAudioEnabled && stylesForScreen.toggleOn, advancedDspUnavailable && { opacity: 0.4 }]}><View style={[stylesForScreen.toggleDot, spatialAudioEnabled && stylesForScreen.toggleDotOn]} /></Pressable>
        </View>
        <Text style={stylesForScreen.sourceNote}>{streamingPlayback && effectsUnavailableForStream ? "Reverb and stereo balance are not available on this streaming route, so these controls are disabled. Your saved preset is kept for supported playback." : streamingPlayback ? "Reverb and stereo balance are applied by the native Android DSP engine." : localPlayback ? "Reverb and stereo balance are applied live to this local track." : "No track is playing, so these effects are not audible right now. They are saved and apply to local playback and native Android streaming."}</Text>
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="swap-horizontal-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>Track transitions</Text><Text style={stylesForScreen.cardTitle}>Auto Crossfade</Text></View>
          <Pressable accessibilityRole="switch" accessibilityLabel="Auto Crossfade" accessibilityState={{ checked: autoCrossfadeEnabled }} onPress={() => setAutoCrossfadeEnabled(!autoCrossfadeEnabled)} style={[stylesForScreen.toggle, autoCrossfadeEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, autoCrossfadeEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <Text style={stylesForScreen.cardSub}>Blend the end of a track into the next queued track using two native playback decks. Available for Android YouTube Music streams; unsupported sources keep their normal transitions.</Text>
        <View style={[stylesForScreen.qualityMetaRow, { marginTop: 14 }]}>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>Current BPM</Text><Text style={stylesForScreen.qualityMetaValue}>{tempoReadout.outgoing ? `${tempoReadout.outgoing} BPM` : "Analysing…"}</Text></View>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>Next deck BPM</Text><Text style={stylesForScreen.qualityMetaValue}>{tempoReadout.incoming ? `${tempoReadout.incoming} BPM` : "Not analysed"}</Text></View>
        </View>
        <Text style={stylesForScreen.sourceNote}>Tempo is estimated from decoded audio and may be unavailable for quiet, sparse, or irregular tracks. With Automix on, the next deck is analysed muted before the blend so its BPM can be beatmatched; with plain crossfade it is only prepared, not analysed.</Text>
        <View style={{ marginTop: 18 }}>
          <Text style={stylesForScreen.sectionLabel}>Overlap length</Text>
          <View style={stylesForScreen.presetRow}>
            {[3, 5, 8, 10].map((seconds) => <Pressable key={seconds} disabled={!autoCrossfadeEnabled} onPress={() => setCrossfadeDurationSeconds(seconds)} style={[stylesForScreen.presetChip, crossfadeDurationSeconds === seconds && { borderColor: colors.accent, backgroundColor: colors.surface } , !autoCrossfadeEnabled && { opacity: 0.4 }]} accessibilityRole="radio" accessibilityLabel={`Crossfade ${seconds} seconds`} accessibilityState={{ selected: crossfadeDurationSeconds === seconds, disabled: !autoCrossfadeEnabled }}><Text style={[stylesForScreen.presetText, crossfadeDurationSeconds === seconds && { color: colors.accent }]}>{seconds}s</Text></Pressable>)}
          </View>
        </View>
        <View style={stylesForScreen.cardFooter}>
          <Text style={stylesForScreen.smallNote}>{autoCrossfadeEnabled ? "Auto crossfade on" : "Auto crossfade off"} · {crossfadeDurationSeconds}s</Text>
          <Text style={stylesForScreen.smallNote}>Android streaming</Text>
        </View>
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="git-merge-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>DJ transitions</Text><Text style={stylesForScreen.cardTitle}>Automix</Text></View>
          <Pressable accessibilityRole="switch" accessibilityLabel="Automix" accessibilityState={{ checked: automixEnabled }} onPress={() => setAutomixEnabled(!automixEnabled)} style={[stylesForScreen.toggle, automixEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, automixEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <Text style={stylesForScreen.cardSub}>Automix, powered by LumaSonicX Technology. Before each blend the next song is analysed muted on-device (its intro is rewound, not skipped) and its measured BPM/energy are remembered for next time. Close tempos are beatmatched with a tempo stretch of at most ±8%, a beat-aligned start, bass EQ swap and an equal-power fade; tempos further apart, or songs whose tempo cannot be measured, get an honest timed crossfade instead of a forced stretch. Musical key is used only when a source provides it — the streaming catalogue usually does not, and no key is invented. Also toggleable above the queue.</Text>
        <View style={{ marginTop: 18 }}>
          <Text style={stylesForScreen.sectionLabel}>Blend length</Text>
          <View style={stylesForScreen.presetRow}>
            {[6, 8, 10, 12].map((seconds) => <Pressable key={seconds} disabled={!automixEnabled} onPress={() => setAutomixDurationSeconds(seconds)} style={[stylesForScreen.presetChip, automixDurationSeconds === seconds && { borderColor: colors.accent, backgroundColor: colors.surface }, !automixEnabled && { opacity: 0.4 }]} accessibilityRole="radio" accessibilityLabel={`Automix ${seconds} seconds`} accessibilityState={{ selected: automixDurationSeconds === seconds, disabled: !automixEnabled }}><Text style={[stylesForScreen.presetText, automixDurationSeconds === seconds && { color: colors.accent }]}>{seconds}s</Text></Pressable>)}
          </View>
        </View>
        <View style={[stylesForScreen.cardHeader, { marginTop: 18 }]}>
          <View style={{ flex: 1 }}>
            <Text style={stylesForScreen.sectionLabel}>Autoplay similar songs</Text>
            <Text style={stylesForScreen.cardSub}>When the queue ends, keep playing same-genre/similar songs from the catalogue, mixing familiar and new artists. No recent repeats.</Text>
          </View>
          <Pressable accessibilityRole="switch" accessibilityLabel="Autoplay" accessibilityState={{ checked: autoplayEnabled }} onPress={() => setAutoplayEnabled(!autoplayEnabled)} style={[stylesForScreen.toggle, autoplayEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, autoplayEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <View style={[stylesForScreen.cardHeader, { marginTop: 18 }]}>
          <View style={{ flex: 1 }}>
            <Text style={stylesForScreen.sectionLabel}>AI transition planner (optional)</Text>
            <Text style={stylesForScreen.cardSub}>Your own OpenRouter key. AI only sees the measured BPM/energy (and key when known) and picks blend length, curve and bass swap; tempo stretch is always calculated on-device, and the engine executes the validated plan. No key = rule planner, Automix still works.</Text>
          </View>
          <Pressable accessibilityRole="switch" accessibilityLabel="AI transition planner" accessibilityState={{ checked: automixAiEnabled }} onPress={() => setAutomixAiEnabled(!automixAiEnabled)} style={[stylesForScreen.toggle, automixAiEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, automixAiEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        {automixAiEnabled ? <View style={{ marginTop: 12 }}>
          <TextInput value={openRouterKeyDraft} onChangeText={setOpenRouterKeyDraft} placeholder={openRouterKeySaved ? "OpenRouter key saved in keystore" : "Paste your OpenRouter API key"} placeholderTextColor={colors.subtle} secureTextEntry autoCapitalize="none" autoCorrect={false} accessibilityLabel="OpenRouter API key" style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13 }} />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Save OpenRouter key" onPress={() => { void setOpenRouterApiKey(openRouterKeyDraft).then((ok) => { setOpenRouterKeySaved(ok); if (ok) setOpenRouterKeyDraft(""); }); }} style={[stylesForScreen.presetChip, { borderColor: colors.accent }]}><Text style={[stylesForScreen.presetText, { color: colors.accent }]}>Save key</Text></Pressable>
            {openRouterKeySaved ? <Pressable accessibilityRole="button" accessibilityLabel="Remove OpenRouter key" onPress={() => { void deleteOpenRouterApiKey().then(() => setOpenRouterKeySaved(false)); }} style={stylesForScreen.presetChip}><Text style={stylesForScreen.presetText}>Remove key</Text></Pressable> : null}
          </View>
        </View> : null}
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="disc-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>Source quality</Text><Text style={stylesForScreen.cardTitle}>Audio quality</Text></View>
          <View style={stylesForScreen.soonPill}><Text style={stylesForScreen.soonText}>{sourceQuality.status}</Text></View>
        </View>
        <Text style={stylesForScreen.cardSub}>{sourceQuality.title} · {sourceQuality.detail}</Text>
        <View style={{ marginTop: 18 }}>
          <Text style={stylesForScreen.sectionLabel}>Stream quality</Text>
          <Text style={stylesForScreen.cardSub}>Preferred source bitrate; actual quality depends on formats available for each track.</Text>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
            {([{ value: "standard", label: "Standard", detail: "Up to 128 kbps" }, { value: "high", label: "High", detail: "Up to 160 kbps" }, { value: "very_high", label: "Very High", detail: "Up to 256 kbps" }, { value: "lossless", label: "Lossless", detail: "FLAC via Muzo" }] as const).map((option) => (
              <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ selected: audioQuality === option.value }} onPress={() => setAudioQuality(option.value)} style={{ flex: 1, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: audioQuality === option.value ? colors.accent : colors.border, backgroundColor: audioQuality === option.value ? colors.surface : "transparent" }}>
                <Text style={{ color: colors.text, fontSize: 15, fontWeight: "600" }}>{option.label}</Text>
                <Text style={{ color: colors.muted, fontSize: 13, marginTop: 4 }}>{option.detail}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={[stylesForScreen.cardHeader, { marginTop: 18 }]}>
          <View style={{ flex: 1 }}>
            <Text style={stylesForScreen.sectionLabel}>Data saver</Text>
            <Text style={stylesForScreen.cardSub}>Overrides quality preference, prefers formats at or below 128 kbps, and turns off crossfade preloading so the next song is not buffered ahead.</Text>
          </View>
          <Pressable accessibilityRole="switch" accessibilityLabel="Data saver" accessibilityState={{ checked: dataSaverEnabled }} onPress={() => setDataSaverEnabled(!dataSaverEnabled)} style={[stylesForScreen.toggle, dataSaverEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, dataSaverEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <Text style={stylesForScreen.sourceNote}>Standard caps at 128 kbps, High at 160 kbps and Very High at 256 kbps. Lossless tries Muzo Data FLAC first (needs the Muzo module + your own API key in Modules) and honestly falls back to Very High when unavailable. Data Saver takes priority over all of these.</Text>
        <View style={stylesForScreen.qualityMetaRow}>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>Format</Text><Text style={stylesForScreen.qualityMetaValue}>{sourceQuality.format}</Text></View>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>MIME type</Text><Text style={stylesForScreen.qualityMetaValue}>{sourceQuality.mimeType}</Text></View>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>Bitrate</Text><Text style={stylesForScreen.qualityMetaValue}>{sourceQuality.bitrate}</Text></View>
        </View>
        {nativeDspActive ? <>
          <Text style={[stylesForScreen.sectionLabel, { marginTop: 18 }]}>Decoded PCM · Live</Text>
          <View style={stylesForScreen.qualityMetaRow}>
            <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>Sample rate</Text><Text style={stylesForScreen.qualityMetaValue}>{decodedAudioFormat ? (decodedAudioFormat.sampleRateHz / 1000).toFixed(decodedAudioFormat.sampleRateHz % 1000 === 0 ? 0 : 1) + " kHz" : "Waiting…"}</Text></View>
            <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>Channels</Text><Text style={stylesForScreen.qualityMetaValue}>{decodedAudioFormat ? (decodedAudioFormat.channelCount === 1 ? "Mono" : decodedAudioFormat.channelCount === 2 ? "Stereo" : decodedAudioFormat.channelCount + " ch") : "—"}</Text></View>
            <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>PCM precision</Text><Text style={stylesForScreen.qualityMetaValue}>{decodedAudioFormat ? (decodedAudioFormat.pcmEncoding === "PCM_FLOAT" ? "Float32" : "16-bit PCM") : "—"}</Text></View>
          </View>
          <Text style={stylesForScreen.sourceNote}>Decoded PCM format reported by Media3's audio processor before Luma DSP. This is not a claim about the original master or DAC output.</Text>
        </> : null}
        <Text style={stylesForScreen.sourceNote}>{sourceQuality.note}</Text>
      </View>

      <View style={stylesForScreen.footer}><Ionicons name="checkmark-circle-outline" size={16} color={colors.accent} /><Text style={stylesForScreen.footerText}>Your Audio Lab preferences are saved automatically.</Text></View>
    </ScrollView>
  </SafeAreaView>;
}

function makeStyles(colors: ThemePalette, isDark: boolean) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingBottom: 6 },
  backText: { color: colors.accent, fontSize: 17 },
  title: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 110 },
  intro: { color: colors.muted, fontSize: 15, lineHeight: 20, marginBottom: 22 },
  qualityMetaRow: { flexDirection: "row", gap: 8, marginTop: 16 },
  qualityMeta: { flex: 1, minWidth: 0, backgroundColor: colors.surfaceSoft, borderRadius: 12, padding: 12 },
  qualityMetaValue: { color: colors.text, fontSize: 15, fontWeight: "600", marginTop: 4 },
  featureCard: { backgroundColor: colors.surface, borderRadius: 16, paddingHorizontal: 18, paddingVertical: 18, marginBottom: 22, overflow: "hidden" },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 11 },
  cardIcon: { width: 34, alignItems: "center", justifyContent: "center" },
  cardEyebrow: { color: colors.muted, fontSize: 15 },
  cardTitle: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3, marginTop: 2 },
  toggle: { width: 45, height: 27, borderRadius: 15, backgroundColor: colors.surfaceSoft, padding: 3, justifyContent: "center" },
  toggleOn: { backgroundColor: colors.accent },
  toggleDot: { width: 21, height: 21, borderRadius: 11, backgroundColor: "#FFFFFF" },
  toggleDotOn: { alignSelf: "flex-end" },
  eqArtwork: { height: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, backgroundColor: colors.surfaceSoft, borderRadius: 12, marginTop: 16, marginBottom: 14 },
  eqArtBar: { width: 5, borderRadius: 4 },
  presetRow: { flexDirection: "row", gap: 8, marginBottom: 18 },
  presetChip: { flex: 1, minWidth: 0, alignItems: "center", paddingVertical: 10, paddingHorizontal: 4, borderRadius: 12, backgroundColor: colors.surfaceSoft },
  presetText: { color: colors.text, fontSize: 15, flex: 1, minWidth: 0, textAlign: "center" },
  bandGrid: { gap: 16 },
  bandRow: { gap: 6 },
  bandLabels: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  bandFrequency: { color: colors.text, fontSize: 15, fontWeight: "600" },
  bandValue: { color: colors.muted, fontSize: 15, fontVariant: ["tabular-nums"], minWidth: 64, textAlign: "right" },
  sliderTouch: { height: 25, justifyContent: "center" },
  sliderTrack: { height: 4, borderRadius: 3, width: "100%" },
  sliderZero: { position: "absolute", width: 1, height: 12, backgroundColor: colors.subtle, top: 6 },
  sliderFill: { position: "absolute", height: 4, borderRadius: 3 },
  sliderThumb: { position: "absolute", width: 14, height: 14, borderRadius: 8, marginLeft: -7, backgroundColor: "#FFFFFF", borderWidth: 2, top: 5 },
  bandHint: { color: colors.muted, fontSize: 12, fontWeight: "500", letterSpacing: 0.4 },
  cardFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 15 },
  smallNote: { color: colors.muted, fontSize: 13 },
  reset: { color: colors.accent, fontSize: 15 },
  sourceNote: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 14 },
  activePill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.surfaceSoft },
  activePillText: { color: colors.accent, fontSize: 13, fontWeight: "600" },
  sectionLabel: { color: colors.text, fontSize: 17, fontWeight: "600" },
  reverbGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 13 },
  reverbOption: { flexGrow: 1, width: "47%", padding: 12, borderRadius: 12, backgroundColor: colors.surfaceSoft },
  reverbActive: { backgroundColor: colors.surfaceSoft },
  reverbTitle: { color: colors.muted, fontSize: 15, fontWeight: "600" },
  reverbTitleActive: { color: colors.accent },
  reverbDetail: { color: colors.muted, fontSize: 13, marginTop: 3 },
  separator: { height: 1, backgroundColor: colors.border, marginVertical: 17 },
  balanceHeading: { flexDirection: "row", alignItems: "center", gap: 10 },
  cardSub: { color: colors.muted, fontSize: 15, lineHeight: 20, marginTop: 4 },
  balanceValue: { color: colors.accent, fontSize: 15, fontWeight: "600" },
  balanceTouch: { height: 34, justifyContent: "center", marginTop: 10 },
  balanceRail: { height: 4, borderRadius: 3, backgroundColor: colors.surfaceSoft, position: "relative" },
  balanceCenter: { position: "absolute", left: "50%", top: -5, width: 1, height: 14, backgroundColor: colors.subtle },
  balanceThumb: { position: "absolute", top: -6, width: 16, height: 16, borderRadius: 9, marginLeft: -8, backgroundColor: "#FFFFFF", borderWidth: 2, borderColor: colors.accent },
  balanceLabels: { width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  balanceLabel: { flex: 1, color: colors.muted, fontSize: 13, textAlign: "center", includeFontPadding: false },
  resetBalance: { alignSelf: "flex-end", paddingVertical: 8 },
  soonPill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.surfaceSoft },
  soonText: { color: colors.muted, fontSize: 13 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 16 },
  footerText: { color: colors.muted, fontSize: 13, lineHeight: 18 }
}); }
