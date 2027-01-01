package dev.pauze.lumamusic.audio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONArray
import org.json.JSONObject

/** Exposes the app's shared ExoPlayer and local library through Android Auto. */
@UnstableApi
class LumaMediaLibraryService : MediaLibraryService() {
  private var librarySession: MediaLibrarySession? = null
  private var foregroundPromoted = false

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Crash fix (stack-proven 2026-12-31): the module starts this service
    // with startForegroundService(), which arms a ~5s system deadline to
    // call startForeground() or Android throws
    // ForegroundServiceDidNotStartInTimeException and kills the app.
    // Media3's MediaSessionService only foregrounds lazily, when its
    // DefaultMediaNotificationProvider decides to post the media
    // notification — which does not reliably happen inside that window
    // (player buffering/paused/idle, metadata not ready yet). So promote
    // synchronously here with a placeholder notification. It uses the
    // same notification id (1001) as DefaultMediaNotificationProvider, so
    // Media3's media-style notification replaces it in the same slot
    // instead of leaving a duplicate. Promote on EVERY start command,
    // not only the first: Media3 demotes the service from foreground
    // while paused, so a later startForegroundService() re-arms the
    // deadline on a service that is no longer foreground — trusting the
    // stale foregroundPromoted flag then crashed with
    // ForegroundServiceDidNotStartInTimeException. Re-posting the
    // placeholder in the same slot is harmless; Media3's media card
    // replaces it on the next player event.
    foregroundPromoted = promoteToForeground()
    if (!foregroundPromoted) {
      // Could not foreground (e.g. permission/type rejected): stop
      // before the deadline rather than letting the system crash us.
      stopSelf(startId)
      return START_NOT_STICKY
    }
    return super.onStartCommand(intent, flags, startId)
  }

  private fun promoteToForeground(): Boolean {
    return try {
      createNotificationChannel()
      val notification = buildPlaceholderNotification()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      manager.createNotificationChannel(
        NotificationChannel(
          CHANNEL_ID,
          "LumaMusic playback",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "Keeps audio playback active while you use other apps."
          setShowBadge(false)
        }
      )
    }
  }

  private fun buildPlaceholderNotification(): Notification {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    val appIcon = applicationInfo.icon
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val contentIntent = launchIntent?.let {
      PendingIntent.getActivity(
        this,
        0,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }
    return builder
      .setSmallIcon(if (appIcon != 0) appIcon else android.R.drawable.ic_media_play)
      .setContentTitle("LumaMusic")
      .setContentText("Audio is playing")
      .setCategory(Notification.CATEGORY_TRANSPORT)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .apply { if (contentIntent != null) setContentIntent(contentIntent) }
      .build()
  }

  override fun onCreate() {
    super.onCreate()
    setApplicationContext(applicationContext)
    restoreCatalog(applicationContext)
    val sharedPlayer = LumaSharedPlayer.attachService(applicationContext)
    // Explicit transport layout: some OEM media cards (quick-settings /
    // notification) only render controls that arrive as the session's
    // custom layout, and showed artwork/title with no prev/play/next.
    val transportLayout = ImmutableList.of(
      CommandButton.Builder(CommandButton.ICON_PREVIOUS)
        .setPlayerCommand(androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS)
        .setDisplayName("Previous")
        .build(),
      CommandButton.Builder(CommandButton.ICON_PLAY)
        .setPlayerCommand(androidx.media3.common.Player.COMMAND_PLAY_PAUSE)
        .setDisplayName("Play or pause")
        .build(),
      CommandButton.Builder(CommandButton.ICON_NEXT)
        .setPlayerCommand(androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT)
        .setDisplayName("Next")
        .build()
    )
    librarySession = MediaLibrarySession.Builder(this, sessionPlayer(sharedPlayer), LibraryCallback())
      .setCustomLayout(transportLayout)
      .apply {
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
          setSessionActivity(
            PendingIntent.getActivity(
              this@LumaMediaLibraryService, 1, launch,
              PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
          )
        }
      }
      .build()
    // Register the session with MediaSessionService. Without addSession()
    // Media3's DefaultMediaNotificationProvider never observes the player,
    // so the placeholder "Audio is playing" notification (id 1001) was
    // never replaced by the media-style card and no prev/play/next media
    // controls showed during normal in-app playback (nothing binds to this
    // service outside Android Auto).
    librarySession?.let { addSession(it) }
    activeSession = librarySession
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? =
    librarySession

  override fun onTaskRemoved(rootIntent: Intent?) {
    super.onTaskRemoved(rootIntent)
    // Swipe-from-recents while paused: stop the service so the media
    // card does not linger and onDestroy clears the module's
    // foreground-started flag (next play restarts the service instead of
    // assuming a card that no longer exists). Playing playback keeps
    // its foreground service.
    val player = librarySession?.player
    if (player == null || !player.playWhenReady) stopSelf()
  }

  override fun onDestroy() {
    foregroundPromoted = false
    serviceDestroyedListener?.invoke()
    librarySession?.let { removeSession(it) }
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
    // Must match androidx.media3.session.DefaultMediaNotificationProvider's
    // default notification id so Media3 replaces our placeholder.
    private const val NOTIFICATION_ID = 1001
    private const val CHANNEL_ID = "lumamusic-playback"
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
    @Volatile private var transportControlListener: ((Map<String, Any?>) -> Unit)? = null
    @Volatile private var serviceDestroyedListener: (() -> Unit)? = null

    fun setTransportControlListener(listener: ((Map<String, Any?>) -> Unit)?) {
      transportControlListener = listener
    }

    fun setServiceDestroyedListener(listener: (() -> Unit)?) {
      serviceDestroyedListener = listener
    }

    private fun requestTransportControl(event: Map<String, Any?>): Boolean {
      val listener = transportControlListener ?: return false
      listener.invoke(event)
      return true
    }

    fun updatePlayer(player: androidx.media3.common.Player) {
      activeSession?.setPlayer(sessionPlayer(player))
    }

    fun setApplicationContext(context: Context) {
      appContext = context.applicationContext
    }

    /**
     * Session transport routes through JS, never the raw ExoPlayer.
     * Play/pause used to bypass JS, so playbackIntent never updated:
     * pausing from the lock screen/media card/headset was resurrected
     * when the app opened, and card Play after an in-app pause stopped
     * dead at track end. Seek bypassed crossfade cancellation, stop left
     * a stopped player in-app Play could not revive, and repeat/shuffle
     * mutated the deck instead of the store the UI reads. Every command
     * falls back to the delegate only when no JS listener is registered
     * (e.g. Android Auto bound the service before the app runtime), so
     * transport still works then; JS additionally reconciles intent from
     * playWhenReady for any pause that still bypasses it (becoming-noisy).
     */
    private fun sessionPlayer(delegate: androidx.media3.common.Player): androidx.media3.common.Player =
      object : ForwardingPlayer(delegate) {
        override fun isCommandAvailable(command: Int): Boolean = when (command) {
          androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT,
          androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
          androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS,
          androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> true
          // Repeat/shuffle live in the JS store, not the deck: do not
          // offer them on the media card (the setters below still route
          // to JS if a controller calls them anyway).
          androidx.media3.common.Player.COMMAND_SET_REPEAT_MODE,
          androidx.media3.common.Player.COMMAND_SET_SHUFFLE_MODE -> false
          else -> super.isCommandAvailable(command)
        }

        override fun getAvailableCommands(): androidx.media3.common.Player.Commands =
          super.getAvailableCommands().buildUpon()
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT)
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS)
            .add(androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
            .remove(androidx.media3.common.Player.COMMAND_SET_REPEAT_MODE)
            .remove(androidx.media3.common.Player.COMMAND_SET_SHUFFLE_MODE)
            .build()

        override fun hasNextMediaItem(): Boolean = transportControlListener != null || super.hasNextMediaItem()
        override fun hasPreviousMediaItem(): Boolean = transportControlListener != null || super.hasPreviousMediaItem()

        override fun play() {
          if (!requestTransportControl(mapOf("action" to "play"))) super.play()
        }

        override fun pause() {
          if (!requestTransportControl(mapOf("action" to "pause"))) super.pause()
        }

        override fun setPlayWhenReady(playWhenReady: Boolean) {
          // Media3 may dispatch COMMAND_PLAY_PAUSE through here instead
          // of play()/pause(); route it the same way.
          val action = if (playWhenReady) "play" else "pause"
          if (!requestTransportControl(mapOf("action" to action))) {
            super.setPlayWhenReady(playWhenReady)
          }
        }

        override fun stop() {
          // JS turns stop into a revivable pause; with no JS listener,
          // pause the delegate instead of stopping it, for the same reason.
          if (!requestTransportControl(mapOf("action" to "stop"))) super.pause()
        }

        override fun seekTo(positionMs: Long) {
          val event = mapOf<String, Any?>(
            "action" to "seek",
            "positionSeconds" to positionMs.coerceAtLeast(0L) / 1000.0
          )
          if (!requestTransportControl(event)) super.seekTo(positionMs)
        }

        override fun seekTo(mediaItemIndex: Int, positionMs: Long) {
          // Single-item queue: the index is meaningless, route the position.
          val event = mapOf<String, Any?>(
            "action" to "seek",
            "positionSeconds" to positionMs.coerceAtLeast(0L) / 1000.0
          )
          if (!requestTransportControl(event)) super.seekTo(mediaItemIndex, positionMs)
        }

        override fun seekBack() {
          val targetMs = (currentPosition - seekBackIncrement).coerceAtLeast(0L)
          val event = mapOf<String, Any?>(
            "action" to "seek",
            "positionSeconds" to targetMs / 1000.0
          )
          if (!requestTransportControl(event)) super.seekBack()
        }

        override fun seekForward() {
          val targetMs = currentPosition + seekForwardIncrement
          val event = mapOf<String, Any?>(
            "action" to "seek",
            "positionSeconds" to targetMs / 1000.0
          )
          if (!requestTransportControl(event)) super.seekForward()
        }

        override fun seekToNext() {
          if (!requestTransportControl(mapOf("action" to "next"))) super.seekToNext()
        }
        override fun seekToNextMediaItem() {
          if (!requestTransportControl(mapOf("action" to "next"))) super.seekToNextMediaItem()
        }
        override fun seekToPrevious() {
          if (!requestTransportControl(mapOf("action" to "previous"))) super.seekToPrevious()
        }
        override fun seekToPreviousMediaItem() {
          if (!requestTransportControl(mapOf("action" to "previous"))) super.seekToPreviousMediaItem()
        }

        override fun setRepeatMode(repeatMode: Int) {
          val mode = when (repeatMode) {
            androidx.media3.common.Player.REPEAT_MODE_ONE -> "one"
            androidx.media3.common.Player.REPEAT_MODE_ALL -> "all"
            else -> "off"
          }
          val event = mapOf<String, Any?>("action" to "repeat", "repeatMode" to mode)
          if (!requestTransportControl(event)) super.setRepeatMode(repeatMode)
        }

        override fun setShuffleModeEnabled(shuffleModeEnabled: Boolean) {
          val event = mapOf<String, Any?>(
            "action" to "shuffle",
            "shuffleEnabled" to shuffleModeEnabled
          )
          if (!requestTransportControl(event)) super.setShuffleModeEnabled(shuffleModeEnabled)
        }
      }

    // Catalog serialization/persistence runs on a single background thread:
    // a whole-library JSONObject build + SharedPreferences write on the
    // main thread ~750ms after every track start was visible jank. The
    // generation counter drops stale syncs, the serialized-form hash skips
    // unchanged catalogs, and only the (cheap) notify calls return to main.
    private val catalogExecutor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "luma-catalog-sync").apply { isDaemon = true }
    }
    private val catalogGeneration = AtomicLong(0)
    @Volatile private var lastCatalogHash: Int? = null

    fun updateCatalog(value: Map<String, Any?>, context: Context? = null) {
      val generation = catalogGeneration.incrementAndGet()
      catalog = value
      val storageContext = context?.applicationContext ?: appContext
      catalogExecutor.execute {
        // A newer sync superseded this one before it ran; it owns the
        // persist + notify, so this stale snapshot must not overwrite it.
        if (generation != catalogGeneration.get()) return@execute
        var serialized: String? = null
        try {
          serialized = JSONObject(value).toString()
        } catch (_: Exception) {
          // Keep the in-memory catalog available if a future metadata field is not JSON-compatible.
        }
        val hash = serialized?.hashCode()
        if (hash != null && hash == lastCatalogHash) return@execute
        if (serialized != null) {
          lastCatalogHash = hash
          try {
            storageContext?.getSharedPreferences(CATALOG_PREFERENCES, Context.MODE_PRIVATE)
              ?.edit()?.putString(CATALOG_KEY, serialized)?.apply()
          } catch (_: Exception) {
            // In-memory catalog above is still correct for this session.
          }
        }
        if (generation != catalogGeneration.get()) return@execute
        requestHandler.post {
          if (generation != catalogGeneration.get()) return@post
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
      }
    }

    /**
     * Clear-local-data: drop the in-memory catalog AND its persisted copy
     * synchronously (commit, not apply), so Android Auto cannot resurrect
     * liked/recent/local tracks after the user cleared their data — even
     * if the process dies before the next debounced catalog sync.
     */
    fun clearCatalog(context: Context? = null) {
      catalog = emptyMap()
      val storageContext = context?.applicationContext ?: appContext
      storageContext?.getSharedPreferences(CATALOG_PREFERENCES, Context.MODE_PRIVATE)
        ?.edit()?.remove(CATALOG_KEY)?.commit()
      activeSession?.let { session ->
        session.notifyChildrenChanged(ROOT_ID, 4, null)
        session.notifyChildrenChanged(LIKED_ID, 0, null)
        session.notifyChildrenChanged(RECENT_ID, 0, null)
        session.notifyChildrenChanged(LOCAL_ID, 0, null)
        session.notifyChildrenChanged(PLAYLISTS_ID, 0, null)
      }
    }

    private fun restoreCatalog(context: Context) {
      val serialized = context.getSharedPreferences(CATALOG_PREFERENCES, Context.MODE_PRIVATE)
        .getString(CATALOG_KEY, null) ?: return
      lastCatalogHash = serialized.hashCode()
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

    /** Fail a pending Android Auto request now (resolve failure / unknown
     * track) instead of leaving the car UI hanging until the timeout. */
    fun failTrackRequest(trackId: String, message: String): Boolean {
      val pending = pendingTrackRequests.remove(trackId) ?: return false
      requestHandler.removeCallbacks(pending.timeout)
      return pending.future.setException(IllegalStateException(message))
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
      // Backstop only: JS fails the request on every non-success path and
      // stream resolution itself is deadline-bounded (25s).
      requestHandler.postDelayed(timeout, 30_000L)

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
