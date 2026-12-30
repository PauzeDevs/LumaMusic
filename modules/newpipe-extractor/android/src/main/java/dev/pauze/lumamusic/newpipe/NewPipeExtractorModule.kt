package dev.pauze.lumamusic.newpipe

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

private class LumaNewPipeDownloader : Downloader() {
  private fun register(connection: HttpURLConnection, requestId: String?) {
    if (requestId.isNullOrBlank()) return
    activeConnections.compute(requestId) { _, current ->
      val connections = current ?: ConcurrentHashMap.newKeySet<HttpURLConnection>()
      connections.add(connection)
      connections
    }
  }

  private fun unregister(connection: HttpURLConnection, requestId: String?) {
    if (requestId.isNullOrBlank()) return
    activeConnections.computeIfPresent(requestId) { _, connections ->
      connections.remove(connection)
      if (connections.isEmpty()) null else connections
    }
  }

  private fun ensureNotCancelled(requestId: String?) {
    if (Thread.currentThread().isInterrupted || (!requestId.isNullOrBlank() && cancelledRequestIds.contains(requestId))) {
      throw IOException("NewPipe extraction was cancelled.")
    }
  }

  private fun readBoundedResponse(input: InputStream, requestId: String?): String {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(16 * 1024)
    var totalBytes = 0
    input.use { stream ->
      while (true) {
        ensureNotCancelled(requestId)
        val count = stream.read(buffer)
        if (count < 0) break
        totalBytes += count
        if (totalBytes > MAX_RESPONSE_BYTES) {
          throw IOException("YouTube extractor response exceeded the 8 MB safety limit.")
        }
        output.write(buffer, 0, count)
      }
    }
    return output.toString(Charsets.UTF_8.name())
  }

  override fun execute(request: Request): Response {
    val connection = URL(request.url()).openConnection() as HttpURLConnection
    val requestId = activeRequestId.get()
    register(connection, requestId)
    try {
      ensureNotCancelled(requestId)
      connection.requestMethod = request.httpMethod()
      connection.connectTimeout = 15000
      connection.readTimeout = 20000
      connection.instanceFollowRedirects = true
      connection.setRequestProperty("User-Agent", USER_AGENT)
      request.headers().forEach { (name, values) ->
        if (values.isNotEmpty()) connection.setRequestProperty(name, values.joinToString(", "))
      }

      val body = request.dataToSend()
      if (body != null) {
        connection.doOutput = true
        connection.outputStream.use { it.write(body) }
      }

      ensureNotCancelled(requestId)
      val code = connection.responseCode
      ensureNotCancelled(requestId)
      val contentLength = connection.getHeaderFieldLong("Content-Length", -1L)
      if (contentLength > MAX_RESPONSE_BYTES) {
        throw IOException("YouTube extractor response exceeded the 8 MB safety limit.")
      }
      val stream: InputStream? = if (code >= 400) connection.errorStream else connection.inputStream
      val responseBody = stream?.let { readBoundedResponse(it, requestId) } ?: ""

      val responseHeaders = connection.headerFields
        .filterKeys { it != null }
        .mapKeys { it.key!! }
        .mapValues { it.value ?: emptyList() }

      return Response(
        code,
        connection.responseMessage ?: "",
        responseHeaders,
        responseBody,
        connection.url.toString()
      )
    } finally {
      unregister(connection, requestId)
      connection.disconnect()
    }
  }

  companion object {
    val activeRequestId = ThreadLocal<String?>()
    val activeConnections = ConcurrentHashMap<String, MutableSet<HttpURLConnection>>()
    val cancelledRequestIds = ConcurrentHashMap.newKeySet<String>()

    fun cancel(requestId: String) {
      cancelledRequestIds.add(requestId)
      activeConnections.remove(requestId)?.forEach { connection ->
        try { connection.disconnect() } catch (_: Exception) { }
      }
    }

    private const val MAX_RESPONSE_BYTES = 8L * 1024L * 1024L
    const val USER_AGENT =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  }
}

class NewPipeExtractorModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NewPipeExtractor")

    Function("cancelExtraction") { requestId: String ->
      if (requestId.matches(Regex("newpipe-[0-9]{1,16}"))) {
        LumaNewPipeDownloader.cancel(requestId)
      }
    }

    AsyncFunction("extractAudio") { videoId: String, requestId: String, quality: String ->
      require(videoId.matches(Regex("[A-Za-z0-9_-]{11}"))) {
        "Invalid YouTube video ID."
      }
      require(requestId.matches(Regex("newpipe-[0-9]{1,16}"))) {
        "Invalid NewPipe extraction request ID."
      }

      // Do not clear a cancellation marker here: cancelExtraction may run
      // before Expo schedules this async function on its worker thread.
      LumaNewPipeDownloader.activeRequestId.set(requestId)
      try {
        synchronized(NewPipe::class.java) {
          if (NewPipe.getDownloader() == null) {
            NewPipe.init(LumaNewPipeDownloader())
          }
        }

        val extractor = ServiceList.YouTube.getStreamExtractor(
          "https://www.youtube.com/watch?v=$videoId"
        )
        extractor.fetchPage()

        require(quality in setOf("standard", "high", "very_high")) { "Invalid audio quality preference." }
        val audioStreams = extractor.audioStreams.filter { it.isUrl && it.content.isNotBlank() }
        // Quality values are bitrate caps, mirroring the JS selector:
        // standard (also used for Data Saver) caps at 128 kbps instead of
        // returning the best 256 kbps stream, and high caps at 160 kbps
        // instead of matching Very High.
        val cap = when (quality) { "high" -> 160_000; "very_high" -> 256_000; else -> 128_000 }
        val knownBitrate = audioStreams.filter { it.averageBitrate > 0 }
        val withinCap = knownBitrate.filter { it.averageBitrate <= cap }
        val mp4First = compareByDescending<org.schabi.newpipe.extractor.stream.AudioStream> {
          it.format?.mimeType?.contains("audio/mp4") == true
        }
        val best = when {
          withinCap.isNotEmpty() -> withinCap.sortedWith(
            compareByDescending<org.schabi.newpipe.extractor.stream.AudioStream> { it.averageBitrate }
              .then(mp4First)
          ).first()
          knownBitrate.isNotEmpty() -> knownBitrate.sortedWith(
            compareBy<org.schabi.newpipe.extractor.stream.AudioStream> { it.averageBitrate }
              .then(mp4First)
          ).first()
          else -> audioStreams.sortedWith(mp4First).firstOrNull()
        } ?: throw IllegalStateException("NewPipe did not return a direct audio stream.")

        mapOf(
          "url" to best.content,
          "mimeType" to (best.format?.mimeType ?: "audio/*"),
          "durationSeconds" to extractor.length.toDouble(),
          "bitrate" to best.averageBitrate,
          "userAgent" to LumaNewPipeDownloader.USER_AGENT
        )
      } finally {
        LumaNewPipeDownloader.activeRequestId.remove()
        LumaNewPipeDownloader.cancelledRequestIds.remove(requestId)
      }
    }
  }
}
