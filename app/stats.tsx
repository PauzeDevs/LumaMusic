import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { BackButton } from "../components/BackButton";
import { router } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Image, Modal, Pressable, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import ViewShot, { captureRef } from "react-native-view-shot";
import * as Sharing from "expo-sharing";
import { SafeAreaView } from "react-native-safe-area-context";
import { useListeningStatsStore, type ListeningTrackStat } from "../store/listeningStats";
import { buildListeningRecap } from "../services/listeningRecap";
import { buildRecapCards, longestStreak } from "../services/recapCards";
import { createArtistImageResolver } from "../services/recapArtistImage";
import { getYouTubeMusicArtistHeroImage, searchYouTubeMusicArtists } from "../services/youtubeMusic";

import { useTheme } from "../theme/useTheme";
import type { ThemePalette } from "../theme/colors";

// Module-level so the artist-photo cache survives screen remounts and
// period switches; resolves by channel id when stats captured one, else
// by name (stats recorded before artist ids existed).
const recapArtistImageResolver = createArtistImageResolver({
  searchArtists: (name) => searchYouTubeMusicArtists(name, 5),
  fetchHeroImage: (artistId) => getYouTubeMusicArtistHeroImage(artistId)
});

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const COLORS = ["#3687E8", "#E47739", "#16A078", "#9C6BE8", "#D8B84B", "#E45E7B"];
type FilterMode = "month" | "year";
function formatTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return hours + "h " + minutes + "m";
  // Under a minute is real listening, not "0m".
  if (minutes === 0) return total + "s";
  return minutes + "m";
}
function shortTime(seconds: number) {
  return formatTime(seconds);
}
function dateParts(key: string) {
  const [year, month, day] = key.split("-").map(Number);
  return { year, month: month - 1, day };
}
export default function ListeningStatsScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const days = useListeningStatsStore((state) => state.days);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [mode, setMode] = useState<FilterMode>("month");
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth());
  // Year picker bounds come from the data, not an arbitrary 2000 floor.
  const earliestYear = useMemo(() => {
    const years = Object.keys(days).map((key) => dateParts(key).year).filter((value) => Number.isFinite(value) && value > 0);
    return years.length ? Math.min(...years, new Date().getFullYear()) : new Date().getFullYear();
  }, [days]);
  const changeYear = (nextYear: number) => {
    const clamped = Math.max(earliestYear, Math.min(new Date().getFullYear(), nextYear));
    setYear(clamped);
    // Moving to the current year must not strand a future month selected.
    if (clamped === new Date().getFullYear() && month > new Date().getMonth()) {
      setMonth(new Date().getMonth());
    }
  };
  const [expandedGenre, setExpandedGenre] = useState(false);
  const [expandedTop, setExpandedTop] = useState(false);
  const [storyOpen, setStoryOpen] = useState(false);
  const [storyIndex, setStoryIndex] = useState(0);
  const storyCardRef = useRef<never>(null);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // Load state per image URI: sharing waits for this card's artwork (and
  // its blurred background wash) instead of capturing a blank rectangle.
  const [storyImageState, setStoryImageState] = useState<Record<string, "loaded" | "failed">>({});
  const markStoryImage = (uri: string, status: "loaded" | "failed") =>
    setStoryImageState((previous) => previous[uri] === status ? previous : { ...previous, [uri]: status });

  const summary = useMemo(() => {
    const selectedDays = Object.entries(days).filter(([key]) => {
      const date = dateParts(key);
      return date.year === year && (mode === "year" || date.month === month);
    });
    const tracks = new Map<string, ListeningTrackStat>();
    const artists = new Set<string>();
    const albums = new Set<string>();
    const artistSeconds = new Map<string, number>();
    const albumSeconds = new Map<string, number>();
    const genres = new Map<string, number>();
    let seconds = 0, plays = 0;
    for (const [, day] of selectedDays) {
      seconds += day.seconds; plays += day.plays;
      for (const track of Object.values(day.tracks)) {
        const previous = tracks.get(track.id);
        tracks.set(track.id, previous ? { ...previous, seconds: previous.seconds + track.seconds, plays: previous.plays + track.plays, artistId: previous.artistId || track.artistId, artistArtwork: previous.artistArtwork || track.artistArtwork } : { ...track });
        artists.add(track.artist);
        artistSeconds.set(track.artist, (artistSeconds.get(track.artist) ?? 0) + track.seconds);
        if (track.album) { albums.add(track.album); albumSeconds.set(track.album, (albumSeconds.get(track.album) ?? 0) + track.seconds); }
        if (track.genre) genres.set(track.genre, (genres.get(track.genre) ?? 0) + track.seconds);
      }
    }
    const topTracks = [...tracks.values()].sort((a, b) => b.seconds - a.seconds);
    const topGenres = [...genres.entries()].sort((a, b) => b[1] - a[1]);
    const timeline = mode === "year"
      ? MONTHS.map((name, index) => ({ label: name.slice(0, 3), seconds: Object.entries(days).filter(([key]) => { const d = dateParts(key); return d.year === year && d.month === index; }).reduce((sum, [, day]) => sum + day.seconds, 0) }))
      : Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, index) => {
          const key = year + "-" + String(month + 1).padStart(2, "0") + "-" + String(index + 1).padStart(2, "0");
          return { label: String(index + 1), seconds: days[key]?.seconds ?? 0 };
        });
    const topArtistEntry = [...artistSeconds.entries()].sort((a, b) => b[1] - a[1])[0];
    const topAlbumEntry = [...albumSeconds.entries()].sort((a, b) => b[1] - a[1])[0];
    return { seconds, plays, tracks: topTracks, artists: artists.size, albums: albums.size, genres: topGenres, timeline, days: selectedDays.length,
      activeDayKeys: selectedDays.filter(([, day]) => day.seconds > 0).map(([key]) => key),
      // Top artist: the artist's own photo when stats captured one, plus
      // their channel id for render-time resolution. A song cover is only
      // the last-resort fallback — never presented as the artist photo.
      topArtist: topArtistEntry ? (() => {
        const byArtist = topTracks.filter((track) => track.artist === topArtistEntry[0]);
        return {
          name: topArtistEntry[0], seconds: topArtistEntry[1],
          artistId: byArtist.find((track) => track.artistId)?.artistId || undefined,
          storedArtistArtwork: byArtist.find((track) => track.artistArtwork)?.artistArtwork || undefined,
          fallbackArtwork: byArtist.find((track) => track.artwork)?.artwork || undefined
        };
      })() : undefined,
      topAlbum: topAlbumEntry ? { name: topAlbumEntry[0], seconds: topAlbumEntry[1], artwork: topTracks.find((track) => track.album === topAlbumEntry[0] && track.artwork)?.artwork } : undefined,
      peakDay: (() => { const peak = selectedDays.filter(([, day]) => day.seconds > 0).sort((a, b) => b[1].seconds - a[1].seconds)[0];
        if (!peak) return undefined; const d = dateParts(peak[0]);
        return { label: `${d.day} ${MONTHS[d.month]}`, minutes: Math.max(1, Math.round(peak[1].seconds / 60)) }; })() };
  }, [days, year, month, mode]);

  const maxTimeline = Math.max(1, ...summary.timeline.map((item) => item.seconds));
  const totalGenreSeconds = summary.genres.reduce((sum, item) => sum + item[1], 0);
  const titlePeriod = mode === "year" ? String(year) : MONTHS[month] + " " + year;
  const topGenres = expandedGenre ? summary.genres : summary.genres.slice(0, 4);
  const topTracks = expandedTop ? summary.tracks : summary.tracks.slice(0, 5);

  const shareRecap = async () => {
    const message = buildListeningRecap({
      period: mode === "year" ? "Yearly" : "Monthly",
      label: titlePeriod,
      seconds: summary.seconds,
      plays: summary.plays,
      songs: summary.tracks.length,
      artists: summary.artists,
      albums: summary.albums,
      topGenre: summary.genres[0]?.[0],
      topTracks: summary.tracks.slice(0, 3)
    });
    await Share.share({ message, title: "Your LumaMusic recap" }).catch(() => undefined);
  };

  // Resolve the top artist's photo at render time when stats did not
  // capture one (all pre-existing history): artist search avatar first,
  // then the artist-page hero. Cached in the resolver, so period switches
  // and story navigation do not refetch.
  const artistImageQuery = useQuery({
    queryKey: ["recapArtistImage", summary.topArtist?.artistId ?? summary.topArtist?.name],
    queryFn: () => recapArtistImageResolver.resolve(summary.topArtist?.name ?? "", summary.topArtist?.artistId),
    enabled: Boolean(summary.topArtist && !summary.topArtist.storedArtistArtwork),
    staleTime: 24 * 60 * 60 * 1000,
    retry: false
  });
  const topArtistArtwork = summary.topArtist?.storedArtistArtwork || artistImageQuery.data || undefined;

  const recapCards = useMemo(() => buildRecapCards({
    periodLabel: titlePeriod + " Re'cap", seconds: summary.seconds, plays: summary.plays,
    songs: summary.tracks.length, artists: summary.artists, albums: summary.albums,
    activeDays: summary.activeDayKeys.length, longestStreak: longestStreak(summary.activeDayKeys),
    topTrack: summary.tracks[0] ? { title: summary.tracks[0].title, artist: summary.tracks[0].artist, artwork: summary.tracks[0].artwork, seconds: summary.tracks[0].seconds, plays: summary.tracks[0].plays } : undefined,
    topArtist: summary.topArtist ? { name: summary.topArtist.name, seconds: summary.topArtist.seconds, artwork: topArtistArtwork, fallbackArtwork: summary.topArtist.fallbackArtwork } : undefined, topAlbum: summary.topAlbum, topGenre: summary.genres[0]?.[0], peakDay: summary.peakDay
  }), [summary, titlePeriod, topArtistArtwork]);
  const storyCard = recapCards[Math.min(storyIndex, Math.max(0, recapCards.length - 1))];
  // Foreground artwork, swapping to the fallback (song cover) if the
  // artist photo itself fails to load.
  const storyArtworkUri = storyCard?.artwork && storyImageState[storyCard.artwork] !== "failed"
    ? storyCard.artwork
    : storyCard?.fallbackArtwork && storyImageState[storyCard.fallbackArtwork] !== "failed"
      ? storyCard.fallbackArtwork
      : undefined;
  const storyBackgroundUri = storyCard?.backgroundArtwork && storyImageState[storyCard.backgroundArtwork] !== "failed"
    ? storyCard.backgroundArtwork
    : undefined;
  const storyRequiredUris = [...new Set([
    storyCard?.backgroundArtwork,
    storyCard?.artwork,
    storyCard?.artwork && storyImageState[storyCard.artwork] === "failed" ? storyCard?.fallbackArtwork : undefined
  ].filter((uri): uri is string => Boolean(uri)))];
  const artistImagePending = artistImageQuery.isFetching && (storyCard?.id === "top-artist" || storyCard?.id === "share");
  const storyImagesReady = !artistImagePending && storyRequiredUris.every((uri) => storyImageState[uri] !== undefined);
  // Explicit 9:16 geometry: width-only + maxHeight distorted the capture
  // on short screens.
  const storyCardWidth = Math.max(220, Math.min(windowWidth - 32, windowHeight * 0.72 * 9 / 16, 400));
  const storyCardHeight = storyCardWidth * 16 / 9;
  const shareStoryImage = async () => {
    if (!storyImagesReady) return;
    try {
      // Belt-and-braces: make sure the card's images are in the cache
      // before capture, without hanging forever on a dead URL.
      await Promise.race([
        Promise.all(storyRequiredUris.map((uri) => Image.prefetch(uri).catch(() => false))),
        new Promise((resolve) => setTimeout(resolve, 3000))
      ]);
      const uri = await captureRef(storyCardRef, { format: "png", quality: 1, result: "tmpfile", width: 1080, height: 1920 });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: "image/png", dialogTitle: "Share your LumaMusic Re'cap", UTI: "public.png" });
        return;
      }
      await Share.share({ url: uri, title: "Your LumaMusic Re'cap" });
    } catch {
      // Honest fallback: image capture/share unavailable -> share the text recap.
      await shareRecap();
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <BackButton label="Profile" fallback="/(tabs)/profile" />
          <View style={{ flex: 1 }} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pressable onPress={() => void shareRecap()} disabled={summary.seconds === 0} style={[styles.filter, summary.seconds === 0 && { opacity: 0.4 }]} accessibilityRole="button" accessibilityLabel="Share listening recap" accessibilityState={{ disabled: summary.seconds === 0 }}><Ionicons name="share-outline" size={22} color={colors.accent} /></Pressable>
            <Pressable onPress={() => setSheetOpen(true)} style={styles.filter} accessibilityRole="button" accessibilityLabel="Choose recap period"><Ionicons name="options-outline" size={22} color={colors.accent} /></Pressable>
          </View>
        </View>
        <Text style={styles.title}>Stats</Text>
        <Text style={styles.subtitle}>{titlePeriod} Re’cap</Text>
        {recapCards.length ? <Pressable onPress={() => { setStoryIndex(0); setStoryOpen(true); }} style={styles.recapButton} accessibilityRole="button" accessibilityLabel="Play your Re'cap story">
          <Ionicons name="play-circle" size={22} color={colors.onAccent} />
          <Text style={styles.recapButtonText}>Play your Re'cap</Text>
          <Text style={styles.recapButtonSub}>{recapCards.length} cards · shareable</Text>
        </Pressable> : null}

        <View style={styles.periodRow}><Text style={styles.period}>{titlePeriod}</Text><Text style={styles.periodHint}>{mode === "year" ? "Yearly overview" : "Monthly overview"}</Text></View>
        <View style={styles.timelineCard}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.timeline}>
            {summary.timeline.map((item, index) => <View key={item.label + index} style={styles.timelineItem}>
              <View style={styles.barTrack}><View style={[styles.bar, { height: Math.max(item.seconds > 0 ? 4 : 2, item.seconds / maxTimeline * 48), opacity: item.seconds > 0 ? 1 : 0.28 }]} /></View>
              <Text style={styles.tick}>{mode === "year" || index === 0 || index % 7 === 6 || index === summary.timeline.length - 1 ? item.label : ""}</Text>
            </View>)}
          </ScrollView>
          <View style={styles.timelineFooter}><Text style={styles.timelineCaption}>{summary.days ? "Your listening activity" : "Your listening history will appear here"}</Text><Text style={styles.timelineCaption}>{formatTime(summary.seconds)}</Text></View>
        </View>

        <View style={styles.totalCard}>
          <Text style={styles.cardEyebrow}>{mode === "year" ? "This year, you’ve been listening for" : "This month, you’ve been listening for"}</Text>
          <Text style={styles.bigTime}>{formatTime(summary.seconds)}</Text>
          <View style={styles.metricDivider} />
          <View style={styles.metrics}>
            <Metric value={String(summary.tracks.length)} label={summary.tracks.length === 1 ? "Song" : "Songs"} />
            <Metric value={String(summary.artists)} label={summary.artists === 1 ? "Artist" : "Artists"} />
            <Metric value={String(summary.albums)} label={summary.albums === 1 ? "Album" : "Albums"} />
            <Metric value={String(summary.plays)} label={summary.plays === 1 ? "Play" : "Plays"} />
          </View>
        </View>

        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Dominant Genre</Text></View>
        <View style={[styles.genreCard, !summary.genres.length && styles.genreCardEmpty]}>
          <Text style={styles.genreName}>{summary.genres[0]?.[0] ?? "No genre data yet"}</Text>
          {summary.genres.length ? <View style={styles.genreBody}>
            <View style={styles.donut}>
              {Array.from({ length: 28 }, (_, index) => {
                const angle = (index / 28) * Math.PI * 2 - Math.PI / 2;
                const x = 51 + Math.cos(angle) * 43, y = 51 + Math.sin(angle) * 43;
                let accumulated = 0;
                const ratio = totalGenreSeconds ? summary.genres.findIndex((entry) => {
                  accumulated += entry[1] / totalGenreSeconds;
                  return index / 28 < accumulated;
                }) : -1;
                return <View key={index} style={[styles.donutDot, { left: x - 5, top: y - 5, backgroundColor: ratio >= 0 ? COLORS[ratio % COLORS.length] : colors.surfaceSoft }]} />;
              })}
              <View style={styles.donutCenter}><Text style={styles.donutPercent}>{totalGenreSeconds ? Math.round((summary.genres[0][1] / totalGenreSeconds) * 100) : 0}%</Text><Text style={styles.donutLabel}>Top genre</Text></View>
            </View>
            <View style={styles.genreList}>{topGenres.map(([name, value], index) => <View key={name} style={styles.genreRow}><View style={[styles.legendDot, { backgroundColor: COLORS[index % COLORS.length] }]} /><View style={{ flex: 1 }}><Text style={styles.genreRowName} numberOfLines={1}>{name}</Text><Text style={styles.genreRowTime}>{formatTime(value)}</Text></View><Text style={styles.genrePercent}>{totalGenreSeconds ? Math.round(value / totalGenreSeconds * 100) : 0}%</Text></View>)}
              {summary.genres.length > 4 ? <Pressable onPress={() => setExpandedGenre(!expandedGenre)} accessibilityRole="button" accessibilityLabel={expandedGenre ? "Show fewer genres" : "Show all genres"} accessibilityState={{ expanded: expandedGenre }} hitSlop={8}><Text style={styles.expand}>{expandedGenre ? "Show less" : "Show all genres"} <Ionicons name={expandedGenre ? "chevron-up" : "chevron-down"} size={12} /></Text></Pressable> : null}
            </View>
          </View> : <View style={styles.genreEmptyState}><View style={styles.genreEmptyIcon}><Ionicons name="musical-notes-outline" size={24} color={colors.muted} /></View><View style={{ flex: 1 }}><Text style={styles.genreEmptyTitle}>Genre insights unavailable</Text><Text style={styles.genreEmptyCopy}>This source doesn’t provide genre metadata. Your listening time and track statistics are still being saved.</Text></View></View>}
        </View>

        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Most Played</Text><Text style={styles.sectionMeta}>{summary.tracks.length} {summary.tracks.length === 1 ? "track" : "tracks"}</Text></View>
        <View style={styles.tracksCard}>
          {topTracks.length ? topTracks.map((track, index) => <View key={track.id} style={styles.trackRow}>
            <Text style={styles.trackRank}>{String(index + 1).padStart(2, "0")}</Text>
            <View style={styles.artwork}>{track.artwork ? <Image source={{ uri: track.artwork }} style={styles.artworkImage} /> : <Ionicons name="musical-note" size={18} color={colors.muted} />}</View>
            <View style={{ flex: 1 }}><Text style={styles.trackTitle} numberOfLines={1}>{track.title}</Text><Text style={styles.trackArtist} numberOfLines={1}>{track.artist}</Text></View>
            <Text style={styles.trackTime}>{formatTime(track.seconds)}</Text>
          </View>) : <Text style={styles.empty}>Start playing music and your top tracks will show up here.</Text>}
          {summary.tracks.length > 5 ? <Pressable onPress={() => setExpandedTop(!expandedTop)} style={styles.showMore} accessibilityRole="button" accessibilityLabel={expandedTop ? "Show fewer tracks" : "Show more tracks"} accessibilityState={{ expanded: expandedTop }}><Text style={styles.expand}>{expandedTop ? "Show less" : "Show more"}</Text></Pressable> : null}
        </View>
        <Text style={styles.footnote}>Listening time is recorded while LumaMusic playback is active on this device. Streaming tracks are included.</Text>
      </ScrollView>


      <Modal visible={storyOpen && Boolean(storyCard)} animationType="fade" onRequestClose={() => setStoryOpen(false)}>
        <View style={styles.storyRoot}>
          <ViewShot ref={storyCardRef} options={{ format: "png", quality: 1 }} style={[styles.storyCard, { width: storyCardWidth, height: storyCardHeight }]}>
            <LinearGradient colors={storyCard?.id === "minutes" ? ["#FF5A3C", "#FF4B33", "#E83A26"] : ["#FA2D48", "#7A1030", "#12060B"]} locations={[0, 0.55, 1]} style={StyleSheet.absoluteFill} />
            {storyBackgroundUri ? <>
              <Image source={{ uri: storyBackgroundUri }} style={StyleSheet.absoluteFill} resizeMode="cover" blurRadius={40}
                onLoad={() => markStoryImage(storyBackgroundUri, "loaded")} onError={() => markStoryImage(storyBackgroundUri, "failed")} />
              <LinearGradient colors={["rgba(0,0,0,0.30)", "rgba(0,0,0,0.68)"]} locations={[0, 1]} style={StyleSheet.absoluteFill} />
            </> : null}
            <View style={styles.storyBlobA} /><View style={styles.storyBlobB} />
            {storyArtworkUri ? <Image source={{ uri: storyArtworkUri }} style={[styles.storyArtwork, (storyCard?.id === "top-artist" || storyCard?.id === "share") && styles.storyArtworkRound]}
              onLoad={() => markStoryImage(storyArtworkUri, "loaded")} onError={() => markStoryImage(storyArtworkUri, "failed")} />
              : <View style={styles.storyArtworkFallback}><Ionicons name="musical-notes" size={54} color="#FFFFFF" /></View>}
            <View style={styles.storyChip}><Text style={styles.storyEyebrow}>{storyCard?.eyebrow}</Text></View>
            <Text style={[styles.storyHeadline, storyCard?.id === "minutes" && styles.storyNumber]} numberOfLines={3} adjustsFontSizeToFit minimumFontScale={0.55}>{storyCard?.headline}</Text>
            <Text style={styles.storySubline}>{storyCard?.subline}</Text>
            <Text style={styles.storyBrand}>◉ LumaMusic</Text>
          </ViewShot>
          <View style={styles.storySegments}>
            {recapCards.map((card, index) => <View key={card.id} style={[styles.storySegment, index <= storyIndex && styles.storySegmentActive]} />)}
          </View>
          <Pressable style={styles.storyTapLeft} onPress={() => setStoryIndex((i) => Math.max(0, i - 1))} accessibilityRole="button" accessibilityLabel="Previous card" />
          <Pressable style={styles.storyTapRight} onPress={() => storyIndex >= recapCards.length - 1 ? setStoryOpen(false) : setStoryIndex(storyIndex + 1)} accessibilityRole="button" accessibilityLabel={storyIndex >= recapCards.length - 1 ? "Close Re'cap" : "Next card"} />
          <View style={styles.storyActions}>
            <Pressable onPress={() => void shareStoryImage()} disabled={!storyImagesReady} style={[styles.storyShare, !storyImagesReady && { opacity: 0.5 }]} accessibilityRole="button" accessibilityLabel="Share this Re'cap card as an image" accessibilityState={{ disabled: !storyImagesReady }}>
              <Ionicons name="share-outline" size={19} color="#FFFFFF" /><Text style={styles.storyShareText}>{storyImagesReady ? "Share to Stories" : "Loading artwork…"}</Text>
            </Pressable>
            <Pressable onPress={() => setStoryOpen(false)} style={styles.storyClose} accessibilityRole="button" accessibilityLabel="Close Re'cap">
              <Ionicons name="close" size={22} color="#FFFFFF" />
            </Pressable>
          </View>
          <Text style={styles.storyHint}>Tap right for next · left to go back · shares as a 9:16 image</Text>
        </View>
      </Modal>
      <Modal visible={sheetOpen} transparent animationType="slide" onRequestClose={() => setSheetOpen(false)}>
        <Pressable style={styles.scrim} onPress={() => setSheetOpen(false)} accessibilityRole="button" accessibilityLabel="Close period picker" />
        <View style={styles.sheet} accessibilityViewIsModal accessibilityLabel="Choose recap period">
          <View style={styles.sheetHandle} />
          <View style={styles.sheetTop}><Text style={styles.sheetTitle} accessibilityRole="header">Show by</Text><Pressable onPress={() => setSheetOpen(false)} accessibilityRole="button" accessibilityLabel="Close" hitSlop={10}><Ionicons name="close" size={22} color={colors.muted} /></Pressable></View>
          <Pressable onPress={() => setMode("month")} style={styles.choice} accessibilityRole="radio" accessibilityLabel="Month" accessibilityState={{ selected: mode === "month" }}><View style={[styles.radio, mode === "month" && styles.radioActive]}>{mode === "month" ? <View style={styles.radioDot} /> : null}</View><Text style={styles.choiceText}>Month</Text>{mode === "month" ? <Text style={styles.selected}>Selected</Text> : null}</Pressable>
          <Pressable onPress={() => setMode("year")} style={styles.choice} accessibilityRole="radio" accessibilityLabel="Year" accessibilityState={{ selected: mode === "year" }}><View style={[styles.radio, mode === "year" && styles.radioActive]}>{mode === "year" ? <View style={styles.radioDot} /> : null}</View><Text style={styles.choiceText}>Year</Text>{mode === "year" ? <Text style={styles.selected}>Selected</Text> : null}</Pressable>
          <View style={styles.sheetDivider} />
          <Text style={styles.pickerLabel}>What year?</Text>
          <View style={styles.pickerRow}><Pressable disabled={year <= earliestYear} onPress={() => changeYear(year - 1)} style={[styles.pickerArrow, year <= earliestYear && { opacity: 0.35 }]} accessibilityRole="button" accessibilityLabel="Previous year" accessibilityState={{ disabled: year <= earliestYear }}><Ionicons name="chevron-back" size={18} color={colors.accent} /></Pressable><Text style={styles.pickerValue}>{year}</Text><Pressable disabled={year >= new Date().getFullYear()} onPress={() => changeYear(year + 1)} style={[styles.pickerArrow, year >= new Date().getFullYear() && { opacity: 0.35 }]} accessibilityRole="button" accessibilityLabel="Next year" accessibilityState={{ disabled: year >= new Date().getFullYear() }}><Ionicons name="chevron-forward" size={18} color={colors.accent} /></Pressable></View>
          {mode === "month" ? <><Text style={styles.pickerLabel}>What month?</Text><View style={styles.monthGrid}>{MONTHS.map((name, index) => { const future = year === new Date().getFullYear() && index > new Date().getMonth(); return <Pressable key={name} disabled={future} onPress={() => setMonth(index)} style={[styles.monthChoice, month === index && styles.monthChoiceActive, future && { opacity: 0.35 }]} accessibilityRole="radio" accessibilityLabel={name} accessibilityState={{ selected: month === index, disabled: future }}><Text style={[styles.monthText, month === index && styles.monthTextActive]}>{name.slice(0, 3)}</Text></Pressable>; })}</View></> : null}
          <Pressable style={styles.doneButton} onPress={() => setSheetOpen(false)} accessibilityRole="button" accessibilityLabel="Done"><Text style={styles.doneText}>Done</Text></Pressable>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
function Metric({ value, label }: { value: string; label: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return <View style={styles.metric}><Text style={styles.metricValue}>{value}</Text><Text style={styles.metricLabel}>{label}</Text></View>;
}
function makeStyles(c: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.background },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 110 },
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, paddingBottom: 6 },
  backText: { color: c.accent, fontSize: 17 },
  title: { color: c.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: c.muted, fontSize: 15, marginTop: 2, marginBottom: 20 },
  filter: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  periodRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  period: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  periodHint: { color: c.muted, fontSize: 15 },
  timelineCard: { backgroundColor: c.surface, borderRadius: 16, padding: 16, marginBottom: 16 },
  timeline: { alignItems: "flex-end", gap: 8, minHeight: 96 },
  timelineItem: { width: 13, alignItems: "center", justifyContent: "flex-end", height: 90, gap: 7 },
  barTrack: { height: 66, width: 4, justifyContent: "flex-end", backgroundColor: c.surfaceSoft, borderRadius: 4, overflow: "hidden" },
  bar: { width: 4, backgroundColor: c.accent, borderRadius: 4 },
  tick: { color: c.muted, fontSize: 12 },
  timelineFooter: { flexDirection: "row", justifyContent: "space-between", marginTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: 12 },
  timelineCaption: { color: c.muted, fontSize: 15 },
  totalCard: { backgroundColor: c.surface, borderRadius: 16, padding: 16, marginBottom: 28 },
  cardEyebrow: { color: c.muted, fontSize: 15 },
  bigTime: { color: c.text, fontSize: 48, lineHeight: 56, fontWeight: "700", letterSpacing: -1.5, marginTop: 6 },
  metricDivider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginTop: 16, marginBottom: 14 },
  metrics: { flexDirection: "row", justifyContent: "space-between" },
  metric: { alignItems: "flex-start", minWidth: 48, flex: 1 },
  metricValue: { color: c.text, fontSize: 20, fontWeight: "600" },
  metricLabel: { color: c.muted, fontSize: 13, marginTop: 3 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  sectionTitle: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  sectionMeta: { color: c.muted, fontSize: 15 },
  genreCard: { backgroundColor: c.surface, borderRadius: 16, padding: 16, marginBottom: 28 },
  genreCardEmpty: { paddingVertical: 16 },
  genreName: { color: c.text, fontSize: 20, fontWeight: "600", marginBottom: 16 },
  genreBody: { flexDirection: "row", alignItems: "center", gap: 12 },
  donut: { width: 102, height: 102, position: "relative" },
  donutDot: { position: "absolute", width: 10, height: 10, borderRadius: 5 },
  donutCenter: { position: "absolute", left: 25, top: 31, width: 52, alignItems: "center" },
  donutPercent: { color: c.text, fontSize: 20, fontWeight: "600" },
  donutLabel: { color: c.muted, fontSize: 12 },
  genreList: { flex: 1, gap: 10 },
  genreRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  legendDot: { width: 7, height: 7, borderRadius: 4 },
  genreRowName: { color: c.text, fontSize: 15 },
  genreRowTime: { color: c.muted, fontSize: 13, marginTop: 2 },
  genrePercent: { color: c.muted, fontSize: 15 },
  expand: { color: c.accent, fontSize: 15 },
  tracksCard: { backgroundColor: c.surface, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 4 },
  trackRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
  trackRank: { color: c.muted, width: 22, fontSize: 15 },
  artwork: { width: 48, height: 48, borderRadius: 6, backgroundColor: c.surfaceSoft, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  artworkImage: { width: "100%", height: "100%" },
  trackTitle: { color: c.text, fontSize: 16 },
  trackArtist: { color: c.muted, fontSize: 13, marginTop: 2 },
  trackTime: { color: c.muted, fontSize: 15, fontVariant: ["tabular-nums"] },
  empty: { color: c.muted, fontSize: 15, lineHeight: 20, paddingVertical: 16, textAlign: "center" },
  genreEmptyState: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  genreEmptyIcon: { width: 40, alignItems: "center", justifyContent: "center" },
  genreEmptyTitle: { color: c.text, fontSize: 17, fontWeight: "600", marginBottom: 3 },
  genreEmptyCopy: { color: c.muted, fontSize: 15, lineHeight: 20 },
  showMore: { paddingVertical: 12, alignItems: "center" },
  recapButton: { flexDirection: "row", alignItems: "center", gap: 9, backgroundColor: c.accent, borderRadius: 16, paddingHorizontal: 16, minHeight: 56, marginBottom: 24 },
  recapButtonText: { color: c.onAccent, fontSize: 17, fontWeight: "700" },
  recapButtonSub: { color: c.onAccent, fontSize: 13, opacity: 0.85, marginLeft: "auto" },
  storyRoot: { flex: 1, backgroundColor: "#000000", alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  storyCard: { borderRadius: 28, overflow: "hidden", padding: 28, justifyContent: "flex-end" },
  storyArtwork: { position: "absolute", top: 64, alignSelf: "center", width: 220, height: 220, borderRadius: 18 },
  storyArtworkRound: { borderRadius: 110 },
  storyArtworkFallback: { position: "absolute", top: 64, alignSelf: "center", width: 220, height: 220, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  storyChip: { alignSelf: "flex-start", backgroundColor: "rgba(0,0,0,0.88)", paddingHorizontal: 10, paddingVertical: 5 },
  storyEyebrow: { color: "#FFFFFF", fontSize: 15, fontWeight: "800" },
  storyBlobA: { position: "absolute", top: -70, right: -60, width: 230, height: 230, borderRadius: 115, borderWidth: 26, borderColor: "rgba(0,0,0,0.85)" },
  storyBlobB: { position: "absolute", bottom: 90, left: -90, width: 210, height: 210, borderRadius: 105, borderWidth: 22, borderColor: "rgba(57,255,120,0.75)" },
  storyNumber: { fontSize: 84, lineHeight: 88, color: "#000000", letterSpacing: -3 },
  storyHeadline: { color: "#FFFFFF", fontSize: 44, lineHeight: 48, fontWeight: "800", letterSpacing: -1, marginTop: 8 },
  storySubline: { color: "rgba(255,255,255,0.88)", fontSize: 17, lineHeight: 22, marginTop: 10 },
  storyBrand: { color: "rgba(255,255,255,0.75)", fontSize: 13, fontWeight: "700", marginTop: 28 },
  storySegments: { flexDirection: "row", gap: 5, marginTop: 18, width: "100%", maxWidth: 400 },
  storySegment: { flex: 1, height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.28)" },
  storySegmentActive: { backgroundColor: "#FFFFFF" },
  storyTapLeft: { position: "absolute", left: 0, top: 0, bottom: 120, width: "32%" },
  storyTapRight: { position: "absolute", right: 0, top: 0, bottom: 120, width: "68%" },
  storyActions: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 18, zIndex: 2 },
  storyShare: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: c.accent, borderRadius: 999, paddingHorizontal: 20, minHeight: 48 },
  storyShareText: { color: "#FFFFFF", fontSize: 16, fontWeight: "700" },
  storyClose: { width: 48, height: 48, borderRadius: 24, backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center" },
  storyHint: { color: "rgba(255,255,255,0.65)", fontSize: 12, marginTop: 12 },
  footnote: { color: c.muted, fontSize: 13, lineHeight: 18, textAlign: "center", marginTop: 20 },
  scrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.68)" },
  sheet: { backgroundColor: c.surfaceElevated, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 30 },
  sheetHandle: { width: 38, height: 4, borderRadius: 3, backgroundColor: c.subtle, alignSelf: "center", marginBottom: 18 },
  sheetTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 17 },
  sheetTitle: { color: c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  choice: { height: 56, borderRadius: 12, backgroundColor: c.surface, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12, marginBottom: 8 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: c.muted, alignItems: "center", justifyContent: "center" },
  radioActive: { borderColor: c.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: c.accent },
  choiceText: { color: c.text, fontSize: 17, flex: 1 },
  selected: { color: c.muted, fontSize: 15 },
  sheetDivider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginVertical: 18 },
  pickerLabel: { color: c.text, fontSize: 17, fontWeight: "600", marginBottom: 10, marginTop: 14 },
  pickerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: c.surface, borderRadius: 12, height: 52, marginBottom: 10 },
  pickerArrow: { paddingHorizontal: 15, paddingVertical: 12 },
  pickerValue: { color: c.text, fontSize: 17, fontWeight: "600" },
  monthGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  monthChoice: { width: "22%", height: 42, borderRadius: 12, backgroundColor: c.surface, alignItems: "center", justifyContent: "center" },
  monthChoiceActive: { backgroundColor: c.accent },
  monthText: { color: c.text, fontSize: 15 },
  monthTextActive: { color: c.onAccent },
  doneButton: { backgroundColor: c.surface, borderRadius: 12, height: 50, alignItems: "center", justifyContent: "center", marginTop: 22 },
  doneText: { color: c.accent, fontSize: 17, fontWeight: "600" }
}); }
