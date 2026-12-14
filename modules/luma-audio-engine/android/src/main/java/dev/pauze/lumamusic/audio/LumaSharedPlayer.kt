package dev.pauze.lumamusic.audio

import android.content.Context
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer

/**
 * Process-wide ExoPlayer shared by the app module and Android Auto service.
 *
 * Both owners hold an explicit reference. The player is released only after
 * the last owner detaches, so service teardown cannot invalidate a live module
 * (and module teardown cannot interrupt an active media session).
 */
@UnstableApi
internal object LumaSharedPlayer {
  @Volatile private var sharedPlayer: ExoPlayer? = null
  @Volatile private var sharedProcessor: LumaPcmAudioProcessor? = null
  private var moduleReferences = 0
  private var serviceReferences = 0

  @Synchronized
  private fun getOrCreateLocked(context: Context): ExoPlayer {
    sharedPlayer?.let { return it }
    val appContext = context.applicationContext
    val processor = LumaPcmAudioProcessor()
    val created = ExoPlayer.Builder(appContext, LumaRenderersFactory(appContext, processor))
      .setLooper(Looper.getMainLooper())
      .build()
      .apply {
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build(),
          true
        )
      }
    sharedProcessor = processor
    sharedPlayer = created
    return created
  }

  @Synchronized
  fun attachModule(context: Context): ExoPlayer {
    val player = getOrCreateLocked(context)
    moduleReferences++
    return player
  }

  @Synchronized
  fun detachModule() {
    if (moduleReferences > 0) moduleReferences--
    releaseIfUnowned()
  }

  @Synchronized
  fun attachService(context: Context): ExoPlayer {
    val player = getOrCreateLocked(context)
    serviceReferences++
    return player
  }

  @Synchronized
  fun detachService() {
    if (serviceReferences > 0) serviceReferences--
    releaseIfUnowned()
  }

  @Synchronized
  fun processor(): LumaPcmAudioProcessor =
    sharedProcessor ?: throw IllegalStateException("Shared audio processor is not initialized.")

  @Synchronized
  fun replace(player: ExoPlayer, processor: LumaPcmAudioProcessor) {
    sharedPlayer = player
    sharedProcessor = processor
  }

  private fun releaseIfUnowned() {
    if (moduleReferences != 0 || serviceReferences != 0) return
    val playerToRelease = sharedPlayer
    sharedPlayer = null
    sharedProcessor = null
    playerToRelease?.release()
  }
}
