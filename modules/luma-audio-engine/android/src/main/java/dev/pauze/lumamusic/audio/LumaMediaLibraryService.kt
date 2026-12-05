package dev.pauze.lumamusic.audio

import android.net.Uri
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONArray
import org.json.JSONObject

/** Exposes the app's shared ExoPlayer and local library through Android Auto. */
@UnstableApi
class LumaMediaLibraryService : MediaLibraryService() {
  private var librarySession: MediaLibrarySession? = null

  override fun onCreate() {
    super.onCreate()
    setApplicationContext(applicationContext)
    restoreCatalog(applicationContext)
    val sharedPlayer = LumaSharedPlayer.attachService(applicationContext)
    librarySession = MediaLibrarySession.Builder(this, sessionPlayer(sharedPlayer), LibraryCallback()).build()
    activeSession = librarySession
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? =
    librarySession

  override fun onDestroy() {
    librarySession?.release()
    librarySession = null
    activeSession = null
    pendingTrackRequests.entries.toList().forEach { (trackId, request) ->
      if (pendingTrackRequests.remove(trackId, request)) {
        requestHandler.removeCallbacks(request.timeout)
        request.future.cancel(false)
      }
    }
    LumaSharedPlayer.detachService()
    super.onDestroy()
  }

  companion object {
    private const val ROOT_ID = "lumamusic_root"
    private const val LIKED_ID = "category:liked"
    private const val RECENT_ID = "category:recent"
    private const val LOCAL_ID = "category:local"
    private const val PLAYLISTS_ID = "category:playlists"
    private const val CATALOG_PREFERENCES = "lumamusic-android-auto"
    private const val CATALOG_KEY = "library-catalog-v1"
    private val requestHandler = Handler(Looper.getMainLooper())
    private data class PendingTrackRequest(
      val future: SettableFuture<MutableList<MediaItem>>,
      val timeout: Runnable
    )
    private val pendingTrackRequests = ConcurrentHashMap<String, PendingTrackRequest>()

    @Volatile private var activeSession: MediaLibrarySession? = null
    @Volatile private var appContext: Context? = null
    @Volatile private var catalog: Map<String, Any?> = emptyMap()
    @Volatile private var trackRequestListener: ((String) -> Unit)? = null
    @Volatile private var transportControlListener: ((Boolean) -> Unit)? = null

    fun setTransportControlListener(listener: ((Boolean) -> Unit)?) {
      transportControlListener = listener
    }

    fun requestTransportControl(next: Boolean): Boolean {
      val listener = transportControlListener ?: return false
      listener.invoke(next)
      return true
    }

    fun updatePlayer(player: androidx.media3.common.Player) {
      activeSession?.setPlayer(sessionPlayer(player))
    }

    fun setApplicationContext(context: Context) {
      appContext = context.applicationContext
    }

    private fun sessionPlayer(delegate: androidx.media3.common.Player): androidx.media3.common.Player =
      object : ForwardingPlayer(delegate) {
        override fun isCommandAvailable(command: Int): Boolean = when (command) {
          androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT,
          androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
          androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS,
          androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> true
          else -> super.isCommandAvailable(command)
        }

        override fun getAvailableCommands(): androidx.media3.common.Player.Commands =
          super.getAvailableCommands().buildUpon()
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT)
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS)
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
            .build()

        override fun hasNextMediaItem(): Boolean = transportControlListener != null || super.hasNextMediaItem()
        override fun hasPreviousMediaItem(): Boolean = transportControlListener != null || super.hasPreviousMediaItem()

        override fun seekToNext() { if (!requestTransportControl(true)) super.seekToNext() }
        override fun seekToNextMediaItem() { if (!requestTransportControl(true)) super.seekToNextMediaItem() }
        override fun seekToPrevious() { if (!requestTransportControl(false)) super.seekToPrevious() }
        override fun seekToPreviousMediaItem() { if (!requestTransportControl(false)) super.seekToPreviousMediaItem() }
      }

    fun updateCatalog(value: Map<String, Any?>, context: Context? = null) {
      catalog = value
      try {
        JSONObject(value).toString().also { serialized ->
          val storageContext = context?.applicationContext ?: appContext
          storageContext?.getSharedPreferences(CATALOG_PREFERENCES, Context.MODE_PRIVATE)
            ?.edit()?.putString(CATALOG_KEY, serialized)?.apply()
        }
      } catch (_: Exception) {
        // Keep the in-memory catalog available if a future metadata field is not JSON-compatible.
      }
      activeSession?.let { session ->
        session.notifyChildrenChanged(ROOT_ID, 4, null)
        session.notifyChildrenChanged(LIKED_ID, trackList("likedTracks").size, null)
        session.notifyChildrenChanged(RECENT_ID, trackList("recentTracks").size, null)
        session.notifyChildrenChanged(LOCAL_ID, trackList("localTracks").size, null)
        session.notifyChildrenChanged(PLAYLISTS_ID, playlistList().size, null)
        playlistList().forEach { playlist ->
          val id = playlist["id"] as? String ?: return@forEach
          session.notifyChildrenChanged("playlist:$id", (playlist["tracks"] as? List<*>)?.size ?: 0, null)
        }
      }
    }

    private fun restoreCatalog(context: Context) {
      val serialized = context.getSharedPreferences(CATALOG_PREFERENCES, Context.MODE_PRIVATE)
        .getString(CATALOG_KEY, null) ?: return
      catalog = try {
        jsonValue(JSONObject(serialized)) as? Map<String, Any?> ?: emptyMap()
      } catch (_: Exception) {
        emptyMap()
      }
    }

    private fun jsonValue(value: Any?): Any? = when (value) {
      JSONObject.NULL -> null
      is JSONObject -> value.keys().asSequence().associateWith { key -> jsonValue(value.opt(key)) }
      is JSONArray -> (0 until value.length()).map { index -> jsonValue(value.opt(index)) }
      else -> value
    }

    fun setTrackRequestListener(listener: ((String) -> Unit)?) {
      trackRequestListener = listener
    }

    fun completeTrackRequest(trackId: String, mediaItem: MediaItem): Boolean {
      val pending = pendingTrackRequests.remove(trackId) ?: return false
      requestHandler.removeCallbacks(pending.timeout)
      return pending.future.set(mutableListOf(mediaItem))
    }

    private fun trackList(key: String): List<Map<String, Any?>> =
      (catalog[key] as? List<*>)?.mapNotNull { it as? Map<String, Any?> }.orEmpty()

    private fun playlistList(): List<Map<String, Any?>> =
      (catalog["playlists"] as? List<*>)?.mapNotNull { it as? Map<String, Any?> }.orEmpty()

    private fun trackItem(track: Map<String, Any?>): MediaItem? {
      val id = track["id"] as? String ?: return null
      if (id.isBlank()) return null
      val metadata = MediaMetadata.Builder()
        .setTitle(track["title"] as? String ?: "Unknown track")
        .setArtist(track["artist"] as? String ?: "Unknown artist")
        .apply {
          (track["artwork"] as? String)?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
            ?.let { setArtworkUri(Uri.parse(it)) }
        }
        .setIsBrowsable(false)
        .setIsPlayable(true)
        .build()
      return MediaItem.Builder().setMediaId("track:$id").setMediaMetadata(metadata).build()
    }

    private fun categoryItem(id: String, title: String): MediaItem =
      MediaItem.Builder().setMediaId(id).setMediaMetadata(
        MediaMetadata.Builder().setTitle(title).setIsBrowsable(true).setIsPlayable(false).build()
      ).build()
  }

  private class LibraryCallback : MediaLibrarySession.Callback {
    override fun onGetLibraryRoot(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      params: LibraryParams?
    ): ListenableFuture<LibraryResult<MediaItem>> {
      val root = MediaItem.Builder()
        .setMediaId(ROOT_ID)
        .setMediaMetadata(
          MediaMetadata.Builder()
            .setTitle("LumaMusic")
            .setIsBrowsable(true)
            .setIsPlayable(false)
            .build()
        )
        .build()
      return Futures.immediateFuture(LibraryResult.ofItem(root, params))
    }

    override fun onGetChildren(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      parentId: String,
      page: Int,
      pageSize: Int,
      params: LibraryParams?
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
      val children = when (parentId) {
        ROOT_ID -> listOf(
          categoryItem(LIKED_ID, "Liked Songs"),
          categoryItem(RECENT_ID, "Recently Played"),
          categoryItem(LOCAL_ID, "On this device"),
          categoryItem(PLAYLISTS_ID, "Playlists")
        )
        LIKED_ID -> trackList("likedTracks").mapNotNull { trackItem(it) }
        RECENT_ID -> trackList("recentTracks").mapNotNull { trackItem(it) }
        LOCAL_ID -> trackList("localTracks").mapNotNull { trackItem(it) }
        PLAYLISTS_ID -> playlistList().mapNotNull { playlist ->
          val id = playlist["id"] as? String ?: return@mapNotNull null
          MediaItem.Builder().setMediaId("playlist:$id").setMediaMetadata(
            MediaMetadata.Builder()
              .setTitle(playlist["name"] as? String ?: "Playlist")
              .setIsBrowsable(true)
              .setIsPlayable(false)
              .apply {
                (playlist["coverUri"] as? String)?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
                  ?.let { setArtworkUri(Uri.parse(it)) }
              }
              .build()
          ).build()
        }
        else -> if (parentId.startsWith("playlist:")) {
          val playlistId = parentId.removePrefix("playlist:")
          playlistList().firstOrNull { it["id"] == playlistId }
            ?.get("tracks").let { tracks ->
              (tracks as? List<*>)?.mapNotNull { (it as? Map<String, Any?>)?.let { trackItem(it) } }.orEmpty()
            }
        } else emptyList()
      }
      val start = (page.coerceAtLeast(0).toLong() * pageSize.coerceAtLeast(0).toLong())
        .coerceAtMost(children.size.toLong()).toInt()
      val end = (start.toLong() + pageSize.coerceAtLeast(0).toLong())
        .coerceAtMost(children.size.toLong()).toInt()
      val pageItems = ImmutableList.copyOf(children.subList(start, end))
      return Futures.immediateFuture(LibraryResult.ofItemList(pageItems, params))
    }

    override fun onAddMediaItems(
      mediaSession: MediaSession,
      controller: MediaSession.ControllerInfo,
      mediaItems: MutableList<MediaItem>
    ): ListenableFuture<MutableList<MediaItem>> {
      val requested = mediaItems.firstOrNull()
        ?: return Futures.immediateFuture(mediaItems)
      val trackId = requested.mediaId.removePrefix("track:")
      if (trackId.isBlank() || trackId == requested.mediaId) {
        return Futures.immediateFailedFuture(IllegalArgumentException("Unknown LumaMusic media item."))
      }

      val listener = trackRequestListener
      if (listener == null) {
        val localTrack = (trackList("localTracks") + trackList("likedTracks") + trackList("recentTracks") +
          playlistList().flatMap { (it["tracks"] as? List<*>)?.mapNotNull { item -> item as? Map<String, Any?> }.orEmpty() })
          .firstOrNull { it["id"] == trackId && it["source"] == "local" }
        val localUri = localTrack?.get("localUri") as? String
        if (localTrack != null && !localUri.isNullOrBlank()) {
          val playableItem = MediaItem.Builder().setMediaId(trackId).setUri(Uri.parse(localUri)).setMediaMetadata(
            MediaMetadata.Builder()
              .setTitle(localTrack["title"] as? String ?: "Unknown track")
              .setArtist(localTrack["artist"] as? String ?: "On this device")
              .setIsBrowsable(false)
              .setIsPlayable(true)
              .build()
          ).build()
          return Futures.immediateFuture(mutableListOf(playableItem))
        }
        return Futures.immediateFailedFuture(IllegalStateException("Open LumaMusic on your phone once to start streaming music in Android Auto."))
      }

      pendingTrackRequests.remove(trackId)?.let { previous ->
        requestHandler.removeCallbacks(previous.timeout)
        previous.future.cancel(false)
      }
      val future = SettableFuture.create<MutableList<MediaItem>>()
      val timeout = Runnable {
        val pending = pendingTrackRequests[trackId]
        if (pending != null && pending.future === future && pendingTrackRequests.remove(trackId, pending)) {
          future.setException(IllegalStateException("LumaMusic could not resolve this track in time."))
        }
      }
      val pendingRequest = PendingTrackRequest(future, timeout)
      pendingTrackRequests[trackId] = pendingRequest
      requestHandler.postDelayed(timeout, 45_000L)

      // Media-library callbacks may arrive off the UI thread. Dispatch the
      // React Native event on the main looper and ignore requests already
      // completed, replaced, or cancelled before the event is delivered.
      requestHandler.post {
        if (pendingTrackRequests[trackId] !== pendingRequest) return@post
        try {
          listener.invoke(trackId)
        } catch (error: Exception) {
          if (pendingTrackRequests.remove(trackId, pendingRequest)) {
            requestHandler.removeCallbacks(timeout)
            future.setException(
              IllegalStateException("LumaMusic could not request this track from the app.", error)
            )
          }
        }
      }
      @Suppress("UNCHECKED_CAST")
      return future
    }

    companion object {
      private const val ROOT_ID = "lumamusic_root"
    }
  }
}
