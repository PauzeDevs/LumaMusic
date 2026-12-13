import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { addNativeAudioStateListener, isNativeAudioEngineAvailable } from "../modules/luma-audio-engine/src";
import { SafeAreaView } from "react-native-safe-area-context";
import { usePlayerStore, type StreamQuality } from "../store/player";
import { usePreferencesStore, type ReverbPreset } from "../store/preferences";
import type { ThemePalette } from "../theme/colors";
import type { MusicTrack } from "../types/music";
import { useTheme } from "../theme/useTheme";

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
  const zeroPercent = (0 - minGain) / (maxGain - minGain) * 100;
  const valuePercent = (value - minGain) / (maxGain - minGain) * 100;
  const update = (x: number) => onChange(Math.round((Math.max(0, Math.min(width.current, x)) / width.current * (maxGain - minGain) + minGain) * 10) / 10);
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => update(event.nativeEvent.locationX),
    onPanResponderMove: (event) => update(event.nativeEvent.locationX)
  }), [onChange]);
  return <View style={styles.bandRow}>
    <View style={styles.bandLabels}><Text style={styles.bandFrequency}>{label}</Text><Text style={styles.bandValue}>{value > 0 ? "+" : ""}{value.toFixed(1)} dB</Text></View>
    <View onLayout={(event) => { width.current = event.nativeEvent.layout.width; }} {...responder.panHandlers} style={styles.sliderTouch}>
      <View style={[styles.sliderTrack, { backgroundColor: muted }]} />
      <View style={[styles.sliderZero, { left: `${zeroPercent}%` }]} />
      <View style={[styles.sliderFill, { width: `${Math.abs(valuePercent - zeroPercent)}%`, left: `${Math.min(valuePercent, zeroPercent)}%`, backgroundColor: accent }]} />
      <View style={[styles.sliderThumb, { left: `${valuePercent}%`, borderColor: accent }]} />
    </View>
    <Text style={styles.bandHint}>{detail ?? BANDS.find((band) => band.label === label)?.detail}</Text>
  </View>;
}

type SourceQualityInfo = { title: string; detail: string; format: string; mimeType: string; bitrate: string; status: string; note: string };

function getSourceQuality(track: MusicTrack | null, streamQuality: StreamQuality | null): SourceQualityInfo {
  if (!track) return { title: "No active source", detail: "Play a track to inspect its source.", format: "UNKNOWN", mimeType: "Unknown", bitrate: "Unknown", status: "WAITING", note: "Quality information appears when a source is active." };
  if (track.source === "youtube_music") {
    const bitrate = streamQuality?.bitrateKbps ? `${streamQuality.bitrateKbps} kbps` : "Unknown";
    return {
      title: "Provider stream",
      detail: streamQuality?.bitrateKbps ? `Resolver-reported stream bitrate: ${bitrate}.` : "Lossless delivery is not confirmed.",
      format: "YOUTUBE MUSIC",
      mimeType: streamQuality?.codec?.toUpperCase() ?? "Not exposed",
      bitrate,
      status: streamQuality?.bitrateKbps ? streamQuality.label.toUpperCase() : "NOT VERIFIED",
      note: "These are the stream details exposed by the resolver, not a decoded-output measurement. The current player does not verify bit depth or sample rate, and LumaMusic will not label this stream lossless."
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
  const stylesForScreen = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const { width } = useWindowDimensions();
  const equalizerEnabled = usePreferencesStore((state) => state.equalizerEnabled);
  const equalizerBands = usePreferencesStore((state) => state.equalizerBands);
  const setEqualizerEnabled = usePreferencesStore((state) => state.setEqualizerEnabled);
  const setEqualizerBand = usePreferencesStore((state) => state.setEqualizerBand);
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
  const spatialBalance = usePreferencesStore((state) => state.spatialBalance);
  const setSpatialBalance = usePreferencesStore((state) => state.setSpatialBalance);
  const reverbPreset = usePreferencesStore((state) => state.reverbPreset);
  const setReverbPreset = usePreferencesStore((state) => state.setReverbPreset);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const streamQuality = usePlayerStore((state) => state.streamQuality);
  const decodedAudioFormat = usePlayerStore((state) => state.decodedAudioFormat);
  const [tempoReadout, setTempoReadout] = useState<{ outgoing: number | null; incoming: number | null }>({ outgoing: null, incoming: null });
  useEffect(() => {
    if (Platform.OS !== "android" || !isNativeAudioEngineAvailable) return;
    const subscription = addNativeAudioStateListener((state) => {
      setTempoReadout({ outgoing: state.estimatedBpm ?? null, incoming: state.incomingEstimatedBpm ?? null });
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
  const advancedDspUnavailable = Boolean(currentTrack) && !nativeDspActive;
  const [balanceRailWidth, setBalanceRailWidth] = useState(1);
  const setBalanceFromX = (x: number) => setSpatialBalance(Math.max(-1, Math.min(1, (x / balanceRailWidth) * 2 - 1)));
  const balanceResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => setBalanceFromX(event.nativeEvent.locationX),
    onPanResponderMove: (event) => setBalanceFromX(event.nativeEvent.locationX)
  }), [balanceRailWidth]);
  const balancePercent = Math.round(Math.abs(spatialBalance) * 100);
  const balanceLabel = spatialBalance < -0.015 ? "LEFT " + balancePercent + "%" : spatialBalance > 0.015 ? "RIGHT " + balancePercent + "%" : "CENTRED";
  const dots = Array.from({ length: Math.ceil(width / 28) * 26 }, (_, index) => ({ left: (index % Math.ceil(width / 28)) * 28 + 7, top: Math.floor(index / Math.ceil(width / 28)) * 28 + 7 }));

  const applyPreset = (values: number[]) => values.forEach((value, index) => setEqualizerBand(index, value));

  return <SafeAreaView style={stylesForScreen.safe} edges={["top", "bottom"]}>
    <View pointerEvents="none" style={stylesForScreen.dotLayer}>{dots.map((dot, index) => <View key={index} style={[stylesForScreen.dot, { left: dot.left, top: dot.top }]} />)}</View>
    <View style={stylesForScreen.header}>
      <Pressable onPress={() => router.back()} style={stylesForScreen.back}><Ionicons name="chevron-back" size={23} color="#FFFFFF" /></Pressable>
      <View style={stylesForScreen.brandLockup}><Image source={require("../assets/lumamusic-icon.png")} style={stylesForScreen.brandLogo} /><View style={{ flex: 1 }}><Text style={stylesForScreen.eyebrow}>LUMAMUSIC</Text><Text style={stylesForScreen.title}>Audio Lab</Text></View></View>
      <View style={stylesForScreen.headerMark}><Ionicons name="options-outline" size={21} color="#FFFFFF" /></View>
    </View>
    <ScrollView contentContainerStyle={stylesForScreen.content} showsVerticalScrollIndicator={false}>
      <Text style={stylesForScreen.hero}>Make every{ "\n" }frequency yours.</Text>
      <Text style={stylesForScreen.intro}>Shape the sound, tune the space, and keep your settings saved on this device.</Text>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="options" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>01 · TONE CONTROL</Text><Text style={stylesForScreen.cardTitle}>Equalizer</Text></View>
          <Pressable disabled={effectsUnavailableForStream} onPress={() => setEqualizerEnabled(!equalizerEnabled)} style={[stylesForScreen.toggle, equalizerEnabled && stylesForScreen.toggleOn, effectsUnavailableForStream && { opacity: 0.35 }]}>
            <View style={[stylesForScreen.toggleDot, equalizerEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <View style={stylesForScreen.eqArtwork}>
          {[18, 35, 24, 46, 30, 52, 38, 25, 43, 34, 49, 28, 40, 20, 33, 46, 26, 39, 18].map((height, index) => <View key={index} style={[stylesForScreen.eqArtBar, { height, backgroundColor: index % 3 === 0 ? colors.accent : "#66666D" }]} />)}
        </View>
        <View style={[stylesForScreen.presetRow, effectsUnavailableForStream && { opacity: 0.35 }]} pointerEvents={effectsUnavailableForStream ? "none" : "auto"}>{PRESETS.map((preset) => <Pressable key={preset.label} onPress={() => applyPreset(preset.values)} style={stylesForScreen.presetChip}><Text style={stylesForScreen.presetText}>{preset.label}</Text></Pressable>)}</View>
        <View style={[stylesForScreen.bandGrid, (!equalizerEnabled || effectsUnavailableForStream) && { opacity: 0.42 }]} pointerEvents={equalizerEnabled && !effectsUnavailableForStream ? "auto" : "none"}>
          {BANDS.map((band, index) => <GainSlider key={band.label} label={band.label} value={equalizerBands[index] ?? 0} onChange={(value) => setEqualizerBand(index, value)} accent={colors.accent} muted="#38383E" styles={stylesForScreen} />)}
        </View>
        <View style={{ marginTop: 18, opacity: advancedDspUnavailable ? 0.4 : 1 }} pointerEvents={advancedDspUnavailable ? "none" : "auto"}><GainSlider label="PREAMP" detail="INPUT GAIN · −12 TO +6 dB" minGain={-12} maxGain={6} value={preampDb} onChange={setPreampDb} accent={colors.accent} muted="#38383E" styles={stylesForScreen} /></View>
        <View style={[stylesForScreen.cardHeader, { marginTop: 14 }]}>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.sectionLabel}>PEAK PROTECTION</Text><Text style={stylesForScreen.cardSub}>Prevent digital clipping after tone adjustments.</Text></View>
          <Pressable disabled={advancedDspUnavailable} onPress={() => setLimiterEnabled(!limiterEnabled)} style={[stylesForScreen.toggle, limiterEnabled && stylesForScreen.toggleOn, advancedDspUnavailable && { opacity: 0.4 }]}><View style={[stylesForScreen.toggleDot, limiterEnabled && stylesForScreen.toggleDotOn]} /></Pressable>
        </View>
        {advancedDspUnavailable ? <Text style={stylesForScreen.sourceNote}>Preamp and peak protection are currently applied on the native Android streaming path. They are saved for your next supported stream.</Text> : null}
        <View style={stylesForScreen.cardFooter}>
          <Text style={stylesForScreen.smallNote}>{equalizerEnabled ? "EQUALIZER ON" : "EQUALIZER OFF"} · ±12 dB</Text>
          <Pressable onPress={resetEqualizer}><Text style={stylesForScreen.reset}>Reset</Text></Pressable>
        </View>
        {streamingPlayback && effectsUnavailableForStream ? <Text style={stylesForScreen.sourceNote}>Live EQ is not available on this streaming route. Your saved settings remain available for supported playback.</Text> : streamingPlayback ? <Text style={stylesForScreen.sourceNote}>Live five-band EQ and limiting are processed by LumaMusic’s native Android audio engine.</Text> : localPlayback ? <Text style={stylesForScreen.sourceNote}>Live processing is active for this imported local track.</Text> : <Text style={stylesForScreen.sourceNote}>Your EQ settings are saved and will apply to the next supported track.</Text>}
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="water-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>02 · SPACE & DEPTH</Text><Text style={stylesForScreen.cardTitle}>Audio effects</Text></View>
          <View style={stylesForScreen.activePill}><Text style={stylesForScreen.activePillText}>{reverbPreset.toUpperCase()}</Text></View>
        </View>
        <Text style={stylesForScreen.sectionLabel}>REVERB PRESET</Text>
        <View style={[stylesForScreen.reverbGrid, effectsUnavailableForStream && { opacity: 0.4 }]} pointerEvents={effectsUnavailableForStream ? "none" : "auto"}>{REVERB_OPTIONS.map((option) => <Pressable key={option.value} onPress={() => setReverbPreset(option.value)} style={[stylesForScreen.reverbOption, reverbPreset === option.value && stylesForScreen.reverbActive]}><Text style={[stylesForScreen.reverbTitle, reverbPreset === option.value && stylesForScreen.reverbTitleActive]}>{option.label}</Text><Text style={stylesForScreen.reverbDetail}>{option.detail}</Text></Pressable>)}</View>
        <View style={stylesForScreen.separator} />
        <View style={stylesForScreen.balanceHeading}><View style={{ flex: 1 }}><Text style={stylesForScreen.sectionLabel}>STEREO BALANCE</Text><Text style={stylesForScreen.cardSub}>Shift the mix between left and right.</Text></View><Text style={stylesForScreen.balanceValue}>{balanceLabel}</Text></View>
        <View style={[stylesForScreen.balanceTouch, effectsUnavailableForStream && { opacity: 0.4 }]} pointerEvents={effectsUnavailableForStream ? "none" : "auto"} onLayout={(event) => { setBalanceRailWidth(Math.max(1, event.nativeEvent.layout.width)); }} {...balanceResponder.panHandlers}>
          <View style={stylesForScreen.balanceRail}><View style={stylesForScreen.balanceCenter} /><View style={[stylesForScreen.balanceThumb, { left: `${((spatialBalance + 1) / 2) * 100}%` }]} /></View>
        </View>
        <View style={stylesForScreen.balanceLabels}><Text style={stylesForScreen.balanceLabel}>LEFT</Text><Text style={stylesForScreen.balanceLabel}>CENTER</Text><Text style={stylesForScreen.balanceLabel}>RIGHT</Text></View>
        <Pressable disabled={effectsUnavailableForStream} style={[stylesForScreen.resetBalance, effectsUnavailableForStream && { opacity: 0.35 }]} onPress={() => setSpatialBalance(0)}><Text style={stylesForScreen.reset}>Reset balance</Text></Pressable>
        <Text style={stylesForScreen.sourceNote}>{streamingPlayback && effectsUnavailableForStream ? "Reverb and stereo balance are not available on this streaming route." : streamingPlayback ? "Reverb and stereo balance are applied by the native Android DSP engine." : localPlayback ? "Reverb and stereo balance are applied live to this local track." : "These effects are saved and apply when a supported track is playing."}</Text>
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="swap-horizontal-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>03 · TRACK TRANSITIONS</Text><Text style={stylesForScreen.cardTitle}>Auto Crossfade</Text></View>
          <Pressable onPress={() => setAutoCrossfadeEnabled(!autoCrossfadeEnabled)} style={[stylesForScreen.toggle, autoCrossfadeEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, autoCrossfadeEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <Text style={stylesForScreen.cardSub}>Blend the end of a track into the next queued track using two native playback decks. Available for Android YouTube Music streams; unsupported sources keep their normal transitions.</Text>
        <View style={[stylesForScreen.qualityMetaRow, { marginTop: 14 }]}>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>CURRENT BPM</Text><Text style={stylesForScreen.qualityMetaValue}>{tempoReadout.outgoing ? `${tempoReadout.outgoing} BPM` : "Analysing…"}</Text></View>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>NEXT DECK BPM</Text><Text style={stylesForScreen.qualityMetaValue}>{tempoReadout.incoming ? `${tempoReadout.incoming} BPM` : "Not analysed"}</Text></View>
        </View>
        <Text style={stylesForScreen.sourceNote}>Tempo is estimated from decoded audio and may be unavailable for quiet, sparse, or irregular tracks. The next deck is analysed only while it is processing audio; BPM readouts do not imply tempo or pitch matching.</Text>
        <View style={{ marginTop: 18 }}>
          <Text style={stylesForScreen.sectionLabel}>OVERLAP LENGTH</Text>
          <View style={stylesForScreen.presetRow}>
            {[3, 5, 8, 10].map((seconds) => <Pressable key={seconds} disabled={!autoCrossfadeEnabled} onPress={() => setCrossfadeDurationSeconds(seconds)} style={[stylesForScreen.presetChip, crossfadeDurationSeconds === seconds && { borderColor: colors.accent, backgroundColor: colors.surface } , !autoCrossfadeEnabled && { opacity: 0.4 }]}><Text style={[stylesForScreen.presetText, crossfadeDurationSeconds === seconds && { color: colors.accent }]}>{seconds}s</Text></Pressable>)}
          </View>
        </View>
        <View style={stylesForScreen.cardFooter}>
          <Text style={stylesForScreen.smallNote}>{autoCrossfadeEnabled ? "AUTO CROSSFADE ON" : "AUTO CROSSFADE OFF"} · {crossfadeDurationSeconds}s</Text>
          <Text style={stylesForScreen.smallNote}>ANDROID STREAMING</Text>
        </View>
      </View>

      <View style={stylesForScreen.featureCard}>
        <View style={stylesForScreen.cardHeader}>
          <View style={stylesForScreen.cardIcon}><Ionicons name="disc-outline" size={21} color={colors.accent} /></View>
          <View style={{ flex: 1 }}><Text style={stylesForScreen.cardEyebrow}>04 · SOURCE QUALITY</Text><Text style={stylesForScreen.cardTitle}>Audio quality</Text></View>
          <View style={stylesForScreen.soonPill}><Text style={stylesForScreen.soonText}>{sourceQuality.status}</Text></View>
        </View>
        <Text style={stylesForScreen.cardSub}>{sourceQuality.title} · {sourceQuality.detail}</Text>
        <View style={{ marginTop: 18 }}>
          <Text style={stylesForScreen.sectionLabel}>STREAM QUALITY</Text>
          <Text style={stylesForScreen.cardSub}>Preferred source bitrate; actual quality depends on formats available for each track.</Text>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
            {([{ value: "standard", label: "Standard", detail: "Best available" }, { value: "high", label: "High", detail: "Target 160 kbps" }, { value: "very_high", label: "Very High", detail: "Target 256 kbps" }] as const).map((option) => (
              <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ selected: audioQuality === option.value }} onPress={() => setAudioQuality(option.value)} style={{ flex: 1, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: audioQuality === option.value ? colors.accent : colors.border, backgroundColor: audioQuality === option.value ? colors.surface : "transparent" }}>
                <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>{option.label}</Text>
                <Text style={{ color: colors.muted, fontSize: 9, marginTop: 4 }}>{option.detail}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={[stylesForScreen.cardHeader, { marginTop: 18 }]}>
          <View style={{ flex: 1 }}>
            <Text style={stylesForScreen.sectionLabel}>DATA SAVER</Text>
            <Text style={stylesForScreen.cardSub}>Overrides quality preference and prefers formats at or below 128 kbps when available.</Text>
          </View>
          <Pressable accessibilityRole="switch" accessibilityState={{ checked: dataSaverEnabled }} onPress={() => setDataSaverEnabled(!dataSaverEnabled)} style={[stylesForScreen.toggle, dataSaverEnabled && stylesForScreen.toggleOn]}>
            <View style={[stylesForScreen.toggleDot, dataSaverEnabled && stylesForScreen.toggleDotOn]} />
          </Pressable>
        </View>
        <Text style={stylesForScreen.sourceNote}>High targets 160 kbps and Very High targets 256 kbps, falling back to the best available stream if unavailable. These are preferences, not guarantees; local files are not transcoded. Data Saver takes priority.</Text>
        <View style={stylesForScreen.qualityMetaRow}>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>FORMAT</Text><Text style={stylesForScreen.qualityMetaValue}>{sourceQuality.format}</Text></View>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>MIME TYPE</Text><Text style={stylesForScreen.qualityMetaValue}>{sourceQuality.mimeType}</Text></View>
          <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>BITRATE</Text><Text style={stylesForScreen.qualityMetaValue}>{sourceQuality.bitrate}</Text></View>
        </View>
        {nativeDspActive ? <>
          <Text style={[stylesForScreen.sectionLabel, { marginTop: 18 }]}>DECODED PCM · LIVE</Text>
          <View style={stylesForScreen.qualityMetaRow}>
            <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>SAMPLE RATE</Text><Text style={stylesForScreen.qualityMetaValue}>{decodedAudioFormat ? (decodedAudioFormat.sampleRateHz / 1000).toFixed(decodedAudioFormat.sampleRateHz % 1000 === 0 ? 0 : 1) + " kHz" : "Waiting…"}</Text></View>
            <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>CHANNELS</Text><Text style={stylesForScreen.qualityMetaValue}>{decodedAudioFormat ? (decodedAudioFormat.channelCount === 1 ? "Mono" : decodedAudioFormat.channelCount === 2 ? "Stereo" : decodedAudioFormat.channelCount + " ch") : "—"}</Text></View>
            <View style={stylesForScreen.qualityMeta}><Text style={stylesForScreen.smallNote}>PCM PRECISION</Text><Text style={stylesForScreen.qualityMetaValue}>{decodedAudioFormat ? (decodedAudioFormat.pcmEncoding === "PCM_FLOAT" ? "Float32" : "16-bit PCM") : "—"}</Text></View>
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
  dotLayer: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  dot: { position: "absolute", width: 3, height: 3, borderRadius: 2, backgroundColor: isDark ? "rgba(255,255,255,0.045)" : "rgba(0,0,0,0.035)" },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 13, borderBottomWidth: 1, borderBottomColor: colors.border },
  brandLockup: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  brandLogo: { width: 38, height: 38, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.18)" },
  back: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  eyebrow: { color: colors.accent, fontSize: 8, fontWeight: "800", letterSpacing: 1.6 },
  title: { color: colors.text, fontSize: 27, fontWeight: "900", letterSpacing: -0.8, marginTop: 2 },
  headerMark: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: 20, paddingTop: 21, paddingBottom: 38 },
  hero: { color: colors.text, fontSize: 37, lineHeight: 39, fontWeight: "900", letterSpacing: -1.6 },
  intro: { color: colors.muted, fontSize: 13, lineHeight: 20, marginTop: 10, marginBottom: 23, maxWidth: 320 },
  qualityMetaRow: { flexDirection: "row", gap: 8, marginTop: 16 },
  qualityMeta: { flex: 1, minWidth: 0, backgroundColor: colors.surfaceSoft, borderRadius: 12, padding: 10 },
  qualityMetaValue: { color: colors.text, fontSize: 11, fontWeight: "800", marginTop: 5 },
  featureCard: { backgroundColor: colors.surfaceElevated, borderRadius: 25, borderWidth: 1, borderColor: colors.border, padding: 18, marginBottom: 15, overflow: "hidden", shadowColor: "#000000", shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 5 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 11 },
  cardIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.surfaceSoft, alignItems: "center", justifyContent: "center" },
  cardEyebrow: { color: colors.muted, fontSize: 8, fontWeight: "800", letterSpacing: 1.2 },
  cardTitle: { color: "#FFFFFF", fontSize: 20, fontWeight: "800", letterSpacing: -0.5, marginTop: 2 },
  toggle: { width: 45, height: 27, borderRadius: 15, backgroundColor: colors.surfaceSoft, padding: 3, justifyContent: "center" },
  toggleOn: { backgroundColor: colors.accent },
  toggleDot: { width: 21, height: 21, borderRadius: 11, backgroundColor: "#FFFFFF" },
  toggleDotOn: { alignSelf: "flex-end" },
  eqArtwork: { height: 68, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, backgroundColor: colors.surface, borderRadius: 16, marginTop: 17, marginBottom: 15 },
  eqArtBar: { width: 5, borderRadius: 4 },
  presetRow: { flexDirection: "row", gap: 7, marginBottom: 15 },
  presetChip: { flex: 1, alignItems: "center", paddingVertical: 9, borderRadius: 11, backgroundColor: colors.surfaceSoft, borderWidth: 1, borderColor: colors.border },
  presetText: { color: colors.text, fontSize: 10, fontWeight: "700" },
  bandGrid: { gap: 14 },
  bandRow: { gap: 7 },
  bandLabels: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  bandFrequency: { color: colors.text, fontSize: 11, fontWeight: "800" },
  bandValue: { color: colors.muted, fontSize: 10, fontVariant: ["tabular-nums"] },
  sliderTouch: { height: 25, justifyContent: "center" },
  sliderTrack: { height: 4, borderRadius: 3, width: "100%" },
  sliderZero: { position: "absolute", width: 1, height: 12, backgroundColor: "#8A8A92", top: 6 },
  sliderFill: { position: "absolute", height: 4, borderRadius: 3 },
  sliderThumb: { position: "absolute", width: 14, height: 14, borderRadius: 8, marginLeft: -7, backgroundColor: "#FFFFFF", borderWidth: 2, top: 5 },
  bandHint: { color: "#73737C", fontSize: 7, fontWeight: "800", letterSpacing: 1.1 },
  cardFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 15 },
  smallNote: { color: colors.muted, fontSize: 8, fontWeight: "800", letterSpacing: 1 },
  reset: { color: colors.accent, fontSize: 10, fontWeight: "800" },
  sourceNote: { color: colors.muted, fontSize: 9, lineHeight: 14, marginTop: 13 },
  activePill: { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 9, backgroundColor: "rgba(255,255,255,0.08)" },
  activePillText: { color: colors.accent, fontSize: 8, fontWeight: "900", letterSpacing: 0.8 },
  sectionLabel: { color: colors.muted, fontSize: 8, fontWeight: "900", letterSpacing: 1.3 },
  reverbGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 13 },
  reverbOption: { flexGrow: 1, width: "47%", padding: 12, borderRadius: 13, backgroundColor: colors.surfaceSoft, borderWidth: 1, borderColor: colors.border },
  reverbActive: { borderColor: colors.accent, backgroundColor: "rgba(255,255,255,0.08)" },
  reverbTitle: { color: colors.muted, fontSize: 11, fontWeight: "800" },
  reverbTitleActive: { color: "#FFFFFF" },
  reverbDetail: { color: colors.subtle, fontSize: 9, marginTop: 4 },
  separator: { height: 1, backgroundColor: colors.border, marginVertical: 17 },
  balanceHeading: { flexDirection: "row", alignItems: "center", gap: 10 },
  cardSub: { color: "#A1A1A9", fontSize: 11, lineHeight: 17, marginTop: 7 },
  balanceValue: { color: colors.accent, fontSize: 9, fontWeight: "900" },
  balanceTouch: { height: 34, justifyContent: "center", marginTop: 10 },
  balanceRail: { height: 4, borderRadius: 3, backgroundColor: colors.surfaceSoft, position: "relative" },
  balanceCenter: { position: "absolute", left: "50%", top: -5, width: 1, height: 14, backgroundColor: "#A0A0A8" },
  balanceThumb: { position: "absolute", top: -6, width: 16, height: 16, borderRadius: 9, marginLeft: -8, backgroundColor: "#FFFFFF", borderWidth: 2, borderColor: colors.accent },
  balanceLabels: { width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  balanceLabel: { flex: 1, color: colors.text, fontSize: 12, fontWeight: "800", textAlign: "center", includeFontPadding: false },
  resetBalance: { alignSelf: "flex-end", paddingVertical: 8 },
  soonPill: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.surfaceSoft },
  soonText: { color: "#96969E", fontSize: 7, fontWeight: "900", letterSpacing: 0.6 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 16 },
  footerText: { color: colors.muted, fontSize: 10 }
}); }
