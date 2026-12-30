package dev.pauze.lumamusic.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LumaCrossfadeGuardTest {
  private fun decide(
    outgoingEnded: Boolean = false,
    incomingEnded: Boolean = false,
    outgoingPlayWhenReady: Boolean = true,
    incomingPlayWhenReady: Boolean = true,
    outgoingPlaying: Boolean = true,
    incomingPlaying: Boolean = true,
    outgoingReady: Boolean = true,
    stallExpired: Boolean = false,
  ) = LumaCrossfadeGuard.decide(
    outgoingEnded, incomingEnded, outgoingPlayWhenReady, incomingPlayWhenReady,
    outgoingPlaying, incomingPlaying, outgoingReady, stallExpired,
  )

  @Test
  fun bothDecksPlayingAdvancesFade() {
    assertEquals(LumaCrossfadeGuard.Decision.ADVANCE, decide())
  }

  @Test
  fun outgoingEndingBeforeFadeCompletesPromotesIncoming() {
    assertEquals(
      LumaCrossfadeGuard.Decision.PROMOTE,
      decide(outgoingEnded = true, outgoingPlaying = false, outgoingReady = false),
    )
    // Even if the incoming deck is still buffering: it becomes the main
    // player and buffers there instead of leaving partial volume behind.
    assertEquals(
      LumaCrossfadeGuard.Decision.PROMOTE,
      decide(outgoingEnded = true, outgoingPlaying = false, incomingPlaying = false, stallExpired = true),
    )
  }

  @Test
  fun incomingEndingCancelsAndRestoresOutgoing() {
    assertEquals(
      LumaCrossfadeGuard.Decision.CANCEL,
      decide(incomingEnded = true, incomingPlaying = false),
    )
  }

  @Test
  fun pauseDuringBeatAlignmentWaitsInsteadOfPollingForever() {
    // progress = 0, both decks paused by the user.
    assertEquals(
      LumaCrossfadeGuard.Decision.WAIT_PAUSED,
      decide(outgoingPlayWhenReady = false, incomingPlayWhenReady = false, outgoingPlaying = false, incomingPlaying = false),
    )
    // Pause arriving only on the main deck (media session) also waits; the
    // caller pauses the incoming deck so it cannot play on alone.
    assertEquals(
      LumaCrossfadeGuard.Decision.WAIT_PAUSED,
      decide(outgoingPlayWhenReady = false, outgoingPlaying = false),
    )
  }

  @Test
  fun audioFocusSuppressionWaitsWithoutTimingOut() {
    assertEquals(
      LumaCrossfadeGuard.Decision.WAIT_PAUSED,
      decide(outgoingPlaying = false, outgoingReady = true, stallExpired = true),
    )
  }

  @Test
  fun bufferingStallWaitsThenCancelsAfterTimeout() {
    assertEquals(
      LumaCrossfadeGuard.Decision.WAIT_STALL,
      decide(incomingPlaying = false, stallExpired = false),
    )
    assertEquals(
      LumaCrossfadeGuard.Decision.CANCEL,
      decide(incomingPlaying = false, stallExpired = true),
    )
    // Outgoing buffering (not ready) is a stall too, not focus suppression.
    assertEquals(
      LumaCrossfadeGuard.Decision.CANCEL,
      decide(outgoingPlaying = false, outgoingReady = false, stallExpired = true),
    )
  }

  @Test
  fun beatAlignmentWaitIsBounded() {
    // Before the beat with plenty of track left: wait.
    assertTrue(LumaCrossfadeGuard.shouldWaitForBeat(1_000L, 1_500L, 30_000L, 500L, deadlineExpired = false))
    // Deadline passed: fade starts anyway instead of holding at progress 0.
    assertFalse(LumaCrossfadeGuard.shouldWaitForBeat(1_000L, 1_500L, 30_000L, 500L, deadlineExpired = true))
    // Beat reached.
    assertFalse(LumaCrossfadeGuard.shouldWaitForBeat(1_500L, 1_500L, 30_000L, 500L, deadlineExpired = false))
    // Less than one beat of track left: do not wait.
    assertFalse(LumaCrossfadeGuard.shouldWaitForBeat(1_000L, 1_500L, 400L, 500L, deadlineExpired = false))
    // No beat estimate.
    assertFalse(LumaCrossfadeGuard.shouldWaitForBeat(1_000L, 1_500L, 30_000L, 0L, deadlineExpired = false))
  }
}
