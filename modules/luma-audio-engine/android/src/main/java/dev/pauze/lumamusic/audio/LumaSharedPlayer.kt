package dev.pauze.lumamusic.audio

import android.content.Context
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer

/** Process-wide ExoPlayer shared by the app module and Android Auto service. */
@UnstableApi
internal object LumaSharedPlayer {
  @Volatile private var sharedPlayer: ExoPlayer? = null
  @Volatile private var sharedProcessor: LumaPcmAudioProcessor? = null
  private var serviceAttached = false
  private var moduleAttached = false

  /**
   * Fast-start buffering: begin playback after ~1s buffered (default 2.5s),
   * resume after rebuffer at 2s (default 5s), and keep a 15s minimum
   * buffer instead of the 50s default so startup/seek/next-track loads
   * don't wait to fill a huge buffer first. Max stays 50s for stability
   * on slow networks once playing.
   */
  fun fastStartLoadControl(): DefaultLoadControl =
    DefaultLoadControl.Builder()
      .setBufferDurationsMs(15_000, 50_000, 1_000, 2_000)
      .setPrioritizeTimeOverSizeThresholds(true)
      .build()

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
    // Android Auto can create this player without the JS module ever
    // loading; crash capture must exist in that process too.
    LumaCrashLog.install(appContext)
    val processor = LumaPcmAudioProcessor()
    val created = ExoPlayer.Builder(appContext, LumaRenderersFactory(appContext, processor))
      .setLoadControl(fastStartLoadControl())
      .setLooper(Looper.getMainLooper())
      .build()
      .apply {
        setWakeMode(C.WAKE_MODE_NETWORK)
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build(),
          true
        )
        // Headphone unplug / Bluetooth disconnect must pause instead of
        // blasting the speaker. ExoPlayer defaults this to false; JS
        // reconciles playback intent from the resulting playWhenReady
        // flip so opening the app does not resurrect the track.
        setHandleAudioBecomingNoisy(true)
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
