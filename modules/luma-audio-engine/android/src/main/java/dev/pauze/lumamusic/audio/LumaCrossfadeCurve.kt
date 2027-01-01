package dev.pauze.lumamusic.audio

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** Volume envelopes used while both Media3 decks are audible. */
internal object LumaCrossfadeCurve {
  fun levels(progress: Float): Pair<Float, Float> = levels("equalPower", progress)

  fun levels(curve: String, progress: Float): Pair<Float, Float> {
    val p = progress.coerceIn(0f, 1f)
    return when (curve) {
      "linear" -> (1f - p) to p
      "smooth" -> {
        val s = p * p * (3f - 2f * p)
        val phase = s * (PI.toFloat() / 2f)
        cos(phase) to sin(phase)
      }
      else -> {
        val phase = p * (PI.toFloat() / 2f)
        cos(phase) to sin(phase)
      }
    }
  }
}
