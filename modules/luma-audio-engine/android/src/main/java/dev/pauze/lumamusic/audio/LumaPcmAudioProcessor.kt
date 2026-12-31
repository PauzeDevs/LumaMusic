package dev.pauze.lumamusic.audio

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import dev.pauze.lumamusic.audio.dsp.PauzeAudioDsp
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/**
 * Media3 decoded-PCM processor. It accepts PCM16 and PCM float and preserves
 * the input format. The DSP is applied after decoding and before AudioTrack.
 */
@androidx.media3.common.util.UnstableApi
class LumaPcmAudioProcessor : BaseAudioProcessor() {
  @Volatile private var dsp: PauzeAudioDsp? = null
  private var scratch = FloatArray(0)
  private var equalizerEnabled = false
  private var bandDb = floatArrayOf(0f, 0f, 0f, 0f, 0f)
  private var preampDb = 0f
  private var limiterEnabled = false
  private var reverbPreset = "off"
  private var spatialBalance = 0f
  private var spatialAudioEnabled = false
  private var encoding = C.ENCODING_INVALID
  private var decodedSampleRate = 0
  private var decodedChannelCount = 0
  private var bpmDetector: LumaBpmDetector? = null
  // A DSP fault must never take down the Media3 audio renderer. Once a fault
  // occurs, keep this processor in bit-transparent bypass until the next format
  // configuration, while transport continues uninterrupted.
  private var dspFaulted = false

  @Synchronized
  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT &&
      inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT
    ) {
      throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
    }
    encoding = inputAudioFormat.encoding
    decodedSampleRate = inputAudioFormat.sampleRate
    decodedChannelCount = inputAudioFormat.channelCount
    // Unsupported channel layouts should bypass the optional DSP instead of
    // throwing from renderer configuration and taking down playback.
    val canProcess = inputAudioFormat.sampleRate > 0 && inputAudioFormat.channelCount in 1..8
    bpmDetector = if (canProcess) LumaBpmDetector(inputAudioFormat.sampleRate) else null
    dsp = if (canProcess) {
      try {
        PauzeAudioDsp(inputAudioFormat.sampleRate, inputAudioFormat.channelCount).also {
          it.configureEqualizer(equalizerEnabled, bandDb, preampDb)
          it.setLimiterEnabled(limiterEnabled)
          it.setAudioEffects(reverbPreset, spatialBalance, spatialAudioEnabled)
        }
      } catch (error: RuntimeException) {
        Log.w(TAG, "DSP initialization failed; using transparent PCM bypass.", error)
        null
      }
    } else null
    dspFaulted = dsp == null
    return inputAudioFormat
  }

  @Synchronized
  fun setAudioLab(enabled: Boolean, gainsDb: FloatArray, preamp: Float, limiter: Boolean, reverb: String, balance: Float, spatialAudio: Boolean = false) {
    // Never throw across the bridge for a malformed slider update: clamp /
    // pad to a safe config instead (crash reports while dragging DSP).
    val safeGains = FloatArray(5) { index ->
      val value = gainsDb.getOrElse(index) { 0f }
      if (value.isFinite()) value.coerceIn(-12f, 12f) else 0f
    }
    equalizerEnabled = enabled
    bandDb = safeGains
    preampDb = if (preamp.isFinite()) preamp.coerceIn(-12f, 6f) else 0f
    limiterEnabled = limiter
    reverbPreset = if (reverb in setOf("off", "room", "studio", "hall")) reverb else "off"
    spatialBalance = if (balance.isFinite()) balance.coerceIn(-1f, 1f) else 0f
    spatialAudioEnabled = spatialAudio
    try {
      dsp?.configureEqualizer(equalizerEnabled, bandDb, preampDb)
      dsp?.setLimiterEnabled(limiterEnabled)
      dsp?.setAudioEffects(reverbPreset, spatialBalance, spatialAudioEnabled)
    } catch (error: RuntimeException) {
      dspFaulted = true
      Log.w(TAG, "DSP configure failed; continuing with unprocessed PCM.", error)
    }
  }

  @Synchronized
  fun getEstimatedBpm(): Int? = bpmDetector?.bpm

  @Synchronized
  fun getDecodedAudioFormat(): Map<String, Any?>? {
    if (decodedSampleRate <= 0 || decodedChannelCount <= 0) return null
    val isFloat = encoding == C.ENCODING_PCM_FLOAT
    return mapOf(
      "sampleRateHz" to decodedSampleRate,
      "channelCount" to decodedChannelCount,
      "pcmEncoding" to if (isFloat) "PCM_FLOAT" else "PCM_16BIT",
      "bitDepth" to if (isFloat) 32 else 16
    )
  }

  // queueInput runs on Media3's audio render thread while setAudioLab /
  // onConfigure arrive from the bridge/main thread and onFlush / onReset can
  // race a block in flight. All of them touch dsp / scratch / encoding, and
  // onReset nulls the DSP and reallocates scratch — without one shared lock
  // that could happen mid-block. Synchronizing the three lifecycle entry
  // points with the already-synchronized configure paths makes each block
  // atomic; the lock is held only for one PCM block.
  @Synchronized
  override fun queueInput(inputBuffer: ByteBuffer) {
    val bytes = inputBuffer.remaining()
    if (bytes == 0) return
    val bytesPerSample = if (encoding == C.ENCODING_PCM_FLOAT) 4 else 2
    val sampleCount = bytes / bytesPerSample
    val channels = inputAudioFormat.channelCount
    if (channels <= 0 || bytes % bytesPerSample != 0 || sampleCount <= 0 || sampleCount % channels != 0) {
      // A malformed or unexpected PCM block must not throw on Media3's audio
      // render thread. Preserve the original bytes and disable DSP for this format.
      dspFaulted = true
      val passthrough = replaceOutputBuffer(bytes)
      passthrough.put(inputBuffer)
      passthrough.flip()
      return
    }

    if (scratch.size < sampleCount) scratch = FloatArray(sampleCount)
    val source = inputBuffer.duplicate().order(ByteOrder.nativeOrder())
    val start = source.position()
    for (index in 0 until sampleCount) {
      scratch[index] = if (encoding == C.ENCODING_PCM_FLOAT) {
        source.getFloat()
      } else {
        source.getShort() / 32768f
      }
    }

    try {
      bpmDetector?.accept(scratch, sampleCount, channels)
    } catch (error: RuntimeException) {
      // BPM estimation is optional analytics and must never interrupt decoding.
      bpmDetector = null
      Log.w(TAG, "BPM analysis failed; continuing audio playback.", error)
    }

    val output = replaceOutputBuffer(bytes).order(ByteOrder.nativeOrder())
    val processor = dsp
    var bypass = dspFaulted || processor == null
    if (!bypass) {
      try {
        bypass = processor!!.isBypassed()
      } catch (error: RuntimeException) {
        dspFaulted = true
        bypass = true
        Log.w(TAG, "DSP state check failed; continuing with unprocessed PCM.", error)
      }
    }

    if (bypass) {
      // Preserve the decoder's original bytes when effects are disabled or
      // the DSP has faulted. Never let a processing failure stop playback.
      source.position(start)
      output.put(source)
    } else {
      try {
        processor!!.process(scratch, sampleCount)
        for (index in 0 until sampleCount) {
          val value = scratch[index]
          if (encoding == C.ENCODING_PCM_FLOAT) {
            output.putFloat(value)
          } else {
            val pcm = (value.coerceIn(-1f, 1f) * 32768f).roundToInt().coerceIn(-32768, 32767)
            output.putShort(pcm.toShort())
          }
        }
      } catch (error: Throwable) {
        // The input buffer is still intact: restore its position and copy the
        // original decoded PCM rather than propagating an exception into ExoPlayer.
        dspFaulted = true
        source.position(start)
        output.clear()
        output.put(source)
        Log.w(TAG, "DSP processing failed; switched to transparent PCM bypass.", error)
      }
    }
    output.flip()
    inputBuffer.position(start + bytes)
  }

  @Synchronized
  override fun onFlush() {
    try { dsp?.reset() } catch (error: RuntimeException) { dspFaulted = true }
    try { bpmDetector?.reset() } catch (error: RuntimeException) { bpmDetector = null }
  }

  @Synchronized
  override fun onReset() {
    dsp = null
    scratch = FloatArray(0)
    encoding = C.ENCODING_INVALID
    decodedSampleRate = 0
    decodedChannelCount = 0
    bpmDetector = null
  }

  private companion object {
    const val TAG = "LumaPcmAudioProcessor"
  }
}
