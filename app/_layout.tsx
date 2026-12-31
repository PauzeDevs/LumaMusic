import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { AppState, useColorScheme, View } from "react-native";
import { useEffect } from "react";
import { DotPattern } from "../components/DotPattern";
import { MiniPlayer } from "../components/MiniPlayer";
import { StatusBar } from "expo-status-bar";
import { AudioPlayerProvider } from "../providers/AudioPlayerProvider";
import { GlassBlurTarget } from "../modules/liquid-glass/src/GlassBlurTarget";
import { useTheme } from "../theme/useTheme";
import { registerIfAlreadyAllowed } from "../services/notifications";
import { useNotificationPreferences } from "../store/notificationPreferences";
import { usePreferencesStore } from "../store/preferences";
import { usePersistedStoresHydrated, whenPersistedStoresHydrated } from "../store/hydration";
import { flushPersistedStores } from "../store/persistedStorage";
import { darkColors, lightColors } from "../theme/colors";
import { CrashBoundary } from "../components/CrashBoundary";
import { installCrashCapture, promptToSharePendingCrashLog } from "../services/crashLog";

// Install before first render so an early fatal is captured too; the
// share prompt for a previous crash waits for hydration in RootLayout.
installCrashCapture();

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, gcTime: 2 * 60_000, retry: 1, refetchOnWindowFocus: false } } });
function ThemedNavigator() {
  const { colors, isDark } = useTheme();
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const transitionDuration = motionStyle === "off" ? 0 : motionStyle === "subtle" ? 180 : 320;
  const screenAnimation = (animation: "fade" | "slide_from_right" | "slide_from_bottom" | "fade_from_bottom") => motionStyle === "off" ? "none" : animation;
  return <GlassBlurTarget><View style={{ flex: 1, backgroundColor: colors.background }}>
    <DotPattern />
    <StatusBar style={isDark ? "light" : "dark"} />
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background, flex: 1 }, animation: screenAnimation("fade_from_bottom"), animationDuration: transitionDuration }}>
      <Stack.Screen name="(tabs)" options={{ animation: screenAnimation("fade"), animationDuration: transitionDuration }} />
      <Stack.Screen name="notifications" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="privacy" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="appearance" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="modules" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="now-playing" options={{ presentation: "fullScreenModal", animation: screenAnimation("slide_from_bottom"), animationDuration: transitionDuration, contentStyle: { flex: 1, alignSelf: "stretch", backgroundColor: colors.background } }} />
      <Stack.Screen name="lyrics" options={{ presentation: "card", animation: screenAnimation("fade_from_bottom"), animationDuration: transitionDuration }} />
      <Stack.Screen name="stats" options={{ presentation: "card", animation: screenAnimation("fade_from_bottom"), animationDuration: transitionDuration }} />
      <Stack.Screen name="storage" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="queue" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="artist/[id]" options={{ animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="release/[id]" options={{ animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="chart" options={{ animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="playlist/[id]" options={{ animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="liked" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="import-playlist" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
      <Stack.Screen name="audio-settings" options={{ presentation: "card", animation: screenAnimation("slide_from_right"), animationDuration: transitionDuration }} />
    </Stack>
    <MiniPlayer />
  </View></GlassBlurTarget>;
}
export default function RootLayout() {
  const hydrated = usePersistedStoresHydrated();
  const systemScheme = useColorScheme();
  useEffect(() => {
    let cancelled = false;
    // Read preferences only AFTER hydration. Reading them on mount returned
    // the all-true defaults and re-registered the device server-side,
    // reversing categories the user had opted out of.
    void whenPersistedStoresHydrated().then(() => {
      if (cancelled) return;
      const preferences = useNotificationPreferences.getState();
      void registerIfAlreadyAllowed({ newMusic: preferences.newMusic, artistReleases: preferences.artistReleases, appAnnouncements: preferences.appAnnouncements }).catch(() => undefined);
      void promptToSharePendingCrashLog();
    });
    // Debounced store writes must land before the OS can kill the app.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background" || state === "inactive") void flushPersistedStores();
    });
    return () => { cancelled = true; subscription.remove(); };
  }, []);
  if (!hydrated) {
    // Neutral splash matching the system scheme: no default-theme flash,
    // no empty-library flash, no interaction with unhydrated stores.
    return <CrashBoundary><View style={{ flex: 1, backgroundColor: systemScheme === "light" ? lightColors.background : darkColors.background }} /></CrashBoundary>;
  }
  return <CrashBoundary><QueryClientProvider client={queryClient}><AudioPlayerProvider><ThemedNavigator /></AudioPlayerProvider></QueryClientProvider></CrashBoundary>; }
