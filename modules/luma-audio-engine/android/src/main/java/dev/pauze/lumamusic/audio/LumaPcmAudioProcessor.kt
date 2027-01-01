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
 * Media3 decoded-PCM processor. It accepts PCM 8/16/24/32-bit and PCM float
 * and preserves the input format. Rejecting 24/32-bit (hi-res FLAC decoded
 * by some extractors) with UnhandledAudioFormatException failed playback
 * outright instead of just bypassing the optional DSP. The DSP is applied
 * after decoding and before AudioTrack.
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
  @Volatile private var encoding = C.ENCODING_INVALID
  @Volatile private var decodedSampleRate = 0
  @Volatile private var decodedChannelCount = 0
  @Volatile private var bpmDetector: LumaBpmDetector? = null
  // A DSP fault must never take down the Media3 audio renderer. Once a fault
  // occurs, keep this processor in bit-transparent bypass until the next format
  // configuration, while transport continues uninterrupted.
  private var dspFaulted = false

  @Synchronized
  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    if (bytesPerSampleFor(inputAudioFormat.encoding) == 0) {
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

  // Not @Synchronized: state emission polls these from the main thread every
  // 250ms and must never block behind a PCM block holding the audio lock.
  // The fields are volatile and the BPM estimate uses an immutable snapshot.
  fun getEstimatedBpm(): Int? = bpmDetector?.bpm

  fun getEstimatedEnergy(): Double? = bpmDetector?.energy

  fun getDecodedAudioFormat(): Map<String, Any?>? {
    val sampleRate = decodedSampleRate
    val channels = decodedChannelCount
    if (sampleRate <= 0 || channels <= 0) return null
    val currentEncoding = encoding
    return mapOf(
      "sampleRateHz" to sampleRate,
      "channelCount" to channels,
      "pcmEncoding" to when (currentEncoding) {
        C.ENCODING_PCM_FLOAT -> "PCM_FLOAT"
        C.ENCODING_PCM_32BIT -> "PCM_32BIT"
        C.ENCODING_PCM_24BIT -> "PCM_24BIT"
        C.ENCODING_PCM_8BIT -> "PCM_8BIT"
        else -> "PCM_16BIT"
      },
      "bitDepth" to bytesPerSampleFor(currentEncoding) * 8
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
    val bytesPerSample = bytesPerSampleFor(encoding)
    val channels = inputAudioFormat.channelCount
    val sampleCount = if (bytesPerSample > 0) bytes / bytesPerSample else 0
    if (bytesPerSample == 0 || channels <= 0 || bytes % bytesPerSample != 0 ||
      sampleCount <= 0 || sampleCount % channels != 0
    ) {
      // A malformed or unexpected PCM block must not throw on Media3's audio
      // render thread. Preserve the original bytes and disable DSP for this format.
      dspFaulted = true
      val passthrough = replaceOutputBuffer(bytes)
      passthrough.put(inputBuffer)
      passthrough.flip()
      return
    }

    val source = inputBuffer.duplicate().order(ByteOrder.nativeOrder())
    val start = source.position()
    val output = replaceOutputBuffer(bytes).order(ByteOrder.nativeOrder())

    // Decide bypass BEFORE converting: with effects off (the common case)
    // the old code still converted every sample to float and ran BPM over
    // it, then copied the original bytes anyway.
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
      // BPM reads energy straight from the decoder buffer (no float
      // conversion) and stops once it has a saturated estimate.
      val detector = bpmDetector
      if (detector != null && !detector.isSaturated) {
        try {
          detector.acceptBuffer(sampleCount / channels, channels) { readSample(source) }
        } catch (error: RuntimeException) {
          bpmDetector = null
          Log.w(TAG, "BPM analysis failed; continuing audio playback.", error)
        }
      }
      source.position(start)
      output.put(source)
      output.flip()
      inputBuffer.position(start + bytes)
      return
    }

    if (scratch.size < sampleCount) scratch = FloatArray(sampleCount)
    for (index in 0 until sampleCount) {
      scratch[index] = readSample(source)
    }
    val detector = bpmDetector
    if (detector != null && !detector.isSaturated) {
      try {
        detector.accept(scratch, sampleCount, channels)
      } catch (error: RuntimeException) {
        bpmDetector = null
        Log.w(TAG, "BPM analysis failed; continuing audio playback.", error)
      }
    }
    try {
      processor!!.process(scratch, sampleCount)
      for (index in 0 until sampleCount) {
        writeSample(output, scratch[index])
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
    output.flip()
    inputBuffer.position(start + bytes)
  }

  /** One normalized sample from [source] in the configured encoding. */
  private fun readSample(source: ByteBuffer): Float = when (encoding) {
    C.ENCODING_PCM_FLOAT -> source.getFloat()
    C.ENCODING_PCM_32BIT -> source.getInt() / 2147483648f
    C.ENCODING_PCM_24BIT -> {
      val b0 = source.get().toInt() and 0xFF
      val b1 = source.get().toInt() and 0xFF
      val b2 = source.get().toInt()
      ((b2 shl 16) or (b1 shl 8) or b0) / 8388608f
    }
    C.ENCODING_PCM_8BIT -> ((source.get().toInt() and 0xFF) - 128) / 128f
    else -> source.getShort() / 32768f
  }

  private fun writeSample(output: ByteBuffer, value: Float) {
    val clamped = value.coerceIn(-1f, 1f)
    when (encoding) {
      C.ENCODING_PCM_FLOAT -> output.putFloat(value)
      C.ENCODING_PCM_32BIT -> output.putInt(
        (clamped.toDouble() * 2147483648.0).toLong().coerceIn(-2147483648L, 2147483647L).toInt()
      )
      C.ENCODING_PCM_24BIT -> {
        val pcm = (clamped * 8388608f).roundToInt().coerceIn(-8388608, 8388607)
        output.put((pcm and 0xFF).toByte())
        output.put(((pcm shr 8) and 0xFF).toByte())
        output.put(((pcm shr 16) and 0xFF).toByte())
      }
      C.ENCODING_PCM_8BIT -> output.put(
        ((clamped * 128f).roundToInt().coerceIn(-128, 127) + 128).toByte()
      )
      else -> output.putShort(
        (clamped * 32768f).roundToInt().coerceIn(-32768, 32767).toShort()
      )
    }
  }

  private fun bytesPerSampleFor(encoding: Int): Int = when (encoding) {
    C.ENCODING_PCM_8BIT -> 1
    C.ENCODING_PCM_16BIT -> 2
    C.ENCODING_PCM_24BIT -> 3
    C.ENCODING_PCM_32BIT, C.ENCODING_PCM_FLOAT -> 4
    else -> 0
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
