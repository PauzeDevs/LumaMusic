package dev.pauze.lumamusic.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.atomic.AtomicReference

class LumaBpmDetectorTest {
  @Test
  fun detectsRegular120BpmPulseTrain() {
    val detector = LumaBpmDetector(sampleRate = 1000)
    val samples = FloatArray(120_000)
    for (sample in samples.indices step 500) {
      for (offset in 0 until 40) {
        if (sample + offset < samples.size) samples[sample + offset] = 0.9f
      }
    }
    detector.accept(samples, samples.size, channels = 1)
    assertEquals(120, detector.bpm)
  }

  @Test
  fun doesNotInventTempoFromSilence() {
    val detector = LumaBpmDetector(sampleRate = 1000)
    detector.accept(FloatArray(120_000), 120_000, channels = 1)
    assertNull(detector.bpm)
  }

  @Test
  fun energyEstimateNeedsSignalAndScalesWithLoudness() {
    val quiet = LumaBpmDetector(sampleRate = 1000)
    assertNull(quiet.energy)
    quiet.accept(FloatArray(120_000) { 0.01f }, 120_000, channels = 1)
    val quietEnergy = quiet.energy
    assertNotNull(quietEnergy)
    assertTrue(quietEnergy!! < 0.25)

    val loud = LumaBpmDetector(sampleRate = 1000)
    loud.accept(FloatArray(120_000) { 0.5f }, 120_000, channels = 1)
    val loudEnergy = loud.energy
    assertNotNull(loudEnergy)
    assertTrue(loudEnergy!! > 0.8)
    assertTrue(loudEnergy > quietEnergy)
  }

  @Test
  fun resetClearsPreviousTrackHistory() {
    val detector = LumaBpmDetector(sampleRate = 1000)
    val pulse = FloatArray(120_000)
    for (sample in pulse.indices step 500) {
      for (offset in 0 until 40) pulse[sample + offset] = 0.9f
    }
    detector.accept(pulse, pulse.size, channels = 1)
    assertEquals(120, detector.bpm)
    detector.reset()
    assertNull(detector.bpm)
  }

  @Test
  fun bpmPollingIsSafeWhilePcmHistoryIsUpdated() {
    val detector = LumaBpmDetector(sampleRate = 1000)
    val failure = AtomicReference<Throwable?>(null)
    val writer = Thread {
      try {
        repeat(500) {
          detector.accept(FloatArray(1000) { index -> if (index % 500 < 40) 0.9f else 0f }, 1000, 1)
        }
      } catch (error: Throwable) {
        failure.compareAndSet(null, error)
      }
    }
    val reader = Thread {
      try {
        repeat(500) { detector.bpm }
      } catch (error: Throwable) {
        failure.compareAndSet(null, error)
      }
    }

    writer.start()
    reader.start()
    writer.join()
    reader.join()

    failure.get()?.let { fail("Concurrent BPM polling failed: $it") }
  }
}
