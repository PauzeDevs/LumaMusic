package dev.pauze.lumamusic.audio

/**
 * Pure decision logic for the crossfade emitter, kept Android-free so the
 * stuck-crossfade cases can be unit tested without an ExoPlayer.
 *
 * The emitter polls both decks; every poll must end in exactly one of these
 * outcomes so a crossfade can never sit at partial volume forever:
 * - [Decision.PROMOTE]: the outgoing deck ended, so the incoming deck becomes
 *   the main player immediately, even if the fade had not finished.
 * - [Decision.CANCEL]: the incoming deck ended, or a stall (buffering /
 *   suppression) outlived its timeout while the outgoing deck is still the
 *   audible track. The caller restores outgoing volume and discards the
 *   incoming deck; normal queue advance reloads the next track.
 * - [Decision.WAIT_PAUSED]: playback is paused (user or audio focus). The
 *   caller stops polling; play()/focus regain restarts the emitter.
 * - [Decision.WAIT_STALL]: one deck is not playing yet but the stall timeout
 *   has not expired.
 * - [Decision.ADVANCE]: both decks are playing; advance the fade.
 */
internal object LumaCrossfadeGuard {
  enum class Decision { PROMOTE, CANCEL, WAIT_PAUSED, WAIT_STALL, ADVANCE }

  /** How long a crossfade may stall (one deck not playing) before it is resolved. */
  const val STALL_TIMEOUT_MS = 10_000L

  /** Slack beyond one beat before beat alignment gives up and the fade starts anyway. */
  const val BEAT_ALIGNMENT_SLACK_MS = 1_500L

  fun decide(
    outgoingEnded: Boolean,
    incomingEnded: Boolean,
    outgoingPlayWhenReady: Boolean,
    incomingPlayWhenReady: Boolean,
    outgoingPlaying: Boolean,
    incomingPlaying: Boolean,
    outgoingReady: Boolean,
    stallExpired: Boolean,
  ): Decision {
    // Outgoing finished first: finalize promotion instead of polling a dead
    // deck at partial volume. This wins even over a simultaneous pause.
    if (outgoingEnded) return Decision.PROMOTE
    if (incomingEnded) return Decision.CANCEL
    // Paused by the user (playWhenReady cleared on the main deck). The
    // incoming deck must be paused too and polling stops until play().
    if (!outgoingPlayWhenReady) return Decision.WAIT_PAUSED
    if (!incomingPlayWhenReady) return Decision.WAIT_PAUSED
    if (outgoingPlaying && incomingPlaying) return Decision.ADVANCE
    // Outgoing is ready and wants to play but is not audible: audio-focus
    // suppression. Wait for focus to return instead of timing out into a
    // promotion that would play over whatever took focus. The caller pauses
    // the incoming deck (it has no focus handling of its own) meanwhile.
    if (outgoingReady && !outgoingPlaying) return Decision.WAIT_PAUSED
    return if (stallExpired) Decision.CANCEL else Decision.WAIT_STALL
  }

  /**
   * Whether the fade should still wait for the next beat boundary. Waiting is
   * bounded by [deadlineExpired] so a position that never reaches the beat
   * (slow rate, unknown duration, seek) cannot hold the fade at progress 0.
   */
  fun shouldWaitForBeat(
    positionMs: Long,
    beatStartPositionMs: Long,
    remainingMs: Long,
    beatDurationMs: Long,
    deadlineExpired: Boolean,
  ): Boolean {
    if (deadlineExpired || beatDurationMs <= 0L) return false
    if (positionMs >= beatStartPositionMs) return false
    // Not enough track left to wait for a beat; start fading now.
    if (remainingMs in 0..beatDurationMs) return false
    return true
  }
}
