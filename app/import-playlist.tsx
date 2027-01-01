import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router, useLocalSearchParams } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";
import { MAX_IMPORTED_ENTRIES, parsePlaylistExportDetailed, type ImportedPlaylistEntry } from "../services/playlistImport";
import { fetchPlaylistLinkEntries, parsePlaylistLink, PLAYLIST_PROVIDER_LABELS } from "../services/playlistLink";
import { isConfidentMatch, matchQuery, rankCandidates } from "../services/playlistMatch";
import { loadImportHistory, recordImport, type ImportHistoryRecord } from "../services/importHistory";
import { appendTimelineStep, timelineOffsetLabel, timelineStep, type ImportTimelineStep } from "../services/importTimeline";
import { getYouTubeMusicPlaylistTracks, searchYouTubeMusicTracks } from "../services/youtubeMusic";
import type { MusicTrack } from "../types/music";
import { useLibraryStore } from "../store/library";
import { BackButton } from "../components/BackButton";
import { useBottomContentPadding } from "../components/bottomChrome";

type Match = { entry: ImportedPlaylistEntry; track: MusicTrack; index: number };
type ImportSource = { provider: string; sourceRef?: string; syncPlaylistId?: string };

/** Same cap as the export-file picker, so a giant paste cannot freeze the screen. */
const MAX_PASTE_CHARS = 512 * 1024;
const MATCH_BATCH = 5;

export default function ImportPlaylistScreen() {
  const { colors } = useTheme();
  const bottomPadding = useBottomContentPadding();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const params = useLocalSearchParams<{ url?: string; service?: string }>();
  const [playlistName, setPlaylistName] = useState("Imported playlist");
  const [rawText, setRawText] = useState("");
  const [playlistUrl, setPlaylistUrl] = useState("");
  const [isImportingLink, setIsImportingLink] = useState(false);
  const [isMatching, setIsMatching] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressTotal, setProgressTotal] = useState(0);
  const [matches, setMatches] = useState<Match[]>([]);
  const [unmatchedEntries, setUnmatchedEntries] = useState<ImportedPlaylistEntry[]>([]);
  const unmatchedIndicesRef = useRef<number[]>([]);
  const [previewed, setPreviewed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [timeline, setTimeline] = useState<ImportTimelineStep[]>([]);
  const [history, setHistory] = useState<ImportHistoryRecord[]>([]);
  const createPlaylistWithTracks = useLibraryStore((state) => state.createPlaylistWithTracks);
  const addTracksToPlaylist = useLibraryStore((state) => state.addTracksToPlaylist);
  const savingRef = useRef(false);
  // Generation token: editing the paste/link, cancelling, or starting a
  // new preview invalidates in-flight matching, so stale results can
  // never land as if they matched the new request.
  const generationRef = useRef(0);
  const sourceRef = useRef<ImportSource>({ provider: "file" });
  const timelineRef = useRef<ImportTimelineStep[]>([]);
  const handledDeepLinkRef = useRef(false);

  const addStep = useCallback((id: string, label: string) => {
    timelineRef.current = appendTimelineStep(timelineRef.current, timelineStep(id, label));
    setTimeline(timelineRef.current);
  }, []);

  const resetTimeline = useCallback((label: string) => {
    timelineRef.current = [timelineStep("started", label)];
    setTimeline(timelineRef.current);
  }, []);

  useEffect(() => {
    void loadImportHistory().then(setHistory);
  }, []);

  const matchEntries = useCallback(async (
    entries: ImportedPlaylistEntry[],
    generation: number,
    preferIsrc = false
  ): Promise<{ found: Match[]; missing: ImportedPlaylistEntry[]; missingIndices: number[] } | null> => {
    const found: Match[] = [];
    const missing: ImportedPlaylistEntry[] = [];
    const missingIndices: number[] = [];
    setProgress(0);
    setProgressTotal(entries.length);
    for (let index = 0; index < entries.length; index += MATCH_BATCH) {
      const batch = entries.slice(index, index + MATCH_BATCH);
      const results = await Promise.all(batch.map(async (entry, batchOffset) => {
        try {
          const candidates = await searchYouTubeMusicTracks(matchQuery(entry, preferIsrc), 6);
          const best = rankCandidates(entry, candidates)[0];
          return isConfidentMatch(entry, best)
            ? { entry, track: best.track, index: index + batchOffset } as Match
            : null;
        } catch {
          return null;
        }
      }));
      if (generationRef.current !== generation) return null; // cancelled / superseded
      results.forEach((result, batchIndex) => {
        if (result) found.push(result);
        else { missing.push(batch[batchIndex]); missingIndices.push(index + batchIndex); }
      });
      setProgress(Math.min(entries.length, index + batch.length));
    }
    return { found, missing, missingIndices };
  }, []);

  const previewMatches = useCallback(async (
    providedEntries?: ImportedPlaylistEntry[],
    source: ImportSource = { provider: "file" },
    totalFound?: number
  ) => {
    let entries: ImportedPlaylistEntry[];
    if (providedEntries) {
      entries = providedEntries.slice(0, MAX_IMPORTED_ENTRIES);
      const total = Math.max(totalFound ?? 0, providedEntries.length);
      if (total > MAX_IMPORTED_ENTRIES) {
        Alert.alert("Playlist truncated", `${total} tracks found; only the first ${MAX_IMPORTED_ENTRIES} will be imported.`);
      }
    } else try {
      const parsed = parsePlaylistExportDetailed(rawText);
      entries = parsed.entries;
      if (parsed.truncated) {
        Alert.alert("Playlist truncated", `${parsed.totalFound} tracks found; only the first ${entries.length} will be imported.`);
      }
    } catch (error) {
      Alert.alert("Couldn't read playlist export", error instanceof Error ? error.message : "Please check the export and try again.");
      return;
    }
    if (entries.length === 0) {
      Alert.alert("No tracks found", "Paste a CSV, TSV, JSON, M3U, PLS, or a track list with one song per line. Use the format Song Title - Artist.");
      return;
    }
    const generation = ++generationRef.current;
    sourceRef.current = source;
    setIsMatching(true);
    setSaved(false);
    setMatches([]);
    setUnmatchedEntries([]);
    setPreviewed(false);
    addStep("matching", `Matching ${entries.length} tracks`);
    try {
      const result = await matchEntries(entries, generation);
      if (!result || generationRef.current !== generation) return;
      // Keep intentional repeats: a playlist that lists a song twice
      // imports with the song twice.
      setMatches(result.found);
      setUnmatchedEntries(result.missing);
      unmatchedIndicesRef.current = result.missingIndices;
      setPreviewed(true);
      addStep("matched", `${result.found.length} matched · ${result.missing.length} not found`);
    } catch (error) {
      Alert.alert("Import preview failed", error instanceof Error ? error.message : "Please try again with a smaller playlist export.");
    } finally {
      if (generationRef.current === generation) setIsMatching(false);
    }
  }, [addStep, matchEntries, rawText]);

  const importPlaylistLink = useCallback(async (value: string, syncPlaylistId?: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const link = parsePlaylistLink(trimmed);
    if (!link) {
      Alert.alert(
        "Unsupported link",
        "Paste a public Spotify, Apple Music, YouTube Music, Tidal, JioSaavn, Deezer, SoundCloud, Gaana, Wynk, Hungama or Amazon Music playlist link — or load a playlist export file below."
      );
      return;
    }
    const label = PLAYLIST_PROVIDER_LABELS[link.provider];
    resetTimeline(`Import started · ${label}`);
    addStep("service", `${label} public link`);
    const generation = ++generationRef.current;
    setIsImportingLink(true);
    try {
      if (link.provider === "youtube") {
        // Fetch one past the cap so truncation is reported, not silent.
        const fetched = await getYouTubeMusicPlaylistTracks(link.id, MAX_IMPORTED_ENTRIES + 1);
        const tracks = fetched.slice(0, MAX_IMPORTED_ENTRIES);
        if (fetched.length > MAX_IMPORTED_ENTRIES) {
          Alert.alert("Playlist truncated", `This playlist has more than ${MAX_IMPORTED_ENTRIES} tracks; only the first ${MAX_IMPORTED_ENTRIES} will be imported.`);
        }
        if (generationRef.current !== generation) return;
        if (tracks.length === 0) {
          Alert.alert("No tracks found", "This playlist may be private, unavailable, or empty. Try a public YouTube Music playlist.");
          return;
        }
        addStep("fetched", `${tracks.length} tracks received`);
        sourceRef.current = { provider: "youtube", sourceRef: trimmed, syncPlaylistId };
        setPlaylistName((current) => current.trim() === "Imported playlist" ? "YouTube Music playlist" : current);
        setMatches(tracks.map((track, index) => ({ entry: { title: track.title, artist: track.artist }, track, index })));
        setUnmatchedEntries([]);
        setSaved(false);
        setPreviewed(true);
        addStep("matched", `${tracks.length} matched · 0 not found`);
        return;
      }
      const { name, entries, totalFound } = await fetchPlaylistLinkEntries(link);
      if (generationRef.current !== generation) return;
      if (!entries.length) {
        Alert.alert(
          "No tracks found",
          `This ${label} playlist may be private, login-walled, or its page didn't list tracks publicly. Try making it public, or load an export file below.`
        );
        return;
      }
      addStep("fetched", `${entries.length} tracks received`);
      if (name) setPlaylistName((current) => current.trim() === "Imported playlist" ? name.slice(0, 50) : current);
      await previewMatches(entries, { provider: link.provider, sourceRef: trimmed, syncPlaylistId }, totalFound);
    } catch (error) {
      Alert.alert("Import failed", error instanceof Error ? error.message : "Couldn't read this playlist link. Please try again.");
    } finally {
      setIsImportingLink(false);
    }
  }, [addStep, previewMatches, resetTimeline]);

  // Website handoff: lumamusic://import?url=… (or import-playlist?url=…)
  useEffect(() => {
    if (handledDeepLinkRef.current) return;
    const url = typeof params.url === "string" ? params.url : "";
    if (url) {
      handledDeepLinkRef.current = true;
      setPlaylistUrl(url.slice(0, 2048));
      resetTimeline("Request received from website");
      addStep("handoff", "App handoff from lumamusic.devs.surf/import.html");
      void importPlaylistLink(url);
    }
  }, [addStep, importPlaylistLink, params.url, resetTimeline]);

  const importExportFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["text/csv", "text/plain", "application/json", "audio/x-mpegurl", "application/vnd.apple.mpegurl", "audio/x-scpls", "application/pls+xml"],
        copyToCacheDirectory: true
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      const info = await FileSystem.getInfoAsync(asset.uri);
      if (info.exists && (info.size ?? 0) > 512 * 1024) {
        Alert.alert("Export is too large", "Choose a playlist export smaller than 512 KB.");
        return;
      }
      const contents = await FileSystem.readAsStringAsync(asset.uri);
      const { entries, totalFound, truncated } = parsePlaylistExportDetailed(contents);
      if (entries.length === 0) {
        Alert.alert("No tracks found", "LumaMusic couldn't find track names and artists in this file. Try a CSV, JSON, M3U, PLS, or text export.");
        return;
      }
      generationRef.current += 1;
      resetTimeline("Import started · export file");
      setRawText(contents.slice(0, MAX_PASTE_CHARS));
      setPreviewed(false);
      setSaved(false);
      if (playlistName.trim() === "Imported playlist") {
        const suggestedName = asset.name.replace(/\.[^.]+$/, "").trim().slice(0, 50);
        if (suggestedName) setPlaylistName(suggestedName);
      }
      Alert.alert("Playlist export loaded", truncated
        ? `${totalFound} tracks found; the first ${entries.length} will be imported. Preview the matches before saving.`
        : entries.length + " tracks found. Preview the matches before saving.");
    } catch (error) {
      Alert.alert("Couldn't read export", error instanceof Error ? error.message : "Choose a text-based playlist export and try again.");
    }
  };

  const retryUnmatched = async () => {
    if (isMatching || unmatchedEntries.length === 0) return;
    const generation = ++generationRef.current;
    setIsMatching(true);
    addStep("retry", `Retrying ${unmatchedEntries.length} unmatched tracks`);
    try {
      const retryIndices = unmatchedIndicesRef.current;
      const result = await matchEntries(unmatchedEntries, generation, true);
      if (!result || generationRef.current !== generation) return;
      // Retry results slot back into their original playlist positions
      // instead of appending at the end and scrambling the order.
      const reindexed = result.found.map((match) => ({
        ...match,
        index: retryIndices[match.index] ?? match.index
      }));
      setMatches((current) => [...current, ...reindexed].sort((a, b) => a.index - b.index));
      setUnmatchedEntries(result.missing);
      unmatchedIndicesRef.current = result.missingIndices.map(
        (missingIndex) => retryIndices[missingIndex] ?? missingIndex
      );
      addStep("matched", `Retry found ${result.found.length} more · ${result.missing.length} still not found`);
    } finally {
      if (generationRef.current === generation) setIsMatching(false);
    }
  };

  const reimport = async (record: ImportHistoryRecord) => {
    if (record.provider === "spotify-account") {
      Alert.alert("Spotify account import removed", "Paste a public Spotify playlist link to import it again — no login needed.");
      return;
    }
    if (record.sourceRef) {
      setPlaylistUrl(record.sourceRef);
      setPlaylistName(record.name.slice(0, 50));
      await importPlaylistLink(record.sourceRef, record.playlistId);
      return;
    }
    Alert.alert("Can't re-import", "This import came from a file or paste, so there is no source to sync from.");
  };

  const savePlaylist = async () => {
    if (matches.length === 0 || saved || savingRef.current) return;
    savingRef.current = true;
    const name = playlistName.trim() || "Imported playlist";
    const source = sourceRef.current;
    try {
      // Re-import sync: add only tracks not already in the target playlist.
      const existing = source.syncPlaylistId
        ? useLibraryStore.getState().playlists.find((playlist) => playlist.id === source.syncPlaylistId)
        : undefined;
      let playlistId: string;
      let savedCount: number;
      if (existing) {
        const known = new Set(existing.tracks.map((track) => track.id));
        const additions = matches.map((match) => match.track).filter((track) => !known.has(track.id));
        savedCount = addTracksToPlaylist(existing.id, additions);
        playlistId = existing.id;
        addStep("saved", savedCount > 0 ? `Synced · ${savedCount} new tracks added` : "Synced · already up to date");
      } else {
        const created = createPlaylistWithTracks(name, matches.map((match) => match.track));
        if (!created) {
          Alert.alert("Library is full", "You already have 200 playlists, the most LumaMusic stores. Delete a playlist, then save again — nothing was saved.");
          return;
        }
        playlistId = created.id;
        savedCount = created.trackCount;
        addStep("saved", `Saved “${name}” · ${savedCount} tracks`);
        if (created.droppedCount > 0) {
          Alert.alert("Playlist saved", `${created.trackCount.toLocaleString()} tracks saved; ${created.droppedCount.toLocaleString()} tracks past the 1,000-track playlist limit were not saved.`);
        }
      }
      setSaved(true);
      setHistory(await recordImport({
        provider: source.provider,
        name,
        sourceRef: source.sourceRef,
        matched: matches.length,
        unmatched: unmatchedEntries.length,
        playlistId,
        timeline: timelineRef.current
      }));
      router.replace({ pathname: "/playlist/[id]", params: { id: playlistId, title: name } });
    } finally {
      savingRef.current = false;
    }
  };

  const cancelMatching = () => {
    generationRef.current += 1;
    setIsMatching(false);
    setIsImportingLink(false);
    addStep("cancelled", "Import cancelled");
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <BackButton label="Back" fallback="/(tabs)/library" />
        <Text style={styles.title}>Import Playlist</Text>
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomPadding }]} keyboardShouldPersistTaps="handled">
        <View style={styles.introCard}>
          <Ionicons name="swap-horizontal" size={24} color={colors.accent} />
          <Text style={styles.introTitle}>Bring your playlists over.</Text>
          <Text style={styles.introCopy}>Paste a public playlist link (Spotify included — no login needed) or load an export file. LumaMusic matches tracks into its catalogue — up to {MAX_IMPORTED_ENTRIES} per import — and you preview everything before saving.</Text>
          <Pressable style={styles.helpLink} onPress={() => void Linking.openURL("https://lumamusic.devs.surf/import.html").catch(() => undefined)} accessibilityRole="link" accessibilityLabel="Open the LumaMusic import page on the website">
            <Text style={styles.helpText}>Import from the website</Text>
            <Ionicons name="open-outline" size={14} color={colors.accent} />
          </Pressable>
        </View>

        <Text style={styles.label}>Playlist name</Text>
        <TextInput value={playlistName} onChangeText={setPlaylistName} placeholder="Imported playlist" accessibilityLabel="Playlist name" placeholderTextColor={colors.subtle} style={styles.nameInput} maxLength={50} />
        <Text style={styles.label}>Paste a playlist link</Text>
        <TextInput
          value={playlistUrl}
          onChangeText={(value) => { generationRef.current += 1; setPlaylistUrl(value.slice(0, 2048)); }}
          placeholder="Spotify / Apple / YouTube / Tidal / JioSaavn / Deezer / Amazon…" accessibilityLabel="Playlist link"
          placeholderTextColor={colors.subtle}
          style={styles.nameInput}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Pressable style={[styles.primaryButton, (!playlistUrl.trim() || isImportingLink || isMatching) && styles.disabledButton]} disabled={!playlistUrl.trim() || isImportingLink || isMatching} onPress={() => void importPlaylistLink(playlistUrl)}>
          {isImportingLink ? <ActivityIndicator color={colors.accent} /> : <Ionicons name="link" size={17} color={colors.accent} />}
          <Text style={styles.primaryText}>{isImportingLink ? "Importing playlist…" : "Import playlist link"}</Text>
        </Pressable>
        <Text style={styles.helper}>Public links work for Spotify, Apple Music, YouTube Music, Tidal, JioSaavn, Deezer, SoundCloud, Gaana, Wynk, Hungama and Amazon Music — no account needed. Private or login-walled playlists can't be read; make the playlist public or use an export file.</Text>

        {timeline.length > 0 ? (
          <View style={styles.results}>
            <Text style={styles.resultTitle}>Request timelapse</Text>
            {timeline.map((step) => (
              <View key={step.id} style={styles.timelineRow}>
                <Text style={styles.timelineOffset}>{timelineOffsetLabel(timeline, step)}</Text>
                <View style={styles.timelineDot} />
                <Text style={[styles.resultArtist, { flex: 1 }]}>{step.label}</Text>
              </View>
            ))}
            <Text style={styles.helper}>Captured on this device only. No codes, tokens or links are logged anywhere.</Text>
          </View>
        ) : null}

        <View style={styles.sectionDivider}><Text style={styles.sectionDividerText}>Or import a playlist export</Text></View>
        <Text style={styles.label}>Playlist export</Text>
        <TextInput
          value={rawText}
          onChangeText={(value) => { generationRef.current += 1; setRawText(value.slice(0, MAX_PASTE_CHARS)); setPreviewed(false); setSaved(false); }}
          maxLength={MAX_PASTE_CHARS}
          multiline
          textAlignVertical="top"
          accessibilityLabel="Playlist export contents" placeholder={'Paste CSV contents or one track per line:\nSong Title - Artist\nAnother Song - Another Artist'}
          placeholderTextColor={colors.subtle}
          style={styles.textInput}
          autoCapitalize="sentences"
        />
        <Pressable style={[styles.secondaryButton, isMatching && styles.disabledButton]} disabled={isMatching} onPress={() => void importExportFile()}>
          <Ionicons name="document-attach-outline" size={17} color={colors.accent} />
          <Text style={styles.secondaryText}>Choose CSV, JSON, M3U, PLS or text file</Text>
        </Pressable>
        <Text style={styles.helper}>Supports common exports from Spotify, Apple Music and Tidal. Up to {MAX_IMPORTED_ENTRIES} tracks per import; pasted text is capped at 512 KB.</Text>
        <Pressable style={[styles.primaryButton, (!rawText.trim() || isMatching) && styles.disabledButton]} disabled={!rawText.trim() || isMatching} onPress={() => { resetTimeline("Import started · pasted export"); void previewMatches(); }}>
          {isMatching ? <ActivityIndicator color={colors.accent} /> : <Ionicons name="search" size={17} color={colors.accent} />}
          <Text style={styles.primaryText}>{isMatching ? `Matching ${progress} of ${progressTotal}…` : "Preview track matches"}</Text>
        </Pressable>
        {isMatching ? (
          <Pressable style={styles.secondaryButton} onPress={cancelMatching}>
            <Ionicons name="close-circle-outline" size={17} color={colors.accent} />
            <Text style={styles.secondaryText}>Cancel matching</Text>
          </Pressable>
        ) : null}

        {previewed ? (
          <View style={styles.results}>
            <Text style={styles.resultTitle}>{matches.length} matched · {unmatchedEntries.length} not found</Text>
            {matches.slice(0, 12).map((match, index) => (
              <View key={match.track.id + "-" + index} style={styles.resultRow}>
                <Ionicons name="checkmark-circle" size={16} color={colors.mint} />
                <View style={{ flex: 1 }}><Text numberOfLines={1} style={styles.resultTrack}>{match.track.title}</Text><Text numberOfLines={1} style={styles.resultArtist}>{match.track.artist}</Text></View>
              </View>
            ))}
            {matches.length > 12 ? <Text style={styles.helper}>And {matches.length - 12} more matched tracks.</Text> : null}
            {unmatchedEntries.length > 0 ? (
              <View>
                <Text style={styles.unmatchedTitle}>Not found in catalogue ({unmatchedEntries.length})</Text>
                {unmatchedEntries.slice(0, 30).map((entry, i) => (
                  <Text key={i} style={styles.unmatched}>• {entry.title}{entry.artist ? ` — ${entry.artist}` : ""}</Text>
                ))}
                {unmatchedEntries.length > 30 ? <Text style={styles.helper}>And {unmatchedEntries.length - 30} more.</Text> : null}
                <Pressable style={[styles.secondaryButton, isMatching && styles.disabledButton]} disabled={isMatching} onPress={() => void retryUnmatched()}>
                  <Ionicons name="refresh-outline" size={17} color={colors.accent} />
                  <Text style={styles.secondaryText}>{isMatching ? `Matching ${progress} of ${progressTotal}…` : "Retry unmatched"}</Text>
                </Pressable>
              </View>
            ) : null}
            <Pressable style={[styles.primaryButton, (matches.length === 0 || saved) && styles.disabledButton]} disabled={matches.length === 0 || saved} onPress={() => void savePlaylist()} accessibilityRole="button" accessibilityLabel={saved ? "Playlist created" : `Create playlist with ${matches.length} tracks`} accessibilityState={{ disabled: matches.length === 0 || saved }}>
              <Ionicons name={saved ? "checkmark-circle-outline" : "add-circle-outline"} size={17} color={colors.accent} />
              <Text style={styles.primaryText}>{saved ? "Playlist created" : `Create playlist with ${matches.length} tracks`}</Text>
            </Pressable>
          </View>
        ) : null}

        {history.length > 0 ? (
          <View style={styles.results}>
            <Text style={styles.resultTitle}>Import history</Text>
            {history.map((record) => (
              <View key={record.id} style={styles.resultRow}>
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={styles.resultTrack}>{record.name}</Text>
                  <Text style={styles.resultArtist}>
                    {record.provider} · {record.matched} matched · {record.unmatched} not found · {new Date(record.at).toLocaleDateString()}
                  </Text>
                </View>
                {record.sourceRef ? (
                  <Pressable onPress={() => void reimport(record)} disabled={isMatching || isImportingLink} accessibilityRole="button" accessibilityLabel={`Re-import ${record.name}`}>
                    <Text style={styles.helpText}>Re-import</Text>
                  </Pressable>
                ) : null}
              </View>
            ))}
            <Text style={styles.helper}>Re-import syncs new tracks into the same playlist instead of duplicating it.</Text>
          </View>
        ) : null}
        <Text style={styles.disclaimer}>Import matches catalogue entries. It does not copy audio files or subscription access. Review matches before saving.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles(colors: ThemePalette) { return StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingBottom: 6 },
  backText: { color: colors.accent, fontSize: 17 },
  title: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.5 },
  content: { paddingHorizontal: 20, paddingBottom: 110 },
  introCard: { padding: 16, borderRadius: 16, backgroundColor: colors.surface, gap: 8, marginBottom: 8 },
  introTitle: { color: colors.text, fontSize: 20, fontWeight: "600" },
  introCopy: { color: colors.muted, fontSize: 15, lineHeight: 20 },
  helpLink: { flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start", marginTop: 10 },
  helpText: { color: colors.accent, fontSize: 15 },
  label: { color: colors.text, fontSize: 17, fontWeight: "600", marginBottom: 8, marginTop: 24 },
  sectionDivider: { alignItems: "center", marginTop: 28, marginBottom: 4 },
  sectionDividerText: { color: colors.muted, fontSize: 15 },
  nameInput: { color: colors.text, backgroundColor: colors.surface, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 13, fontSize: 17 },
  textInput: { minHeight: 180, maxHeight: 270, color: colors.text, backgroundColor: colors.surface, borderRadius: 12, padding: 14, fontSize: 15, lineHeight: 20 },
  helper: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 8 },
  secondaryButton: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 12, minHeight: 46, paddingHorizontal: 14, marginTop: 12, backgroundColor: colors.surface },
  secondaryText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
  primaryButton: { minHeight: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.surface, marginTop: 16 },
  disabledButton: { opacity: 0.45 },
  primaryText: { color: colors.accent, fontSize: 17, fontWeight: "600" },
  results: { marginTop: 24, padding: 16, backgroundColor: colors.surface, borderRadius: 16 },
  resultTitle: { color: colors.text, fontSize: 20, fontWeight: "600", marginBottom: 10 },
  resultRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  resultTrack: { color: colors.text, fontSize: 16 },
  resultArtist: { color: colors.muted, fontSize: 13, marginTop: 2 },
  timelineRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 5 },
  timelineOffset: { color: colors.muted, fontSize: 12, width: 52, textAlign: "right", fontVariant: ["tabular-nums"] },
  timelineDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  unmatchedTitle: { color: colors.text, fontSize: 15, fontWeight: "600", marginTop: 14, marginBottom: 4 },
  unmatched: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 6 },
  disclaimer: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 24, textAlign: "center" }
}); }
