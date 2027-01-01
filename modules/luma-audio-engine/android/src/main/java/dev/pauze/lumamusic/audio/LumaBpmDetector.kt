package dev.pauze.lumamusic.audio

import kotlin.math.log10
import kotlin.math.sqrt

/**
 * Estimates tempo from short-term PCM energy. This is deliberately conservative:
 * it reports a BPM only when the onset envelope has a sufficiently strong,
 * repeatable periodicity. It is not a beat tracker or a substitute for metadata.
 */
internal class LumaBpmDetector(
  private val sampleRate: Int,
  private val frameMillis: Int = 100,
  private val historySeconds: Int = 12
) {
  private val frameSamples = (sampleRate * frameMillis / 1000).coerceAtLeast(1)
  private val energyHistory = ArrayList<Float>()
  // The PCM callback writes history while the UI polls BPM from the main
  // thread. Publish immutable snapshots so readers never iterate a mutating
  // ArrayList (which can otherwise throw after the first few seconds of play).
  @Volatile private var energySnapshot = FloatArray(0)
  private var accumulated = 0.0
  private var samplesInFrame = 0

  // Estimate is cached and only recomputed when a new energy frame lands;
  // the UI polls this every 250ms from the main thread.
  @Volatile private var cachedBpm: Int? = null
  @Volatile private var estimateDirty = true

  val bpm: Int?
    get() {
      if (estimateDirty) {
        cachedBpm = estimate()
        estimateDirty = false
      }
      return cachedBpm
    }

  /**
   * 0..1 energy estimate from mean frame RMS over the observed window:
   * -34 dBFS RMS or quieter reads 0, -8 dBFS or louder reads 1. This is a
   * loudness-derived estimate of the analysed section (usually the intro),
   * not a catalogue energy score. Null until ~3s of audio is observed.
   */
  val energy: Double?
    get() {
      val history = energySnapshot
      if (history.size < 30) return null
      val meanRms = history.average()
      if (meanRms <= 0.001) return 0.0
      val db = 20.0 * log10(meanRms)
      return ((db + 34.0) / 26.0).coerceIn(0.0, 1.0)
    }

  /** True once a full history window produced an estimate; feeding more
   *  audio only burns CPU on the render thread. */
  val isSaturated: Boolean
    get() = energySnapshot.size >= historySeconds * 1000 / frameMillis && bpm != null

  private fun addMonoEnergy(monoEnergy: Double) {
    accumulated += monoEnergy
    samplesInFrame++
    if (samplesInFrame >= frameSamples) {
      energyHistory.add(sqrt(accumulated / samplesInFrame).toFloat())
      val maxFrames = historySeconds * 1000 / frameMillis
      while (energyHistory.size > maxFrames) energyHistory.removeAt(0)
      energySnapshot = energyHistory.toFloatArray()
      estimateDirty = true
      accumulated = 0.0
      samplesInFrame = 0
    }
  }

  fun accept(samples: FloatArray, sampleCount: Int, channels: Int) {
    if (sampleRate <= 0 || channels <= 0) return
    var index = 0
    while (index + channels <= sampleCount) {
      var monoEnergy = 0.0
      for (channel in 0 until channels) {
        val value = samples[index + channel].toDouble()
        monoEnergy += value * value
      }
      addMonoEnergy(monoEnergy / channels)
      index += channels
    }
  }

  /**
   * Feed energy straight from the decoder buffer without converting the
   * whole block to floats first (the bypass path previously paid a full
   * PCM conversion just for BPM). [readSample] returns one normalized
   * sample per call and advances the buffer.
   */
  fun acceptBuffer(sampleFrames: Int, channels: Int, readSample: () -> Float) {
    if (sampleRate <= 0 || channels <= 0) return
    repeat(sampleFrames) {
      var monoEnergy = 0.0
      repeat(channels) {
        val value = readSample().toDouble()
        monoEnergy += value * value
      }
      addMonoEnergy(monoEnergy / channels)
    }
  }

  fun reset() {
    energyHistory.clear()
    energySnapshot = FloatArray(0)
    cachedBpm = null
    estimateDirty = true
    accumulated = 0.0
    samplesInFrame = 0
  }

  private fun estimate(): Int? {
    val history = energySnapshot
    if (history.size < 80) return null
    val envelope = FloatArray(history.size)
    val mean = history.average().toFloat()
    for (i in history.indices) {
      envelope[i] = (history[i] - mean).coerceAtLeast(0f)
    }
    val minLag = (60000.0 / 180.0 / frameMillis).toInt()
    val maxLag = (60000.0 / 60.0 / frameMillis).toInt()
    var bestLag = 0
    var bestScore = 0.0
    for (lag in minLag..maxLag) {
      var score = 0.0
      var normA = 0.0
      var normB = 0.0
      for (i in lag until envelope.size) {
        val a = envelope[i].toDouble()
        val b = envelope[i - lag].toDouble()
        score += a * b
        normA += a * a
        normB += b * b
      }
      val normalized = if (normA > 0.0 && normB > 0.0) score / sqrt(normA * normB) else 0.0
      if (normalized > bestScore) {
        bestScore = normalized
        bestLag = lag
      }
    }
    if (bestLag == 0 || bestScore < 0.22) return null
    val raw = 60000.0 / (bestLag * frameMillis)
    return raw.toInt().coerceIn(60, 180)
  }
}
