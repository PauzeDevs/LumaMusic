import AsyncStorage from "@react-native-async-storage/async-storage";
import { sanitizeTimeline, type ImportTimelineStep } from "./importTimeline";
import { getDataGeneration, isCurrentDataGeneration } from "./dataGeneration";

/**
 * On-device import history (last 20). Stores provider, playlist name,
 * source link/id for re-import sync, matched/unmatched counts, the local
 * playlist it created, and the request timeline. No tokens, codes or
 * credentials are ever stored here. The key is in PERSISTED_STORE_KEYS
 * so "clear local data" wipes it too.
 */
export const IMPORT_HISTORY_KEY = "lumamusic-import-history";
const MAX_HISTORY = 20;

export type ImportHistoryRecord = {
  id: string;
  provider: string;
  name: string;
  /** Public source link or provider playlist id, for re-import sync. */
  sourceRef?: string;
  matched: number;
  unmatched: number;
  /** Local playlist created/updated by this import, when saved. */
  playlistId?: string;
  at: number;
  timeline: ImportTimelineStep[];
};

export function sanitizeImportHistory(value: unknown): ImportHistoryRecord[] {
  if (!Array.isArray(value)) return [];
  const records: ImportHistoryRecord[] = [];
  for (const item of value.slice(0, MAX_HISTORY * 2)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const provider = typeof record.provider === "string" ? record.provider.slice(0, 40) : "";
    const name = typeof record.name === "string" ? record.name.slice(0, 120) : "";
    const at = Number(record.at);
    if (!provider || !Number.isFinite(at) || at <= 0) continue;
    records.push({
      id: typeof record.id === "string" && record.id ? record.id.slice(0, 80) : `${provider}-${at}`,
      provider,
      name: name || "Imported playlist",
      sourceRef: typeof record.sourceRef === "string" && record.sourceRef.length <= 2048 ? record.sourceRef : undefined,
      matched: Math.max(0, Math.floor(Number(record.matched) || 0)),
      unmatched: Math.max(0, Math.floor(Number(record.unmatched) || 0)),
      playlistId: typeof record.playlistId === "string" && record.playlistId ? record.playlistId.slice(0, 80) : undefined,
      at,
      timeline: sanitizeTimeline(record.timeline)
    });
    if (records.length >= MAX_HISTORY) break;
  }
  return records.sort((a, b) => b.at - a.at);
}

export async function loadImportHistory(): Promise<ImportHistoryRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(IMPORT_HISTORY_KEY);
    return raw ? sanitizeImportHistory(JSON.parse(raw) as unknown) : [];
  } catch {
    return [];
  }
}

export async function recordImport(record: Omit<ImportHistoryRecord, "id" | "at"> & { at?: number }): Promise<ImportHistoryRecord[]> {
  const generation = getDataGeneration();
  const at = record.at ?? Date.now();
  const entry: ImportHistoryRecord = {
    ...record,
    id: `${record.provider}-${at}-${Math.random().toString(36).slice(2, 8)}`,
    at
  };
  const next = sanitizeImportHistory([entry, ...(await loadImportHistory())]);
  // An import that was still running when the user cleared local data
  // must not write its history record back afterwards.
  if (!isCurrentDataGeneration(generation)) return [];
  try {
    await AsyncStorage.setItem(IMPORT_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // History is a convenience; a storage failure must not fail the import.
  }
  return next;
}
