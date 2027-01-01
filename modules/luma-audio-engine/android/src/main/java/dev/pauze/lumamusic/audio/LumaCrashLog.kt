package dev.pauze.lumamusic.audio

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * JVM uncaught-exception capture shared by the React Native module and the
 * Android Auto media service. Installing only from the module left an
 * Auto-only process (service bound, JS never started) with no crash log at
 * all. Writes are synchronized: two threads crashing together used to race
 * the read-modify-write and could lose or corrupt the entry.
 *
 * Native signals (SIGSEGV/SIGABRT in decoder/DSP code) cannot be captured
 * from the JVM; those still need logcat/tombstones from a device.
 */
internal object LumaCrashLog {
  // Must match services/crashLog.ts (same file, same cap).
  private const val CRASH_LOG_FILENAME = "crash-log.txt"
  private const val CRASH_LOG_MAX_CHARS = 64 * 1024
  private val lock = Any()
  @Volatile private var installed = false

  fun install(context: Context) {
    synchronized(lock) {
      if (installed) return
      installed = true
    }
    val filesDir = context.applicationContext.filesDir
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        write(filesDir, thread, error)
      } catch (_: Throwable) {
        // Crash capture must never mask the original crash.
      }
      if (previous != null) {
        previous.uncaughtException(thread, error)
      } else {
        android.os.Process.killProcess(android.os.Process.myPid())
      }
    }
  }

  private fun write(filesDir: File, thread: Thread, error: Throwable) {
    val stack = StringWriter().also { writer ->
      PrintWriter(writer).use { error.printStackTrace(it) }
    }.toString()
    val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
      .apply { timeZone = TimeZone.getTimeZone("UTC") }
      .format(Date())
    val entry = redact(
      "[" + timestamp + "] native: " +
        error.javaClass.name + ": " + (error.message ?: "(no message)") +
        " (thread " + thread.name + ")\n" + stack.trimEnd()
    )
    synchronized(lock) {
      val file = File(filesDir, CRASH_LOG_FILENAME)
      val existing = if (file.exists()) file.readText() else ""
      var next = if (existing.isBlank()) entry else existing.trimEnd() + "\n---\n" + entry
      while (next.length > CRASH_LOG_MAX_CHARS) {
        val separator = next.indexOf("\n---\n")
        if (separator == -1) break
        next = next.substring(separator + 5)
      }
      if (next.length > CRASH_LOG_MAX_CHARS) {
        val marker = "\n\u2026[crash log truncated]"
        next = next.substring(0, CRASH_LOG_MAX_CHARS - marker.length) + marker
      }
      file.writeText(next + "\n")
    }
  }

  /**
   * Same rules as redactCrashText in services/crashLog.ts (Batch A): signed
   * stream URLs, API keys/tokens and local paths never reach the shareable
   * log. ExoPlayer errors routinely embed the full signed URL.
   */
  private fun redact(text: String): String {
    var result = Regex("https?://[^\\s\"'<>]+", RegexOption.IGNORE_CASE).replace(text) { match ->
      val host = try { Uri.parse(match.value.trimEnd(')', ',', '.', ';')).host } catch (_: Exception) { null }
      if (host.isNullOrBlank()) "[redacted-url]" else "https://$host/[redacted-url]"
    }
    result = Regex("\\bmuzo_(?:live|app)_[A-Za-z0-9_-]+").replace(result, "[redacted-key]")
    // OpenRouter BYOK keys (sk-or-...) and generic sk- keys.
    result = Regex("\\bsk-(?:or-)?[A-Za-z0-9_-]{8,}").replace(result, "[redacted-key]")
    // JWTs (Supabase anon/service-role keys and any other bearer JWT).
    result = Regex("\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}")
      .replace(result, "[redacted-jwt]")
    // Legacy Expo push tokens from older builds.
    result = Regex("\\bExpo(?:nent)?PushToken\\[[A-Za-z0-9_-]+\\]")
      .replace(result, "[redacted-push-token]")
    result = Regex("\\bBearer\\s+[A-Za-z0-9._~+/=-]+", RegexOption.IGNORE_CASE)
      .replace(result, "Bearer [redacted]")
    result = Regex(
      "\\b(?:api[_-]?key|access[_-]?token|authorization|signature|sig|token|key)\\s*[:=]\\s*[^\\s&,;]+",
      RegexOption.IGNORE_CASE
    ).replace(result) { match ->
      val separator = match.value.indexOfFirst { it == ':' || it == '=' }
      if (separator < 0) "[redacted]" else match.value.substring(0, separator + 1) + "[redacted]"
    }
    result = Regex("(?:/(?:data|storage|sdcard|home|Users|private|var|tmp))/[^\\s\"'<>]+")
      .replace(result, "[redacted-path]")
    result = Regex("\\bfile://[^\\s\"'<>]+", RegexOption.IGNORE_CASE)
      .replace(result, "file://[redacted-path]")
    return result
  }
}
