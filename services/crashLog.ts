// Crash capture: JS fatal errors, unhandled promise rejections and React
// render errors are appended to a capped crash-log.txt in the app document
// directory, and the user is offered a share sheet for it on the next launch.
// The native JVM uncaught-exception handler in LumaAudioEngineModule.kt
// writes the same file (Android documentDirectory is context.filesDir), so a
// native playback crash and a JS crash land in one shareable log instead of
// another guess about the cause.
//
// expo-file-system / expo-sharing / react-native are loaded lazily and cached
// at install time: this module stays importable from node:test for the pure
// formatting/capping helpers, and by the time a fatal error fires the file
// module is already in memory so the write can happen synchronously, before
// the previous (crashing) global handler runs.

export const CRASH_LOG_FILENAME = "crash-log.txt";
// ~64K characters is plenty for several full stacks and keeps the share
// sheet / file small. The native handler enforces the same cap.
export const CRASH_LOG_MAX_CHARS = 64 * 1024;

const ENTRY_SEPARATOR = "\n---\n";

export type CrashKind = "js-fatal" | "unhandled-rejection" | "render" | "native";

/**
 * Redact anything that must never leave the device in a shared crash log:
 * signed stream URLs (googlevideo/Muzo query strings are bearer
 * credentials), API keys/tokens (Muzo, OpenRouter sk-or-, JWTs,
 * legacy Expo push tokens), Authorization headers, and local file
 * paths. Applied before writing (formatCrashEntry) and again before
 * sharing, so logs written by older builds are cleaned too. The native
 * handler in LumaAudioEngineModule.kt applies the same rules.
 */
export function redactCrashText(text: string): string {
  return text
    // Whole URLs: host + path shape is enough to debug; query/fragment
    // carry signatures and keys.
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
      try {
        const parsed = new URL(url.replace(/[),.;]+$/, ""));
        return `${parsed.protocol}//${parsed.hostname}/[redacted-url]`;
      } catch {
        return "[redacted-url]";
      }
    })
    .replace(/\bmuzo_(?:live|app)_[A-Za-z0-9_-]+/g, "[redacted-key]")
    // OpenRouter BYOK keys (sk-or-...) and generic sk- keys.
    .replace(/\bsk-(?:or-)?[A-Za-z0-9_-]{8,}/g, "[redacted-key]")
    // JWTs (Supabase anon/service-role keys and any other bearer JWT):
    // three base64url segments, header always starts with eyJ.
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-jwt]")
    // Legacy Expo push tokens from older builds.
    .replace(/\bExpo(?:nent)?PushToken\[[A-Za-z0-9_-]+\]/g, "[redacted-push-token]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(?:api[_-]?key|access[_-]?token|authorization|signature|sig|token|key)\s*[:=]\s*[^\s&,;]+/gi,
      (match) => match.replace(/[:=].*$/, (tail) => tail[0] + "[redacted]"))
    // Local paths (Android app dirs, imported-file locations).
    .replace(/(?:\/(?:data|storage|sdcard|home|Users|private|var|tmp))\/[^\s"'<>]+/g, "[redacted-path]")
    .replace(/\bfile:\/\/[^\s"'<>]+/gi, "file://[redacted-path]");
}

export function describeError(error: unknown): { name: string; message: string; stack: string | null } {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: error.message || "(no message)",
      stack: typeof error.stack === "string" && error.stack ? error.stack : null
    };
  }
  if (typeof error === "string") return { name: "Error", message: error || "(empty string)", stack: null };
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message = typeof record.message === "string" && record.message ? record.message : safeStringify(error);
    const name = typeof record.name === "string" && record.name ? record.name : "Error";
    const stack = typeof record.stack === "string" && record.stack ? record.stack : null;
    return { name, message, stack };
  }
  return { name: "Error", message: String(error), stack: null };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function formatCrashEntry(
  kind: CrashKind,
  error: unknown,
  options: { timestamp?: Date; componentStack?: string | null } = {}
): string {
  const { name, message, stack } = describeError(error);
  const lines = [
    `[${(options.timestamp ?? new Date()).toISOString()}] ${kind}: ${name}: ${message}`
  ];
  if (stack) lines.push(stack);
  if (options.componentStack) lines.push("Component stack:" + options.componentStack);
  return redactCrashText(lines.join("\n"));
}

/**
 * Append `entry` to `existing`, keeping at most `maxChars` characters.
 * Oldest entries are dropped first (whole entries where possible); a single
 * entry larger than the cap is truncated with a marker so the header and the
 * start of the stack — the part that identifies the crash — survive.
 */
export function appendCappedLog(existing: string, entry: string, maxChars: number = CRASH_LOG_MAX_CHARS): string {
  const cap = Math.max(256, Math.floor(maxChars) || CRASH_LOG_MAX_CHARS);
  let next = existing ? existing.replace(/\s+$/, "") + ENTRY_SEPARATOR + entry : entry;
  if (next.length <= cap) return next + "\n";
  // Drop oldest whole entries until it fits.
  let separatorIndex = next.indexOf(ENTRY_SEPARATOR);
  while (next.length > cap && separatorIndex !== -1) {
    next = next.slice(separatorIndex + ENTRY_SEPARATOR.length);
    separatorIndex = next.indexOf(ENTRY_SEPARATOR);
  }
  if (next.length > cap) {
    const marker = "\n…[crash log truncated]";
    next = next.slice(0, cap - marker.length) + marker;
  }
  return next + "\n";
}

export function hasPendingCrashLog(contents: string | null | undefined): boolean {
  return typeof contents === "string" && contents.trim().length > 0;
}

// --- File access (lazy, cached) -------------------------------------------

type FileSystemModule = typeof import("expo-file-system");
let fileSystem: FileSystemModule | null = null;
let fileSystemPromise: Promise<FileSystemModule | null> | null = null;

function loadFileSystem(): Promise<FileSystemModule | null> {
  if (fileSystem) return Promise.resolve(fileSystem);
  if (!fileSystemPromise) {
    fileSystemPromise = import("expo-file-system")
      .then((module) => {
        fileSystem = module;
        return module;
      })
      .catch(() => null);
  }
  return fileSystemPromise;
}

function crashLogFile(fs: FileSystemModule) {
  return new fs.File(fs.Paths.document, CRASH_LOG_FILENAME);
}

/** Synchronous append; returns false if the FS module is not loaded yet. */
function recordCrashSync(kind: CrashKind, error: unknown, componentStack?: string | null): boolean {
  if (!fileSystem) return false;
  try {
    const file = crashLogFile(fileSystem);
    const existing = file.exists ? file.textSync() : "";
    file.write(appendCappedLog(existing, formatCrashEntry(kind, error, { componentStack })));
    return true;
  } catch {
    // Crash capture must never become the crash.
    return false;
  }
}

export async function recordCrash(
  kind: CrashKind,
  error: unknown,
  componentStack?: string | null
): Promise<void> {
  if (recordCrashSync(kind, error, componentStack)) return;
  await loadFileSystem();
  recordCrashSync(kind, error, componentStack);
}

export async function readCrashLog(): Promise<string | null> {
  const fs = await loadFileSystem();
  if (!fs) return null;
  try {
    const file = crashLogFile(fs);
    return file.exists ? file.textSync() : null;
  } catch {
    return null;
  }
}

export async function clearCrashLog(): Promise<boolean> {
  const fs = await loadFileSystem();
  if (!fs) return false;
  try {
    const file = crashLogFile(fs);
    if (file.exists) file.delete();
    return true;
  } catch {
    // Report it: clear-local-data must not claim the log is gone.
    return false;
  }
}

/** Share the crash log file; clears it once the share sheet has been shown. */
export async function shareCrashLog(): Promise<boolean> {
  const fs = await loadFileSystem();
  if (!fs) return false;
  try {
    const file = crashLogFile(fs);
    if (!file.exists) return false;
    // Logs written before redaction existed (or by the native handler)
    // are cleaned in place before anything leaves the device.
    try {
      const contents = file.textSync();
      const redacted = redactCrashText(contents);
      if (redacted !== contents) file.write(redacted);
    } catch {
      // If we cannot verify the log is clean, do not share it.
      return false;
    }
    const Sharing = await import("expo-sharing");
    if (!(await Sharing.isAvailableAsync())) return false;
    await Sharing.shareAsync(file.uri, {
      mimeType: "text/plain",
      dialogTitle: "Share LumaMusic crash log",
      UTI: "public.plain-text"
    });
    await clearCrashLog();
    return true;
  } catch {
    return false;
  }
}

let promptedThisLaunch = false;

/**
 * On launch, if a previous session left a crash log, offer to share it.
 * Either choice clears the log so the prompt happens once per crash, not on
 * every launch. Returns true when a prompt was shown.
 */
export async function promptToSharePendingCrashLog(): Promise<boolean> {
  if (promptedThisLaunch) return false;
  promptedThisLaunch = true;
  const contents = await readCrashLog();
  if (!hasPendingCrashLog(contents)) return false;
  try {
    const { Alert } = await import("react-native");
    Alert.alert(
      "LumaMusic crashed last time",
      "A crash log was saved. Sharing it helps fix the crash. It contains the error and stack trace, with stream URLs, keys and file paths removed — please still check it before sending if that matters to you.",
      [
        { text: "Not now", style: "cancel", onPress: () => void clearCrashLog() },
        { text: "Share crash log", onPress: () => void shareCrashLog() }
      ]
    );
    return true;
  } catch {
    return false;
  }
}

// --- Global handlers --------------------------------------------------------

type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

let installed = false;
let lastRejection: { reason: unknown; at: number } | null = null;

function recordRejection(reason: unknown) {
  // addEventListener and onunhandledrejection can both fire for one
  // rejection depending on the Hermes/RN version; record it once.
  const now = Date.now();
  if (lastRejection && lastRejection.reason === reason && now - lastRejection.at < 1000) return;
  lastRejection = { reason, at: now };
  if (!recordCrashSync("unhandled-rejection", reason)) {
    void recordCrash("unhandled-rejection", reason);
  }
}

/**
 * Install JS fatal + unhandled-rejection capture. Idempotent. The previous
 * global handler is always called afterwards, so dev redboxes and the
 * platform's fatal behaviour are unchanged — we only write the log first.
 */
export function installCrashCapture(): void {
  if (installed) return;
  installed = true;
  // Preload so a later fatal can write synchronously.
  void loadFileSystem();

  const globalScope = globalThis as typeof globalThis & {
    ErrorUtils?: {
      getGlobalHandler?: () => GlobalErrorHandler;
      setGlobalHandler?: (handler: GlobalErrorHandler) => void;
    };
    onunhandledrejection?: ((event: { reason?: unknown }) => void) | null;
    addEventListener?: (type: string, listener: (event: { reason?: unknown }) => void) => void;
  };

  try {
    const errorUtils = globalScope.ErrorUtils;
    if (errorUtils?.setGlobalHandler) {
      const previous = errorUtils.getGlobalHandler?.();
      errorUtils.setGlobalHandler((error, isFatal) => {
        if (isFatal) {
          if (!recordCrashSync("js-fatal", error)) {
            // FS not loaded yet (crash in the first moments): best-effort
            // async write; the previous handler may end the process first.
            void recordCrash("js-fatal", error);
          }
        }
        previous?.(error, isFatal);
      });
    }
  } catch {
    // Never let capture setup break startup.
  }

  try {
    globalScope.addEventListener?.("unhandledrejection", (event) => recordRejection(event?.reason));
  } catch {
    // Older runtimes without the event: onunhandledrejection below covers it.
  }
  try {
    const previousOnUnhandled = globalScope.onunhandledrejection;
    globalScope.onunhandledrejection = (event) => {
      recordRejection(event?.reason);
      previousOnUnhandled?.(event);
    };
  } catch {
    // Assignment can throw on frozen globals; the listener above still works.
  }
}
