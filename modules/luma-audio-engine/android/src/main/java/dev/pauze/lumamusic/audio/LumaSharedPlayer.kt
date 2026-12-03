package dev.pauze.lumamusic.audio

import android.content.Context
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer

/** Process-wide ExoPlayer shared by the app module and Android Auto service. */
@UnstableApi
internal object LumaSharedPlayer {
  @Volatile private var sharedPlayer: ExoPlayer? = null
  @Volatile private var sharedProcessor: LumaPcmAudioProcessor? = null
  private var serviceAttached = false
  private var moduleAttached = false

  @Synchronized
  fun attachService(context: Context): ExoPlayer {
    serviceAttached = true
    return getOrCreateLocked(context)
  }

  @Synchronized
  fun attachModule(context: Context): ExoPlayer {
    moduleAttached = true
    return getOrCreateLocked(context)
  }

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

  fun processor(): LumaPcmAudioProcessor =
    sharedProcessor ?: throw IllegalStateException("Shared audio processor is not initialized.")

  @Synchronized
  fun replace(player: ExoPlayer, processor: LumaPcmAudioProcessor) {
    sharedPlayer = player
    sharedProcessor = processor
  }

  @Synchronized
  fun detachService() {
    serviceAttached = false
    releaseIfUnused()
  }

  @Synchronized
  fun detachModule() {
    moduleAttached = false
    releaseIfUnused()
  }

  private fun releaseIfUnused() {
    if (serviceAttached || moduleAttached) return
    sharedPlayer?.release()
    sharedPlayer = null
    sharedProcessor = null
  }
}
