package dev.pauze.lumamusic.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

@androidx.media3.common.util.UnstableApi
class LumaPcmAudioProcessorTest {
  @Test
  fun pcm16PassthroughPreservesSamplesWhenLabIsDisabled() {
    val processor = LumaPcmAudioProcessor()
    processor.setAudioLab(false, floatArrayOf(0f, 0f, 0f, 0f, 0f), 0f, false, "off", 0f)
    processor.configure(AudioProcessor.AudioFormat(48_000, 2, C.ENCODING_PCM_16BIT))
    processor.flush()

    val input = ByteBuffer.allocateDirect(12).order(ByteOrder.nativeOrder())
      .putShort(8_192).putShort((-8_192).toShort())
      .putShort(16_384).putShort((-16_384).toShort())
      .putShort(Short.MIN_VALUE).putShort(Short.MAX_VALUE)
    input.flip()

    processor.queueInput(input)
    val output = processor.output
    assertEquals(12, output.remaining())
    assertEquals(8_192.toShort(), output.getShort())
    assertEquals((-8_192).toShort(), output.getShort())
    assertEquals(16_384.toShort(), output.getShort())
    assertEquals((-16_384).toShort(), output.getShort())
    assertEquals(Short.MIN_VALUE, output.getShort())
    assertEquals(Short.MAX_VALUE, output.getShort())
  }

  @Test
  fun reportsDecodedPcmFormatAfterConfiguration() {
    val processor = LumaPcmAudioProcessor()
    processor.configure(AudioProcessor.AudioFormat(48_000, 2, C.ENCODING_PCM_FLOAT))
    processor.flush()

    val format = processor.getDecodedAudioFormat()
    assertEquals(48_000, format?.get("sampleRateHz"))
    assertEquals(2, format?.get("channelCount"))
    assertEquals("PCM_FLOAT", format?.get("pcmEncoding"))
    assertEquals(32, format?.get("bitDepth"))
  }

  @Test
  fun rejectsNonPcmFormats() {
    val processor = LumaPcmAudioProcessor()
    assertThrows(AudioProcessor.UnhandledAudioFormatException::class.java) {
      processor.configure(AudioProcessor.AudioFormat(48_000, 2, C.ENCODING_AC3))
    }
  }

  @Test
  fun pcm24PassthroughPreservesBytesWhenLabIsDisabled() {
    // Hi-res FLAC can decode to 24-bit PCM; rejecting it failed playback.
    val processor = LumaPcmAudioProcessor()
    processor.setAudioLab(false, floatArrayOf(0f, 0f, 0f, 0f, 0f), 0f, false, "off", 0f)
    processor.configure(AudioProcessor.AudioFormat(96_000, 2, C.ENCODING_PCM_24BIT))
    processor.flush()

    val bytes = byteArrayOf(0x00, 0x00, 0x40, 0x00, 0x00, -0x40, -1, -1, 0x7F, 0x00, 0x00, -128)
    val input = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder()).put(bytes)
    input.flip()

    processor.queueInput(input)
    val output = processor.output
    val outBytes = ByteArray(output.remaining())
    output.get(outBytes)
    assertEquals(bytes.toList(), outBytes.toList())
    assertEquals("PCM_24BIT", processor.getDecodedAudioFormat()?.get("pcmEncoding"))
    assertEquals(24, processor.getDecodedAudioFormat()?.get("bitDepth"))
  }
}
