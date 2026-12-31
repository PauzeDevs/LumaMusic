import { Ionicons } from "@react-native-vector-icons/ionicons/static";
import { router } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ThemePalette } from "../theme/colors";
import { useTheme } from "../theme/useTheme";
import { parsePlaylistExportDetailed, type ImportedPlaylistEntry } from "../services/playlistImport";
import { fetchPlaylistLinkEntries, parsePlaylistLink } from "../services/playlistLink";
import { getYouTubeMusicPlaylistTracks, searchYouTubeMusicTracks } from "../services/youtubeMusic";
import type { MusicTrack } from "../types/music";
import { useLibraryStore } from "../store/library";
import { BackButton } from "../components/BackButton";

type Match = { entry: ImportedPlaylistEntry; track: MusicTrack };

/** Same cap as the export-file picker, so a giant paste cannot freeze the screen. */
const MAX_PASTE_CHARS = 512 * 1024;

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function similarity(left: string, right: string): number {
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aWords = new Set(a.split(/\s+/));
  const bWords = new Set(b.split(/\s+/));
  let overlap = 0;
  aWords.forEach((word) => { if (bWords.has(word)) overlap += 1; });
  return overlap / Math.max(aWords.size, bWords.size);
}

export default function ImportPlaylistScreen() {
  const { colors, blurTint } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [playlistName, setPlaylistName] = useState("Imported playlist");
  const [rawText, setRawText] = useState("");
  const [playlistUrl, setPlaylistUrl] = useState("");
  const [isImportingLink, setIsImportingLink] = useState(false);
  const [isMatching, setIsMatching] = useState(false);
  const [progress, setProgress] = useState(0);
  const [matches, setMatches] = useState<Match[]>([]);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [previewed, setPreviewed] = useState(false);
  const createPlaylistWithTracks = useLibraryStore((state) => state.createPlaylistWithTracks);
  // Guards against double-taps creating duplicate playlists while async
  // state updates are still in flight.
  const savingRef = useRef(false);
  // Generation token: editing the paste/link (or starting a new preview)
  // invalidates any in-flight matching, so stale results for the old text
  // can never land as if they matched the new text.
  const generationRef = useRef(0);
  const [saved, setSaved] = useState(false);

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

  const previewMatches = async (providedEntries?: ImportedPlaylistEntry[]) => {
    let entries: ImportedPlaylistEntry[];
    if (providedEntries) {
      entries = providedEntries.slice(0, 100);
      if (providedEntries.length > 100) Alert.alert("Playlist truncated", `${providedEntries.length} tracks found; only the first 100 will be imported.`);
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
    if (isMatching) return;
    const generation = ++generationRef.current;
    const isCurrent = () => generationRef.current === generation;
    setIsMatching(true);
    setSaved(false);
    setMatches([]);
    setDuplicateCount(0);
    setUnmatched([]);
    setPreviewed(false);
    setProgress(0);
    const found: Match[] = [];
    const missing: string[] = [];

    try {
      for (let index = 0; index < entries.length; index += 3) {
        const batch = entries.slice(index, index + 3);
        const results = await Promise.all(batch.map(async (entry) => {
          try {
            const query = [entry.title, entry.artist].filter(Boolean).join(" ");
            const candidates = await searchYouTubeMusicTracks(query, 6);
            const ranked = candidates.map((track) => {
              const titleScore = similarity(entry.title, track.title);
              const artistScore = entry.artist ? similarity(entry.artist, track.artist) : 0.5;
              return { track, score: titleScore * 0.82 + artistScore * 0.18 };
            }).sort((a, b) => b.score - a.score);
            const best = ranked[0];
            const hasArtist = Boolean(entry.artist.trim());
            const isConfidentMatch = Boolean(best && best.score >= 0.76 && similarity(entry.title, best.track.title) >= 0.72 && (!hasArtist || similarity(entry.artist, best.track.artist) >= 0.5));
            return isConfidentMatch && best ? { entry, track: best.track } as Match : null;
          } catch {
            return null;
          }
        }));
        if (!isCurrent()) return; // paste edited mid-match: drop stale results
        results.forEach((result, batchIndex) => {
          if (result) found.push(result);
          else missing.push(batch[batchIndex].artist ? `${batch[batchIndex].title} — ${batch[batchIndex].artist}` : batch[batchIndex].title);
        });
        setProgress(Math.min(entries.length, index + batch.length));
      }
      if (!isCurrent()) return;
      // Keep intentional repeats: a playlist that lists a song twice
      // imports with the song twice, so nothing is skipped as a duplicate.
      setMatches(found);
      setDuplicateCount(0);
      setUnmatched(missing);
      setPreviewed(true);
    } catch (error) {
      Alert.alert("Import preview failed", error instanceof Error ? error.message : "Please try again with a smaller playlist export.");
    } finally {
      setIsMatching(false);
    }
  };

  const importPlaylistLink = async () => {
    const value = playlistUrl.trim();
    if (!value) return;
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      Alert.alert("Invalid playlist link", "Paste a complete public playlist URL.");
      return;
    }

    const link = parsePlaylistLink(value);
    if (link && link.provider !== "youtube") {
      const generation = ++generationRef.current;
      setIsImportingLink(true);
      try {
        const { name, entries } = await fetchPlaylistLinkEntries(link);
        if (generationRef.current !== generation) return; // link edited mid-fetch
        if (!entries.length) {
          Alert.alert("No tracks found", "This playlist may be private, unavailable, or its page didn't list tracks. Try making it public, or load an export file below.");
          return;
        }
        if (name && playlistName.trim() === "Imported playlist") setPlaylistName(name.slice(0, 50));
        await previewMatches(entries);
      } catch (error) {
        Alert.alert("Import failed", error instanceof Error ? error.message : "Couldn't read this playlist link. Please try again.");
      } finally { setIsImportingLink(false); }
      return;
    }
    const playlistId = link?.provider === "youtube" ? link.id : null;
    if (playlistId) {
      // Same preview-before-saving flow as every other link: this used to
      // save straight to the library, contradicting the helper copy.
      const generation = ++generationRef.current;
      setIsImportingLink(true);
      try {
        const tracks = await getYouTubeMusicPlaylistTracks(playlistId);
        if (generationRef.current !== generation) return; // link edited mid-fetch
        if (tracks.length === 0) {
          Alert.alert("No tracks found", "This playlist may be private, unavailable, or empty. Try a public YouTube Music playlist.");
          return;
        }
        if (playlistName.trim() === "Imported playlist") setPlaylistName("YouTube Music playlist");
        // Preview before saving (batch E flow); intentional repeats are
        // kept, and the playlist-cap check happens in savePlaylist.
        setMatches(tracks.map((track) => ({ entry: { title: track.title, artist: track.artist }, track })));
        setDuplicateCount(0);
        setUnmatched([]);
        setSaved(false);
        setPreviewed(true);
      } catch (error) {
        Alert.alert("Import failed", error instanceof Error ? error.message : "Couldn't read this playlist. Please try again.");
      } finally {
        setIsImportingLink(false);
      }
      return;
    }

    Alert.alert("Unsupported link", "Paste a public Spotify, Apple Music, or YouTube Music playlist link — or load a playlist export file below.");
  };

  const savePlaylist = () => {
    if (matches.length === 0 || saved || savingRef.current) return;
    savingRef.current = true;
    const name = playlistName.trim() || "Imported playlist";
    const created = createPlaylistWithTracks(name, matches.map((match) => match.track));
    if (!created) {
      savingRef.current = false;
      Alert.alert("Library is full", "You already have 200 playlists, the most LumaMusic stores. Delete a playlist, then save again — nothing was saved.");
      return;
    }
    setSaved(true);
    if (created.droppedCount > 0) {
      Alert.alert("Playlist saved", `${created.trackCount.toLocaleString()} tracks saved; ${created.droppedCount.toLocaleString()} tracks past the 1,000-track playlist limit were not saved.`, [
        { text: "Open playlist", onPress: () => router.replace({ pathname: "/playlist/[id]", params: { id: created.id, title: name } }) }
      ]);
      return;
    }
    router.replace({ pathname: "/playlist/[id]", params: { id: created.id, title: name } });
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <BackButton label="Back" fallback="/(tabs)/library" />
        <Text style={styles.title}>Import Playlist</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.introCard}>
          <Ionicons name="swap-horizontal" size={24} color={colors.accent} />
          <Text style={styles.introTitle}>Bring your playlists over.</Text>
          <Text style={styles.introCopy}>Paste a CSV export or a plain track list. LumaMusic searches its catalogue and builds a local playlist from the tracks it can match.</Text>
          <Pressable style={styles.helpLink} onPress={() => void Linking.openURL("https://www.tunemymusic.com/").catch(() => undefined)} accessibilityRole="link" accessibilityLabel="Open TuneMyMusic to export a playlist">
            <Text style={styles.helpText}>Open TuneMyMusic to export a playlist</Text>
            <Ionicons name="open-outline" size={14} color={colors.accent} />
          </Pressable>
        </View>
        <Text style={styles.label}>Playlist name</Text>
        <TextInput value={playlistName} onChangeText={setPlaylistName} placeholder="Imported playlist" accessibilityLabel="Playlist name" placeholderTextColor={colors.subtle} style={styles.nameInput} maxLength={50} />
        <Text style={styles.label}>Paste a playlist link</Text>
        <TextInput
          value={playlistUrl}
          onChangeText={(value) => { generationRef.current += 1; setPlaylistUrl(value.slice(0, 2048)); }}
          placeholder="Spotify / Apple Music / YouTube Music playlist link" accessibilityLabel="Playlist link"
          placeholderTextColor={colors.subtle}
          style={styles.nameInput}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Pressable style={[styles.primaryButton, (!playlistUrl.trim() || isImportingLink) && styles.disabledButton]} disabled={!playlistUrl.trim() || isImportingLink} onPress={() => void importPlaylistLink()}>
          {isImportingLink ? <ActivityIndicator color={colors.accent} /> : <Ionicons name="link" size={17} color={colors.accent} />}
          <Text style={styles.primaryText}>{isImportingLink ? "Importing playlist…" : "Import playlist link"}</Text>
        </Pressable>
        <Text style={styles.helper}>Public Spotify, Apple Music and YouTube Music playlist links work — no account connection. You preview matches (and anything not found) before saving.</Text>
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
        <Text style={styles.helper}>Supports common exports from Spotify, Apple Music and Tidal. LumaMusic matches track metadata; it doesn't copy account access or audio. Up to 100 tracks per import; pasted text is capped at 512 KB.</Text>
        <Pressable style={[styles.primaryButton, (!rawText.trim() || isMatching) && styles.disabledButton]} disabled={!rawText.trim() || isMatching} onPress={() => void previewMatches()}>
          {isMatching ? <ActivityIndicator color={colors.accent} /> : <Ionicons name="search" size={17} color={colors.accent} />}
          <Text style={styles.primaryText}>{isMatching ? "Matching " + progress + " tracks…" : "Preview track matches"}</Text>
        </Pressable>

        {previewed ? (
          <View style={styles.results}>
            <Text style={styles.resultTitle}>{matches.length} matched · {unmatched.length} not found{duplicateCount > 0 ? ` · ${duplicateCount} duplicate${duplicateCount === 1 ? "" : "s"} skipped` : ""}</Text>
            {matches.slice(0, 12).map((match, index) => (
              <View key={match.track.id + "-" + index} style={styles.resultRow}>
                <Ionicons name="checkmark-circle" size={16} color={colors.mint} />
                <View style={{ flex: 1 }}><Text numberOfLines={1} style={styles.resultTrack}>{match.track.title}</Text><Text numberOfLines={1} style={styles.resultArtist}>{match.track.artist}</Text></View>
              </View>
            ))}
            {matches.length > 12 ? <Text style={styles.helper}>And {matches.length - 12} more matched tracks.</Text> : null}
            {unmatched.length > 0 ? <View><Text style={styles.unmatchedTitle}>Not found in catalogue ({unmatched.length})</Text>{unmatched.map((item, i) => <Text key={i} style={styles.unmatched}>• {item}</Text>)}</View> : null}
            <Pressable style={[styles.primaryButton, (matches.length === 0 || saved) && styles.disabledButton]} disabled={matches.length === 0 || saved} onPress={savePlaylist} accessibilityRole="button" accessibilityLabel={saved ? "Playlist created" : `Create playlist with ${matches.length} tracks`} accessibilityState={{ disabled: matches.length === 0 || saved }}>
              <Ionicons name={saved ? "checkmark-circle-outline" : "add-circle-outline"} size={17} color={colors.accent} />
              <Text style={styles.primaryText}>{saved ? "Playlist created" : `Create playlist with ${matches.length} tracks`}</Text>
            </Pressable>
          </View>
        ) : null}
        <Text style={styles.disclaimer}>Import matches catalogue entries. It does not copy audio files, subscription access, or private account data. Review matches before saving.</Text>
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
  helpLink: { flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start", marginTop: 3 },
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
  unmatchedTitle: { color: colors.text, fontSize: 15, fontWeight: "600", marginTop: 14, marginBottom: 4 },
  unmatched: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 12 },
  disclaimer: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 24, textAlign: "center" }
}); }
