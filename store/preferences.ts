import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistedJSONStorage, STORE_MAX_BYTES } from "./persistedStorage";
import { clampedNumber, oneOf, PREFERENCE_ENUMS, sanitizePreferences } from "./validation";
import type { ThemeModuleId } from "../theme/themeModules";
export type { ThemeModuleId };
export type ProgressBarStyle = "apple" | "classic" | "waveform";
export type ReverbPreset = "off" | "room" | "studio" | "hall";
export type AccentTheme = "red" | "violet" | "blue" | "green" | "amber" | "rose" | "arctic" | "mono";
export type PlayerStyle = "standard" | "vinyl" | "poster" | "compact";
export type SurfaceStyle = "liquid" | "frosted" | "clear" | "matte";
export type AppearanceMode = "system" | "light" | "dark";
export type MotionStyle = "full" | "subtle" | "off";
export type LyricsProviderPreference = "auto" | "lrclib" | "lyrics-ovh";
export type AudioQualityPreference = "standard" | "high" | "very_high" | "lossless";
export type EqualizerBand = number;
export type PreferencesState = {
  progressBarStyle: ProgressBarStyle; spatialBalance: number; reverbPreset: ReverbPreset; equalizerEnabled: boolean; equalizerBands: EqualizerBand[]; preampDb: number; limiterEnabled: boolean; spatialAudioEnabled: boolean;
  accentTheme: AccentTheme; appearanceMode: AppearanceMode; motionStyle: MotionStyle; compactRows: boolean;
  playerStyle: PlayerStyle; surfaceStyle: SurfaceStyle; themeModule: ThemeModuleId; animationIntensity: number;
  autoCrossfadeEnabled: boolean; crossfadeDurationSeconds: number; dataSaverEnabled: boolean; audioQuality: AudioQualityPreference; lyricsProvider: LyricsProviderPreference; lyricsSyncOffsetMs: number;
  profileName: string; lyricsEnabled: boolean; musicVideoEnabled: boolean; statsEnabled: boolean; muzoEnabled: boolean; muzoWifiOnly: boolean;
  automixEnabled: boolean; automixDurationSeconds: number; automixAiEnabled: boolean; automixAiModel: string; autoplayEnabled: boolean;
  setProgressBarStyle: (style: ProgressBarStyle) => void; setSpatialBalance: (balance: number) => void;
  setEqualizerEnabled: (enabled: boolean) => void; setEqualizerBand: (index: number, gain: number) => void; setEqualizerBands: (bands: number[]) => void; resetEqualizer: () => void; setPreampDb: (gain: number) => void; setLimiterEnabled: (enabled: boolean) => void; setSpatialAudioEnabled: (enabled: boolean) => void;
  setReverbPreset: (preset: ReverbPreset) => void; setAccentTheme: (theme: AccentTheme) => void;
  setAppearanceMode: (mode: AppearanceMode) => void; setMotionStyle: (style: MotionStyle) => void; setCompactRows: (compact: boolean) => void;
  setPlayerStyle: (style: PlayerStyle) => void; setSurfaceStyle: (style: SurfaceStyle) => void; setThemeModule: (module: ThemeModuleId) => void; setAnimationIntensity: (intensity: number) => void;
  setAutoCrossfadeEnabled: (enabled: boolean) => void; resetPreferences: () => void; setCrossfadeDurationSeconds: (seconds: number) => void; setDataSaverEnabled: (enabled: boolean) => void; setAudioQuality: (quality: AudioQualityPreference) => void; setLyricsProvider: (provider: LyricsProviderPreference) => void; setLyricsSyncOffsetMs: (offsetMs: number) => void;
  setProfileName: (name: string) => void; setLyricsEnabled: (enabled: boolean) => void; setMusicVideoEnabled: (enabled: boolean) => void; setStatsEnabled: (enabled: boolean) => void; setMuzoEnabled: (enabled: boolean) => void; setMuzoWifiOnly: (enabled: boolean) => void;
  setAutomixEnabled: (enabled: boolean) => void; setAutomixDurationSeconds: (seconds: number) => void; setAutomixAiEnabled: (enabled: boolean) => void; setAutomixAiModel: (model: string) => void; setAutoplayEnabled: (enabled: boolean) => void;
};

export type PreferencesSnapshot = Pick<PreferencesState,
  | "progressBarStyle" | "spatialBalance" | "reverbPreset" | "equalizerEnabled" | "equalizerBands" | "preampDb" | "limiterEnabled" | "spatialAudioEnabled"
  | "accentTheme" | "appearanceMode" | "motionStyle" | "compactRows"
  | "playerStyle" | "surfaceStyle" | "themeModule" | "animationIntensity" | "autoCrossfadeEnabled" | "crossfadeDurationSeconds" | "dataSaverEnabled" | "audioQuality" | "lyricsProvider" | "lyricsSyncOffsetMs"
  | "profileName" | "lyricsEnabled" | "musicVideoEnabled" | "statsEnabled" | "muzoEnabled" | "muzoWifiOnly"
  | "automixEnabled" | "automixDurationSeconds" | "automixAiEnabled" | "automixAiModel" | "autoplayEnabled"
>;
export const usePreferencesStore = create<PreferencesState>()(persist((set) => ({
  progressBarStyle: "apple", spatialBalance: 0, reverbPreset: "off", equalizerEnabled: false, equalizerBands: [0, 0, 0, 0, 0], preampDb: 0, limiterEnabled: false, spatialAudioEnabled: false,
  accentTheme: "red", appearanceMode: "dark", motionStyle: "full", compactRows: false,
  playerStyle: "standard", surfaceStyle: "matte", themeModule: "default", animationIntensity: 65,
  autoCrossfadeEnabled: false, crossfadeDurationSeconds: 5, dataSaverEnabled: false, audioQuality: "standard", lyricsProvider: "auto", lyricsSyncOffsetMs: 0,
  profileName: "", lyricsEnabled: true, musicVideoEnabled: true, statsEnabled: true, muzoEnabled: false, muzoWifiOnly: false,
  automixEnabled: false, automixDurationSeconds: 8, automixAiEnabled: false, automixAiModel: "openai/gpt-4o-mini", autoplayEnabled: true,
  setProgressBarStyle: (progressBarStyle) => set({ progressBarStyle: oneOf(progressBarStyle, PREFERENCE_ENUMS.progressBarStyle, "apple") }),
  setSpatialBalance: (spatialBalance) => { if (Number.isFinite(spatialBalance)) set({ spatialBalance: clampedNumber(spatialBalance, -1, 1, 0) }); },
  setReverbPreset: (reverbPreset) => set({ reverbPreset: oneOf(reverbPreset, PREFERENCE_ENUMS.reverbPreset, "off") }),
  setEqualizerEnabled: (equalizerEnabled) => set({ equalizerEnabled: equalizerEnabled === true }),
  setEqualizerBand: (index, gain) => { if (!Number.isInteger(index) || index < 0 || index > 4 || !Number.isFinite(gain)) return; set((state) => ({ equalizerBands: [0,1,2,3,4].map((band) => band === index ? clampedNumber(gain, -12, 12, 0) : clampedNumber(state.equalizerBands[band], -12, 12, 0)) })); },
  setEqualizerBands: (bands) => set({ equalizerBands: [0,1,2,3,4].map((band) => clampedNumber(bands?.[band], -12, 12, 0)) }),
  resetEqualizer: () => set({ equalizerBands: [0, 0, 0, 0, 0] }),
  setPreampDb: (preampDb) => { if (Number.isFinite(preampDb)) set({ preampDb: Math.max(-12, Math.min(6, preampDb)) }); },
  setLimiterEnabled: (limiterEnabled) => set({ limiterEnabled: limiterEnabled === true }),
  setSpatialAudioEnabled: (spatialAudioEnabled) => set({ spatialAudioEnabled: spatialAudioEnabled === true }),
  setAccentTheme: (accentTheme) => set({ accentTheme: oneOf(accentTheme, PREFERENCE_ENUMS.accentTheme, "red") }),
  setAppearanceMode: (appearanceMode) => set({ appearanceMode: oneOf(appearanceMode, PREFERENCE_ENUMS.appearanceMode, "dark") }),
  setMotionStyle: (motionStyle) => set({ motionStyle: oneOf(motionStyle, PREFERENCE_ENUMS.motionStyle, "full") }),
  setCompactRows: (compactRows) => set({ compactRows: compactRows === true }),
  setPlayerStyle: (playerStyle) => set({ playerStyle: oneOf(playerStyle, PREFERENCE_ENUMS.playerStyle, "standard") }),
  setSurfaceStyle: (surfaceStyle) => set({ surfaceStyle: oneOf(surfaceStyle, PREFERENCE_ENUMS.surfaceStyle, "matte") }),
  setThemeModule: (themeModule) => set({ themeModule: oneOf(themeModule, PREFERENCE_ENUMS.themeModule, "default") }),
  setAnimationIntensity: (animationIntensity) => { if (Number.isFinite(animationIntensity)) set({ animationIntensity: clampedNumber(animationIntensity, 0, 100, 65) }); },
  setAutoCrossfadeEnabled: (autoCrossfadeEnabled) => set({ autoCrossfadeEnabled: autoCrossfadeEnabled === true }),
  setCrossfadeDurationSeconds: (crossfadeDurationSeconds) => {
    if (Number.isFinite(crossfadeDurationSeconds)) set({ crossfadeDurationSeconds: Math.max(1, Math.min(12, crossfadeDurationSeconds)) });
  },
  setDataSaverEnabled: (dataSaverEnabled) => set({ dataSaverEnabled: dataSaverEnabled === true }),
  setAudioQuality: (audioQuality) => set({ audioQuality: oneOf(audioQuality, PREFERENCE_ENUMS.audioQuality, "standard") }),
  setLyricsProvider: (lyricsProvider) => set({ lyricsProvider: oneOf(lyricsProvider, PREFERENCE_ENUMS.lyricsProvider, "auto") }),
  setLyricsSyncOffsetMs: (lyricsSyncOffsetMs) => {
    if (Number.isFinite(lyricsSyncOffsetMs)) set({ lyricsSyncOffsetMs: Math.max(-10_000, Math.min(10_000, Math.round(lyricsSyncOffsetMs / 250) * 250)) });
  },
  setProfileName: (profileName) => set({ profileName: typeof profileName === "string" ? profileName.trim().slice(0, 40) : "" }),
  setLyricsEnabled: (lyricsEnabled) => set({ lyricsEnabled: lyricsEnabled === true }),
  setMusicVideoEnabled: (musicVideoEnabled) => set({ musicVideoEnabled: musicVideoEnabled === true }),
  setStatsEnabled: (statsEnabled) => set({ statsEnabled: statsEnabled === true }),
  setMuzoEnabled: (muzoEnabled) => set({ muzoEnabled: muzoEnabled === true }),
  setMuzoWifiOnly: (muzoWifiOnly) => set({ muzoWifiOnly: muzoWifiOnly === true }),
  setAutomixEnabled: (automixEnabled) => set({ automixEnabled: automixEnabled === true }),
  setAutomixDurationSeconds: (automixDurationSeconds) => { if (Number.isFinite(automixDurationSeconds)) set({ automixDurationSeconds: Math.max(6, Math.min(12, automixDurationSeconds)) }); },
  setAutomixAiEnabled: (automixAiEnabled) => set({ automixAiEnabled: automixAiEnabled === true }),
  setAutomixAiModel: (automixAiModel) => set({ automixAiModel: typeof automixAiModel === "string" && automixAiModel.trim() ? automixAiModel.trim().slice(0, 120) : "openai/gpt-4o-mini" }),
  setAutoplayEnabled: (autoplayEnabled) => set({ autoplayEnabled: autoplayEnabled === true }),
  resetPreferences: () => set(sanitizePreferences(null))
}), {
  name: "lumamusic-preferences",
  storage: persistedJSONStorage("lumamusic-preferences", STORE_MAX_BYTES.preferences),
  version: 1,
  migrate: (persisted) => sanitizePreferences(persisted),
  merge: (persisted, current) => ({ ...current, ...sanitizePreferences(persisted) }),
  partialize: (state) => ({
    progressBarStyle: state.progressBarStyle, spatialBalance: state.spatialBalance, reverbPreset: state.reverbPreset,
    equalizerEnabled: state.equalizerEnabled, equalizerBands: state.equalizerBands, preampDb: state.preampDb, limiterEnabled: state.limiterEnabled, spatialAudioEnabled: state.spatialAudioEnabled,
    accentTheme: state.accentTheme, appearanceMode: state.appearanceMode, motionStyle: state.motionStyle, compactRows: state.compactRows,
    playerStyle: state.playerStyle, surfaceStyle: state.surfaceStyle, themeModule: state.themeModule, animationIntensity: state.animationIntensity,
    autoCrossfadeEnabled: state.autoCrossfadeEnabled, crossfadeDurationSeconds: state.crossfadeDurationSeconds, dataSaverEnabled: state.dataSaverEnabled, audioQuality: state.audioQuality, lyricsProvider: state.lyricsProvider, lyricsSyncOffsetMs: state.lyricsSyncOffsetMs,
    profileName: state.profileName, lyricsEnabled: state.lyricsEnabled, musicVideoEnabled: state.musicVideoEnabled, statsEnabled: state.statsEnabled, muzoEnabled: state.muzoEnabled, muzoWifiOnly: state.muzoWifiOnly,
    automixEnabled: state.automixEnabled, automixDurationSeconds: state.automixDurationSeconds, automixAiEnabled: state.automixAiEnabled, automixAiModel: state.automixAiModel, autoplayEnabled: state.autoplayEnabled
  })
}));
