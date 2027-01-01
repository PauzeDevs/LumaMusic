package dev.pauze.lumamusic.audio

import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.content.Intent
import android.os.Build
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean

@UnstableApi
class LumaAudioEngineModule : Module() {
  private var player: ExoPlayer? = null
  private var pcmProcessor: LumaPcmAudioProcessor? = null
  private var incomingPlayer: ExoPlayer? = null
  private var incomingPcmProcessor: LumaPcmAudioProcessor? = null
  private var incomingTrackId: String? = null
  private var incomingDurationSeconds: Double = 0.0
  private var crossfadeDurationMs = 0L
  private var crossfadeProgressMs = 0L
  private var crossfadeStartPositionMs = 0L
  private var crossfadeBeatDurationMs = 0L
  // True from startCrossfade() until promotion/cancellation. Progress alone
  // cannot represent this: during beat alignment progress is still 0, which
  // is exactly when a pause used to strand the incoming deck forever.
  private var crossfadeActive = false
  // elapsedRealtime deadlines bounding the two waits that used to poll at
  // 50ms forever: beat alignment and a stalled (buffering) deck. 0 = unset.
  private var crossfadeBeatDeadlineMs = 0L
  private var crossfadeStallDeadlineMs = 0L
  // Automix plan being executed (validated/clamped in JS, re-clamped here:
  // the bridge is not trusted with extreme rates/EQ). Defaults = plain
  // equal-power crossfade, so startCrossfade(duration) behaves as before.
  private var planCurve = "equalPower"
  private var planTempoStretch = 1.0
  private var planBassSwapDb = 0.0
  private var planBeatAlign = true
  private var planIncomingOffsetMs = 0L
  // Muted incoming analysis (Automix): the prepared deck plays at volume 0
  // so its PCM processor can measure BPM/energy before the transition.
  // Without this the incoming detector never saw a sample and every plan
  // was made with a null incoming tempo. Analysis pauses after a bounded
  // window; startCrossfade seeks back to the plan offset, so the analysed
  // intro is replayed audibly, not consumed.
  private var incomingAnalysing = false
  private var analysisStopRunnable: Runnable? = null
  // True while the fade waits for the next outgoing beat. The incoming
  // deck stays paused at its start offset during the wait instead of
  // playing silently through its intro.
  private var crossfadeWaitingForBeat = false
  private var audioLabEnabled = false
  private var audioLabBands = FloatArray(5)
  private var audioLabPreamp = 0f
  private var audioLabLimiter = false
  private var audioLabReverb = "off"
  private var audioLabBalance = 0f
  private var audioLabSpatial = false
  private var userVolume = 1f
  private val handler = Handler(Looper.getMainLooper())
  private val released = AtomicBoolean(false)
  private var activeTrackId: String? = null
  private var catalogDurationSeconds: Double = 0.0
  private var lastError: String? = null
  private var sleepTimerRunnable: Runnable? = null
  // Signature of the last emitted state, excluding position. Lets the
  // progress emitter stay silent while paused/idle instead of emitting an
  // identical state every 250ms forever.
  private var lastEmittedSignature: String? = null

  // Listener for whichever deck is currently the main player. It reads the
  // `player` field rather than capturing one ExoPlayer, so promotion can move
  // it to the incoming deck and it keeps reporting the right player.
  private val sharedPlayerListener = object : Player.Listener {
    override fun onPlaybackStateChanged(playbackState: Int) {
      val current = player ?: return
      // Recovery: reaching READY means a previous error is stale.
      if (playbackState == Player.STATE_READY) lastError = null
      if (playbackState == Player.STATE_ENDED && crossfadeActive) {
        // Outgoing ended before the fade finished. Post rather than promote
        // inside the outgoing deck's own callback (promotion releases it).
        handler.post {
          if (crossfadeActive && player === current &&
            current.playbackState == Player.STATE_ENDED
          ) promoteIncomingPlayer()
        }
      }
      emitState(current)
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
      val current = player ?: return
      if (isPlaying) {
        lastError = null
        // Playback (re)started on the main deck — user play or audio-focus
        // regain. Resume the incoming deck and the emitter, which stop
        // polling while paused instead of spinning at 50ms.
        if (crossfadeActive) resumeCrossfade()
      }
      emitState(current)
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      player?.let { emitState(it) }
    }

    override fun onPositionDiscontinuity(
      oldPosition: Player.PositionInfo,
      newPosition: Player.PositionInfo,
      reason: Int,
    ) {
      // A seek while paused (e.g. from the media session) must still reach
      // JS even though the progress emitter is in its slow heartbeat mode.
      player?.let { emitState(it) }
    }

    // The shared player is the one used for foreground playback. Without
    // this callback, Media3 failures were never copied into stateMap(),
    // so the JS recovery path could not see the real decoder/network error.
    override fun onPlayerError(error: PlaybackException) {
      lastError = error.message ?: ("Playback failed (Media3 code " + error.errorCode + ").")
      player?.let { emitState(it) }
    }
  }

  private val crossfadeEmitter = object : Runnable {
    override fun run() {
      if (released.get() || !crossfadeActive) return
      val outgoing = player ?: return
      val incoming = incomingPlayer ?: return
      val nowMs = SystemClock.elapsedRealtime()
      if (crossfadeWaitingForBeat) {
        // Beat alignment: incoming is paused at its start offset. Only the
        // outgoing deck's clock runs; when the beat arrives the incoming
        // deck starts and the full fade duration still lies ahead.
        if (outgoing.playbackState == Player.STATE_ENDED) {
          crossfadeWaitingForBeat = false
          promoteIncomingPlayer()
          return
        }
        if (!outgoing.playWhenReady) return // paused; play() restarts this emitter
        val remainingMs = if (outgoing.duration == C.TIME_UNSET || outgoing.duration <= 0L) {
          Long.MAX_VALUE
        } else {
          (outgoing.duration - outgoing.currentPosition).coerceAtLeast(0L)
        }
        if (LumaCrossfadeGuard.shouldWaitForBeat(
            positionMs = outgoing.currentPosition.coerceAtLeast(0L),
            beatStartPositionMs = crossfadeStartPositionMs,
            remainingMs = remainingMs,
            beatDurationMs = crossfadeBeatDurationMs,
            deadlineExpired = crossfadeBeatDeadlineMs in 1..nowMs,
          )
        ) {
          handler.postDelayed(this, 50L)
          return
        }
        crossfadeWaitingForBeat = false
        incoming.play()
        handler.postDelayed(this, 50L)
        return
      }
      val decision = LumaCrossfadeGuard.decide(
        outgoingEnded = outgoing.playbackState == Player.STATE_ENDED,
        incomingEnded = incoming.playbackState == Player.STATE_ENDED,
        outgoingPlayWhenReady = outgoing.playWhenReady,
        incomingPlayWhenReady = incoming.playWhenReady,
        outgoingPlaying = outgoing.isPlaying,
        incomingPlaying = incoming.isPlaying,
        outgoingReady = outgoing.playbackState == Player.STATE_READY,
        stallExpired = crossfadeStallDeadlineMs in 1..nowMs,
      )
      when (decision) {
        LumaCrossfadeGuard.Decision.PROMOTE -> promoteIncomingPlayer()
        LumaCrossfadeGuard.Decision.CANCEL -> {
          // Incoming ended or stalled past the timeout: restore the outgoing
          // deck to full volume rather than leaving it faded forever.
          cancelCrossfadeInternal(notifyJs = true)
          emitState(outgoing)
        }
        LumaCrossfadeGuard.Decision.WAIT_PAUSED -> {
          // Paused (user, media session, or audio focus). The incoming deck
          // has no audio-focus handling, so pause it explicitly, then stop
          // polling: play()/onIsPlayingChanged restarts this emitter.
          if (incoming.playWhenReady) incoming.pause()
          crossfadeStallDeadlineMs = 0L
        }
        LumaCrossfadeGuard.Decision.WAIT_STALL -> {
          if (crossfadeStallDeadlineMs == 0L) {
            crossfadeStallDeadlineMs = nowMs + LumaCrossfadeGuard.STALL_TIMEOUT_MS
          }
          handler.postDelayed(this, 100L)
        }
        LumaCrossfadeGuard.Decision.ADVANCE -> {
          crossfadeStallDeadlineMs = 0L
          // Beat alignment already happened before the incoming deck
          // started (crossfadeWaitingForBeat), so progress advances for
          // exactly the plan duration from here.
          crossfadeProgressMs = (crossfadeProgressMs + 50L).coerceAtMost(crossfadeDurationMs)
          val progress = if (crossfadeDurationMs <= 0L) 1f
            else crossfadeProgressMs.toFloat() / crossfadeDurationMs.toFloat()
          val levels = LumaCrossfadeCurve.levels(planCurve, progress)
          outgoing.volume = levels.first * userVolume
          incoming.volume = levels.second * userVolume
          applyAutomixPlanAt(progress, outgoing, incoming)
          if (crossfadeProgressMs >= crossfadeDurationMs) promoteIncomingPlayer()
          else handler.postDelayed(this, 50L)
        }
      }
    }
  }

  private val progressEmitter = object : Runnable {
    override fun run() {
      if (released.get()) return
      val current = player
      if (current == null) {
        handler.postDelayed(this, PAUSED_HEARTBEAT_MS)
        return
      }
      val active = current.isPlaying || current.playbackState == Player.STATE_BUFFERING ||
        (current.playWhenReady && current.playbackState == Player.STATE_IDLE)
      if (active) {
        emitState(current)
        handler.postDelayed(this, 250L)
      } else {
        // Paused/idle/ended: emit only when something actually changed, and
        // otherwise just heartbeat slowly so state cannot go permanently
        // stale (e.g. BPM/format arriving late) without spamming JS.
        if (stateSignature(current) != lastEmittedSignature) emitState(current)
        handler.postDelayed(this, PAUSED_HEARTBEAT_MS)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("LumaAudioEngine")
    Events("onStateChange", "onCrossfadeComplete", "onCrossfadeCancelled", "onSleepTimerFired", "onMediaItemRequested", "onTransportControlRequested")

    OnCreate {
      released.set(false)
      val context = appContext.reactContext?.applicationContext
        ?: throw IllegalStateException("React context is not available.")
      LumaCrashLog.install(context)

      // The service and React Native module must share one player.
      LumaMediaLibraryService.setTrackRequestListener { trackId ->
        if (!released.get()) sendEvent("onMediaItemRequested", mapOf("trackId" to trackId))
      }
      LumaMediaLibraryService.setTransportControlListener { event ->
        if (!released.get()) sendEvent("onTransportControlRequested", event)
      }
      // No service-destroyed listener needed: startMediaLibraryService()
      // re-starts/re-promotes unconditionally on every play/load, so a
      // service destroyed under us (swipe-from-recents while paused,
      // system kill) is recreated instead of assumed to still exist.
      handler.post {
        if (released.get()) return@post
        player = LumaSharedPlayer.attachModule(context).also { sharedPlayer ->
          pcmProcessor = LumaSharedPlayer.processor()
          sharedPlayer.removeListener(sharedPlayerListener)
          sharedPlayer.addListener(sharedPlayerListener)
        }
        handler.removeCallbacks(progressEmitter)
        handler.post(progressEmitter)
      }
    }

    AsyncFunction("setLibraryCatalog") { catalog: Map<String, Any?>, promise: Promise ->
      // Not runOnMain: updateCatalog serializes/persists on its own
      // background thread and only posts the notify calls to main, so a
      // whole-library sync never blocks playback/UI on the main thread.
      try {
        val context = appContext.reactContext?.applicationContext
          ?: throw IllegalStateException("React context is not available.")
        LumaMediaLibraryService.updateCatalog(catalog, context)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.reject("ERR_CATALOG_SYNC", error.message, error)
      }
    }

    AsyncFunction("failMediaItemRequest") { trackId: String, message: String, promise: Promise ->
      runOnMain(promise) {
        LumaMediaLibraryService.failTrackRequest(
          trackId,
          message.ifBlank { "LumaMusic could not play this track." }
        )
        null
      }
    }

    AsyncFunction("clearLibraryCatalog") { promise: Promise ->
      runOnMain(promise) {
        val context = appContext.reactContext?.applicationContext
          ?: throw IllegalStateException("React context is not available.")
        // Synchronous: the persisted Android Auto catalog must be gone
        // before clear-local-data reports success, not on a later apply().
        LumaMediaLibraryService.clearCatalog(context)
        null
      }
    }

    AsyncFunction("clearWebViewData") { promise: Promise ->
      runOnMain(promise) {
        val context = appContext.reactContext?.applicationContext
          ?: throw IllegalStateException("React context is not available.")
        // Music-video WebView cookies / DOM storage / cache (clear-local-data).
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
        WebView(context).apply {
          clearCache(true)
          clearHistory()
          clearFormData()
          destroy()
        }
        null
      }
    }

    AsyncFunction("completeMediaItemRequest") { trackId: String, promise: Promise ->
      runOnMain(promise) {
        val currentItem = requirePlayer().currentMediaItem
          ?: throw IllegalStateException("The selected track has not loaded yet.")
        require(currentItem.mediaId == trackId) { "The loaded media item does not match the Android Auto request." }
        require(LumaMediaLibraryService.completeTrackRequest(trackId, currentItem)) {
          "The Android Auto media request is no longer active."
        }
        null
      }
    }

    AsyncFunction("getCapabilities") { sourceKind: String ->
      mapOf(
        "nativePlayback" to true,
        "equalizer" to true,
        "limiter" to true,
        "reverb" to true,
        "spatial" to true,
        "audioTap" to false,
        "sourceKind" to sourceKind,
      )
    }

    AsyncFunction("getState") { promise: Promise ->
      runOnMain(promise) { stateMap(player) }
    }

    AsyncFunction("load") { track: Map<String, Any?>, startPositionSeconds: Double?, autoPlay: Boolean?, promise: Promise ->
      runOnMain(promise) {
        val current = requirePlayer()
        val id = track["id"] as? String ?: throw IllegalArgumentException("Track id is required.")
        val uri = track["uri"] as? String ?: throw IllegalArgumentException("Track URI is required.")
        require(uri.isNotBlank()) { "Track URI cannot be empty." }
        // Build the source before mutating any playback state, so a bad
        // track cannot cancel a crossfade or relabel the still-playing deck
        // and then fail (non-atomic load).
        val source = createMediaSource(track)
        cancelCrossfadeInternal()
        current.volume = userVolume
        catalogDurationSeconds = (track["durationSeconds"] as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0.0 } ?: 0.0
        activeTrackId = id
        current.setMediaSource(source)
        val startMs = ((startPositionSeconds ?: 0.0).coerceAtLeast(0.0) * 1000.0).toLong()
        // JS passes its playback intent at load time. Arming playWhenReady
        // unconditionally burst audibly when the user had paused during
        // stream resolution / load, before JS could pause the deck.
        current.playWhenReady = autoPlay ?: true
        current.prepare()
        if (startMs > 0L) current.seekTo(startMs)
        // Only a load that actually reached prepare() clears a previous
        // error; a failed load must not leave a sticky error cleared while
        // nothing new is playing, nor keep the old error after recovery.
        lastError = null
        // Start (or re-promote) the foreground service on load, not only
        // on play(): a load after the service was demoted/destroyed while
        // paused otherwise played with no foreground protection or media
        // card until the next explicit play.
        if (autoPlay ?: true) startMediaLibraryService()
        emitState(current)
        null
      }
    }

    AsyncFunction("prepareNext") { track: Map<String, Any?>, promise: Promise ->
      runOnMain(promise) {
        val id = track["id"] as? String ?: throw IllegalArgumentException("Next track id is required.")
        val uri = track["uri"] as? String ?: throw IllegalArgumentException("Next track URI is required.")
        require(uri.isNotBlank()) { "Next track URI cannot be empty." }
        // Build the source before discarding the existing preload: if this
        // fails, the current preload/crossfade is left untouched.
        val source = createMediaSource(track)
        // Queue edit during a crossfade: cancel (restoring outgoing volume)
        // rather than silently discarding the incoming deck mid-fade, which
        // left the outgoing deck stuck at partial volume.
        cancelCrossfadeInternal()
        val processor = LumaPcmAudioProcessor().apply {
          setAudioLab(audioLabEnabled, audioLabBands, audioLabPreamp, audioLabLimiter, audioLabReverb, audioLabBalance, audioLabSpatial)
        }
        var next: ExoPlayer? = null
        try {
          val created = createPlayer(processor, handleAudioFocus = false)
          next = created
          created.volume = 0f
          // Match the main deck's rate now; setPlaybackRate() also updates
          // both decks, and promotion re-copies it as a final guard.
          player?.let { created.setPlaybackSpeed(it.playbackParameters.speed) }
          created.setMediaSource(source)
          created.prepare()
        } catch (error: Throwable) {
          // Never leak the half-built deck on source/prepare failure.
          next?.release()
          throw error
        }
        incomingPlayer = next
        incomingPcmProcessor = processor
        incomingTrackId = id
        incomingDurationSeconds = (track["durationSeconds"] as? Number)?.toDouble()
          ?.takeIf { it.isFinite() && it > 0.0 } ?: 0.0
        if ((track["analyseMuted"] as? Boolean) == true && next != null) {
          // Automix muted analysis: play at volume 0 so the PCM detector
          // measures BPM/energy. No audio focus is held (handleAudioFocus
          // = false above), so this cannot duck or interrupt anything.
          incomingAnalysing = true
          next.volume = 0f
          next.play()
          scheduleAnalysisStop(next)
        }
        null
      }
    }

    AsyncFunction("startCrossfade") { durationSeconds: Double, plan: Map<String, Any?>?, promise: Promise ->
      runOnMain(promise) {
        require(durationSeconds.isFinite() && durationSeconds in 1.0..12.0) {
          "Crossfade duration must be between 1 and 12 seconds."
        }
        val outgoing = requirePlayer()
        val incoming = incomingPlayer ?: throw IllegalStateException("No prepared next track is available.")
        require(!crossfadeActive) { "A crossfade is already in progress." }
        require(incoming.playbackState == Player.STATE_READY) {
          "The next stream is not ready; normal queue playback will be used."
        }
        require(outgoing.isPlaying) { "The current track is not playing." }
        crossfadeDurationMs = (durationSeconds * 1000.0).toLong()
        crossfadeProgressMs = 0L
        // Re-clamp the plan natively; JS validation is not a safety boundary.
        planCurve = (plan?.get("curve") as? String)?.takeIf { it in setOf("equalPower", "smooth", "linear") } ?: "equalPower"
        planTempoStretch = ((plan?.get("tempoStretchRatio") as? Number)?.toDouble() ?: 1.0)
          .let { if (it.isFinite()) it.coerceIn(0.92, 1.08) else 1.0 }
        planBassSwapDb = ((plan?.get("bassSwapDb") as? Number)?.toDouble() ?: 0.0)
          .let { if (it.isFinite()) it.coerceIn(0.0, 12.0) else 0.0 }
        planBeatAlign = (plan?.get("beatAlign") as? Boolean) ?: true
        planIncomingOffsetMs = (((plan?.get("incomingStartOffsetSeconds") as? Number)?.toDouble() ?: 0.0)
          .let { if (it.isFinite()) it.coerceIn(0.0, 30.0) else 0.0 } * 1000.0).toLong()
        val bpm = pcmProcessor?.getEstimatedBpm()
        val beatMs = if (planBeatAlign && bpm != null && bpm in 60..180) (60_000.0 / bpm).toLong() else 0L
        crossfadeBeatDurationMs = beatMs
        val remainingMs = if (outgoing.duration == C.TIME_UNSET || outgoing.duration <= 0L) {
          Long.MAX_VALUE
        } else {
          outgoing.duration - outgoing.currentPosition
        }
        crossfadeStartPositionMs = if (beatMs > 0L && remainingMs > beatMs) {
          LumaBeatAlignment.nextBeatPositionMs(outgoing.currentPosition, bpm)
        } else outgoing.currentPosition
        crossfadeBeatDeadlineMs = if (beatMs > 0L) {
          SystemClock.elapsedRealtime() + beatMs + LumaCrossfadeGuard.BEAT_ALIGNMENT_SLACK_MS
        } else 0L
        crossfadeStallDeadlineMs = 0L
        crossfadeActive = true
        stopAnalysis()
        // Always land on the plan offset: muted analysis may have played
        // ~16s into the intro, and that intro must be heard, not eaten.
        // (The seek flushes the incoming detector, but JS has already
        // latched/persisted its BPM/energy and planned with them.)
        val incomingDuration = incoming.duration
        val targetOffsetMs = if (incomingDuration == C.TIME_UNSET ||
          planIncomingOffsetMs < incomingDuration - 15_000L
        ) planIncomingOffsetMs else 0L
        if (kotlin.math.abs(incoming.currentPosition - targetOffsetMs) > 250L) {
          incoming.seekTo(targetOffsetMs)
        }
        // Tempo stretch: incoming starts at outgoing rate x stretch and
        // ramps back to the user's rate across the fade (Media3 pitch
        // correction keeps pitch while speed changes).
        incoming.setPlaybackSpeed((outgoing.playbackParameters.speed * planTempoStretch).toFloat())
        incoming.volume = 0f
        applyAutomixPlanAt(0f, outgoing, incoming)
        // Beat alignment waits with the incoming deck paused at its offset;
        // the emitter starts it on the beat. Playing it through the wait
        // silently consumed the intro the fade was meant to reveal.
        crossfadeWaitingForBeat = beatMs > 0L && remainingMs > beatMs &&
          outgoing.currentPosition < crossfadeStartPositionMs
        if (crossfadeWaitingForBeat) incoming.pause() else incoming.play()
        handler.removeCallbacks(crossfadeEmitter)
        handler.post(crossfadeEmitter)
        null
      }
    }

    AsyncFunction("cancelCrossfade") { promise: Promise ->
      runOnMain(promise) { cancelCrossfadeInternal(); null }
    }

    // Finish an in-flight fade now (seek/previous during Automix act on
    // the incoming track the UI shows, not the outgoing deck). No fade
    // in flight is a no-op; promotion emits onCrossfadeComplete as usual.
    AsyncFunction("promoteCrossfade") { promise: Promise ->
      runOnMain(promise) {
        if (crossfadeActive && incomingPlayer != null) promoteIncomingPlayer()
        null
      }
    }

    AsyncFunction("play") { promise: Promise ->
      runOnMain(promise) {
        val current = requirePlayer()
        current.play()
        // Resume the incoming deck whenever a crossfade is active, including
        // at progress 0 during beat alignment (the old progress > 0 check
        // stranded it paused while the outgoing deck played on alone).
        // Muted analysis likewise resumes with the outgoing deck.
        if (crossfadeActive) resumeCrossfade()
        else if (incomingAnalysing) incomingPlayer?.play()
        // A play that reaches a live player clears a stale error; an IDLE
        // player is still in its error state and keeps reporting it.
        if (current.playbackState != Player.STATE_IDLE) lastError = null
        startMediaLibraryService()
        emitState(current)
        null
      }
    }

    AsyncFunction("pause") { promise: Promise ->
      runOnMain(promise) {
        requirePlayer().pause()
        incomingPlayer?.pause()
        emitState(requirePlayer())
        null
      }
    }

    AsyncFunction("pauseIfCurrentTrack") { trackId: String, promise: Promise ->
      runOnMain(promise) {
        // A superseded load silences only its own deck: if a newer track
        // has already replaced it, pausing would kill the new song.
        if (activeTrackId == trackId) {
          player?.pause()
          incomingPlayer?.pause()
          player?.let { emitState(it) }
        }
        null
      }
    }

    AsyncFunction("seekTo") { positionSeconds: Double, promise: Promise ->
      runOnMain(promise) {
        require(positionSeconds.isFinite() && positionSeconds >= 0.0) { "Seek position must be finite and non-negative." }
        cancelCrossfadeInternal()
        requirePlayer().seekTo((positionSeconds * 1000.0).toLong())
        emitState(requirePlayer())
        null
      }
    }

    AsyncFunction("setPlaybackRate") { rate: Double, promise: Promise ->
      runOnMain(promise) {
        require(rate.isFinite() && rate in 0.5..2.0) { "Playback rate must be between 0.5x and 2.0x." }
        requirePlayer().setPlaybackSpeed(rate.toFloat())
        incomingPlayer?.setPlaybackSpeed(rate.toFloat())
        emitState(requirePlayer())
        null
      }
    }

    AsyncFunction("setVolume") { volume: Double, promise: Promise ->
      runOnMain(promise) {
        // Real player volume (not system volume). Crossfade levels are
        // multiplied by this so a fade never overrides the user's slider.
        userVolume = if (volume.isFinite()) volume.toFloat().coerceIn(0f, 1f) else 1f
        if (!crossfadeActive) player?.volume = userVolume
        null
      }
    }

    AsyncFunction("setAudioLab") { configuration: Map<String, Any?>, promise: Promise ->
      runOnMain(promise) {
        val enabled = configuration["enabled"] as? Boolean ?: false
        val rawBands = configuration["equalizerDb"] as? List<*>
          ?: throw IllegalArgumentException("equalizerDb must contain five numeric values.")
        require(rawBands.size == 5) { "Exactly five EQ band values are required." }
        val bands = rawBands.map {
          (it as? Number)?.toFloat()
            ?: throw IllegalArgumentException("EQ band values must be numeric.")
        }.toFloatArray()
        val preamp = (configuration["preampDb"] as? Number)?.toFloat() ?: 0f
        val limiter = configuration["limiterEnabled"] as? Boolean ?: true
        val reverb = configuration["reverbPreset"] as? String ?: "off"
        val balance = (configuration["spatialBalance"] as? Number)?.toFloat() ?: 0f
        val spatial = configuration["spatialAudioEnabled"] as? Boolean ?: false
        require(preamp.isFinite()) { "Preamp must be finite." }
        require(bands.all { it.isFinite() }) { "EQ gains must be finite." }
        require(preamp in -12f..6f) { "Preamp must be between -12 and +6 dB." }
        require(bands.all { it in -12f..12f }) { "EQ gains must be between -12 and +12 dB." }
        require(reverb in setOf("off", "room", "studio", "hall")) { "Unsupported reverb preset." }
        require(balance.isFinite() && balance in -1f..1f) { "Spatial balance must be between -1 and +1." }
        audioLabEnabled = enabled
        audioLabBands = bands
        audioLabPreamp = preamp
        audioLabLimiter = limiter
        audioLabReverb = reverb
        audioLabBalance = balance
        audioLabSpatial = spatial
        // Config is stored above and applied when a processor is created;
        // throwing here turned every slider move before/without a deck into
        // a rejected bridge call storm.
        pcmProcessor?.setAudioLab(enabled, bands, preamp, limiter, reverb, balance, spatial)
        incomingPcmProcessor?.setAudioLab(enabled, bands, preamp, limiter, reverb, balance, spatial)
        null
      }
    }

    // Native sleep timer: a JS setTimeout can fire minutes late (or not at
    // all) when the JS thread is frozen screen-off, while native playback
    // keeps going. The main-looper handler here runs regardless.
    AsyncFunction("setSleepTimer") { delayMs: Double?, promise: Promise ->
      runOnMain(promise) {
        sleepTimerRunnable?.let { handler.removeCallbacks(it) }
        sleepTimerRunnable = null
        if (delayMs != null && delayMs.isFinite() && delayMs > 0.0) {
          val runnable = Runnable {
            sleepTimerRunnable = null
            cancelCrossfadeInternal(notifyJs = true)
            player?.pause()
            incomingPlayer?.pause()
            player?.let { emitState(it) }
            if (!released.get()) sendEvent("onSleepTimerFired", emptyMap<String, Any?>())
          }
          sleepTimerRunnable = runnable
          handler.postDelayed(runnable, delayMs.toLong().coerceAtMost(12L * 60L * 60L * 1000L))
        }
        null
      }
    }

    AsyncFunction("release") { promise: Promise ->
      runOnMain(promise) { cancelCrossfadeInternal(); requirePlayer().stop(); emitState(requirePlayer()); null }
    }

    OnDestroy {
      if (Looper.myLooper() == Looper.getMainLooper()) {
        detachModule()
      } else {
        handler.post { detachModule() }
      }
    }
  }

  private fun startMediaLibraryService() {
    // Deliberately no "already started" early return: Media3 can demote
    // the service from foreground while paused (and it can be destroyed
    // on task removal) without this module hearing about it in time, so
    // assuming a previous start still holds left replays unprotected
    // with no media card. Every play/load re-starts it; the service
    // re-promotes itself synchronously in onStartCommand.
    val context = appContext.reactContext?.applicationContext ?: return
    val intent = Intent(context, LumaMediaLibraryService::class.java)
    try {
      // The service promotes itself to foreground synchronously in
      // onStartCommand, satisfying the startForegroundService deadline
      // (previously Media3 foregrounded lazily and Android crashed the
      // app with ForegroundServiceDidNotStartInTimeException).
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
      else context.startService(intent)
    } catch (error: Exception) {
      // Android 12+ throws ForegroundServiceStartNotAllowedException
      // (an IllegalStateException) when an FGS is started from the
      // background without an exemption. Playback itself must not fail
      // because of that: fall back to a plain start (the service can
      // still foreground itself once Media3 posts its notification, and
      // Android Auto binds it directly); the next play/load retries the
      // foreground start.
      try {
        context.startService(intent)
      } catch (_: Exception) {
        // Do not set lastError: JS treats a native error as a stream
        // failure and spends recovery attempts re-resolving a healthy
        // stream. The next foreground play/load retries the start.
      }
    }
  }

  private fun createMediaSource(track: Map<String, Any?>): MediaSource {
    val uri = track["uri"] as? String ?: throw IllegalArgumentException("Track URI is required.")
    val title = track["title"] as? String ?: ""
    val artist = track["artist"] as? String ?: ""
    val headers = (track["headers"] as? Map<*, *>)?.entries
      ?.mapNotNull { (key, value) -> if (key is String && value is String) key to value else null }
      ?.toMap().orEmpty()
    val context = appContext.reactContext?.applicationContext
      ?: throw IllegalStateException("React context is not available.")
    val httpFactory = DefaultHttpDataSource.Factory()
      .setUserAgent("LumaMusic/0.1")
      // Never downgrade https -> http on redirect: stream requests can
      // carry an Authorization header (Muzo key) that must not go cleartext.
      .setAllowCrossProtocolRedirects(false)
      .setDefaultRequestProperties(headers)
    val sourceFactory = DefaultMediaSourceFactory(DefaultDataSource.Factory(context, httpFactory))
    val metadata = MediaMetadata.Builder()
      .setTitle(title)
      .setArtist(artist)
      .setAlbumTitle(track["album"] as? String ?: "LumaMusic")
      .apply {
        (track["artworkUri"] as? String)?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
          ?.let { setArtworkUri(Uri.parse(it)) }
      }
      .build()
    val mediaItem = MediaItem.Builder()
      .setMediaId(track["id"] as? String ?: "")
      .setUri(Uri.parse(uri))
      .setMediaMetadata(metadata)
      .apply {
        (track["mimeType"] as? String)?.substringBefore(";")?.takeIf { it.isNotBlank() }?.let { setMimeType(it) }
      }
      .build()
    return sourceFactory.createMediaSource(mediaItem)
  }

  private fun createPlayer(processor: LumaPcmAudioProcessor, handleAudioFocus: Boolean): ExoPlayer {
    val context = appContext.reactContext?.applicationContext
      ?: throw IllegalStateException("React context is not available.")
    return ExoPlayer.Builder(context, LumaRenderersFactory(context, processor))
      .setLoadControl(LumaSharedPlayer.fastStartLoadControl())
      .setLooper(Looper.getMainLooper())
      .build().apply {
        // Keep CPU/Wi-Fi awake while streaming screen-off; without a wake
        // mode Android can stall network playback once the device sleeps.
        setWakeMode(C.WAKE_MODE_NETWORK)
        // Same becoming-noisy pause as the main deck: after promotion this
        // deck IS the main deck, and mid-crossfade an unplug must not
        // leave the incoming track playing through the speaker.
        setHandleAudioBecomingNoisy(true)
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build(),
          handleAudioFocus
        )
        addListener(object : Player.Listener {
          override fun onPlayerError(error: PlaybackException) {
            // Once promoted, this deck is the main player and
            // sharedPlayerListener reports its errors; handling them here
            // too would emit every error twice.
            if (this@apply === incomingPlayer) {
              // Incoming deck failed: cancel the fade/preload and restore
              // the outgoing deck to full volume. JS still marks this
              // preload ready, so tell it — otherwise it tries to fade into
              // a dead deck and the next intro is eaten at volume 0.
              cancelCrossfadeInternal(notifyJs = true)
              player?.let { emitState(it) }
            }
          }
        })
      }
  }

  /**
   * Bound muted analysis: the BPM detector needs ~8s of audio and keeps a
   * 12s window, so 16s wall-clock (buffering included) is enough. Pausing
   * (not seeking) keeps the measured BPM/energy readable in state until
   * startCrossfade seeks back to the plan offset.
   */
  private fun scheduleAnalysisStop(deck: ExoPlayer) {
    analysisStopRunnable?.let { handler.removeCallbacks(it) }
    val runnable = object : Runnable {
      override fun run() {
        if (!incomingAnalysing || incomingPlayer !== deck || crossfadeActive) return
        if (player?.playWhenReady != true) {
          // Outgoing paused: analysis is paused too; check again later
          // instead of ending the window before enough audio was heard.
          handler.postDelayed(this, 5_000L)
          return
        }
        incomingAnalysing = false
        deck.pause()
        player?.let { emitState(it) }
      }
    }
    analysisStopRunnable = runnable
    handler.postDelayed(runnable, ANALYSIS_WINDOW_MS)
  }

  private fun stopAnalysis() {
    incomingAnalysing = false
    analysisStopRunnable?.let { handler.removeCallbacks(it) }
    analysisStopRunnable = null
  }

  private fun discardIncomingPlayer() {
    handler.removeCallbacks(crossfadeEmitter)
    stopAnalysis()
    crossfadeWaitingForBeat = false
    incomingPlayer?.let { it.pause(); it.release() }
    incomingPlayer = null
    incomingPcmProcessor = null
    incomingTrackId = null
    incomingDurationSeconds = 0.0
    crossfadeActive = false
    crossfadeProgressMs = 0L
    crossfadeDurationMs = 0L
    crossfadeStartPositionMs = 0L
    crossfadeBeatDurationMs = 0L
    crossfadeBeatDeadlineMs = 0L
    crossfadeStallDeadlineMs = 0L
    planCurve = "equalPower"
    planTempoStretch = 1.0
    planBassSwapDb = 0.0
    planBeatAlign = true
    planIncomingOffsetMs = 0L
    restoreAudioLabEq()
  }

  /** Re-apply the user's Audio Lab EQ, undoing any Automix bass swap. */
  private fun restoreAudioLabEq() {
    pcmProcessor?.setAudioLab(audioLabEnabled, audioLabBands, audioLabPreamp, audioLabLimiter, audioLabReverb, audioLabBalance, audioLabSpatial)
    incomingPcmProcessor?.setAudioLab(audioLabEnabled, audioLabBands, audioLabPreamp, audioLabLimiter, audioLabReverb, audioLabBalance, audioLabSpatial)
  }

  /**
   * Execute the Automix plan at [progress]: tempo ramp for the incoming
   * deck and bass EQ swap (outgoing low bands cut after the midpoint,
   * incoming held back before it). Deterministic; no decisions here.
   */
  private fun applyAutomixPlanAt(progress: Float, outgoing: ExoPlayer, incoming: ExoPlayer) {
    if (planTempoStretch != 1.0) {
      val ratio = planTempoStretch + (1.0 - planTempoStretch) * progress
      incoming.setPlaybackSpeed((outgoing.playbackParameters.speed * ratio).toFloat())
    }
    if (planBassSwapDb > 0.0) {
      val swap = if (progress < 0.5f) 0.0 else minOf(1.0, (progress - 0.5) * 4.0)
      val outgoingCut = (-planBassSwapDb * swap).toFloat()
      val incomingCut = (-planBassSwapDb * (1.0 - swap)).toFloat()
      fun bandsWithBassCut(cutDb: Float): FloatArray = FloatArray(5) { index ->
        val base = if (audioLabEnabled) audioLabBands[index] else 0f
        if (index <= 1) (base + cutDb).coerceIn(-12f, 12f) else base
      }
      // EQ must be enabled for the swap to be audible even if the user's
      // own EQ is off; restoreAudioLabEq() puts their settings back.
      pcmProcessor?.setAudioLab(true, bandsWithBassCut(outgoingCut), audioLabPreamp, audioLabLimiter, audioLabReverb, audioLabBalance, audioLabSpatial)
      incomingPcmProcessor?.setAudioLab(true, bandsWithBassCut(incomingCut), audioLabPreamp, audioLabLimiter, audioLabReverb, audioLabBalance, audioLabSpatial)
    }
  }

  /**
   * Cancel any preload/crossfade and restore the main deck to full volume.
   * Every path that discards the incoming deck (queue edit via prepareNext,
   * seek, load, incoming error/stall, JS cancelCrossfade) goes through here
   * so the outgoing deck is never left at partial crossfade volume.
   */
  private fun cancelCrossfadeInternal(notifyJs: Boolean = false) {
    handler.removeCallbacks(crossfadeEmitter)
    val cancelledTrackId = incomingTrackId
    if (crossfadeActive || incomingPlayer != null) player?.volume = userVolume
    discardIncomingPlayer()
    if (notifyJs && cancelledTrackId != null && !released.get()) {
      sendEvent("onCrossfadeCancelled", mapOf("trackId" to cancelledTrackId))
    }
  }

  /** Resume a paused crossfade: both decks playing, waits re-armed, emitter running. */
  private fun resumeCrossfade() {
    if (!crossfadeActive || released.get()) return
    // During beat alignment the incoming deck must stay paused at its
    // offset; the emitter starts it when the beat arrives.
    if (!crossfadeWaitingForBeat) incomingPlayer?.play()
    crossfadeStallDeadlineMs = 0L
    if (crossfadeProgressMs == 0L && crossfadeBeatDurationMs > 0L) {
      // Paused time must not count against beat alignment.
      crossfadeBeatDeadlineMs = SystemClock.elapsedRealtime() +
        crossfadeBeatDurationMs + LumaCrossfadeGuard.BEAT_ALIGNMENT_SLACK_MS
    }
    handler.removeCallbacks(crossfadeEmitter)
    handler.post(crossfadeEmitter)
  }

  private fun promoteIncomingPlayer() {
    handler.removeCallbacks(crossfadeEmitter)
    val outgoing = player ?: return cancelCrossfadeInternal()
    val incoming = incomingPlayer ?: return
    val promotedId = incomingTrackId ?: return cancelCrossfadeInternal()
    val promotedProcessor = incomingPcmProcessor ?: return cancelCrossfadeInternal()
    // Preserve everything the main deck had that the incoming deck was
    // created without: playback rate, audio-focus handling (incoming decks
    // are created with handleAudioFocus = false so they cannot steal focus
    // mid-fade), the state listener, and play/pause intent.
    incoming.setPlaybackSpeed(outgoing.playbackParameters.speed)
    incoming.setAudioAttributes(
      AudioAttributes.Builder()
        .setUsage(C.USAGE_MEDIA)
        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
        .build(),
      true
    )
    outgoing.removeListener(sharedPlayerListener)
    incoming.removeListener(sharedPlayerListener)
    incoming.addListener(sharedPlayerListener)
    incoming.volume = userVolume
    incoming.playWhenReady = outgoing.playWhenReady
    player = incoming
    pcmProcessor = promotedProcessor
    LumaSharedPlayer.replace(incoming, promotedProcessor)
    LumaMediaLibraryService.updatePlayer(incoming)
    activeTrackId = promotedId
    restoreAudioLabEq()
    catalogDurationSeconds = incomingDurationSeconds
    lastError = null
    incomingPlayer = null
    incomingPcmProcessor = null
    incomingTrackId = null
    incomingDurationSeconds = 0.0
    crossfadeActive = false
    crossfadeWaitingForBeat = false
    stopAnalysis()
    crossfadeProgressMs = 0L
    crossfadeDurationMs = 0L
    crossfadeStartPositionMs = 0L
    crossfadeBeatDurationMs = 0L
    crossfadeBeatDeadlineMs = 0L
    crossfadeStallDeadlineMs = 0L
    planCurve = "equalPower"
    planTempoStretch = 1.0
    planBassSwapDb = 0.0
    planBeatAlign = true
    planIncomingOffsetMs = 0L
    outgoing.pause()
    outgoing.release()
    emitState(incoming)
    sendEvent("onCrossfadeComplete", mapOf(
      "trackId" to promotedId,
      // Position the incoming deck had already reached during the fade;
      // JS must keep it, never reset/reload to the beginning.
      "positionSeconds" to incoming.currentPosition.coerceAtLeast(0L) / 1000.0
    ))
  }

  private fun <T> runOnMain(promise: Promise, action: () -> T) {
    handler.post {
      try {
        promise.resolve(action())
      } catch (error: Throwable) {
        promise.reject("E_LUMA_AUDIO", error.message ?: "Native audio operation failed.", error)
      }
    }
  }

  private fun requirePlayer(): ExoPlayer =
    player ?: throw IllegalStateException("Native audio engine has not been initialized.")

  private fun stateMap(current: ExoPlayer?): Map<String, Any?> {
    if (current == null) return mapOf(
      "trackId" to activeTrackId, "isPlaying" to false, "playWhenReady" to false,
      "playbackSuppressionReason" to Player.PLAYBACK_SUPPRESSION_REASON_NONE, "isBuffering" to false,
      "positionSeconds" to 0.0, "durationSeconds" to 0.0, "bufferedSeconds" to 0.0,
      "playbackRate" to 1.0, "error" to lastError, "isEnded" to false, "decodedAudioFormat" to pcmProcessor?.getDecodedAudioFormat(),
      "estimatedBpm" to pcmProcessor?.getEstimatedBpm(),
      "incomingEstimatedBpm" to incomingPcmProcessor?.getEstimatedBpm(),
      "estimatedEnergy" to pcmProcessor?.getEstimatedEnergy(),
      "incomingEstimatedEnergy" to incomingPcmProcessor?.getEstimatedEnergy(),
      // Incoming deck during Automix so UI switches title/artwork/lyrics
      // at fade start, not after the whole blend.
      "incomingTrackId" to incomingTrackId,
      "incomingPositionSeconds" to if (crossfadeActive) (incomingPlayer?.currentPosition?.coerceAtLeast(0L) ?: 0L) / 1000.0 else 0.0,
      "incomingDurationSeconds" to if (crossfadeActive) incomingDurationSeconds else 0.0
    )
    val duration = current.duration.takeIf { it != C.TIME_UNSET && it > 0L }
      ?: (catalogDurationSeconds * 1000.0).toLong()
    return mapOf(
      "trackId" to activeTrackId,
      "isPlaying" to current.isPlaying,
      // JS reconciles playback intent from playWhenReady: an external
      // pause (session/headset/noisy) flips it, while audio-focus
      // suppression leaves it true with isPlaying false.
      "playWhenReady" to current.playWhenReady,
      "playbackSuppressionReason" to current.playbackSuppressionReason,
      // ExoPlayer can briefly report IDLE between setMediaSource() and
      // entering BUFFERING. If playWhenReady is armed, keep the UI in its
      // loading state instead of presenting a false paused state.
      "isBuffering" to (
        current.playbackState == Player.STATE_BUFFERING ||
          (current.playWhenReady && current.playbackState == Player.STATE_IDLE)
      ),
      "positionSeconds" to current.currentPosition.coerceAtLeast(0L) / 1000.0,
      "durationSeconds" to duration / 1000.0,
      "bufferedSeconds" to current.bufferedPosition.coerceAtLeast(0L) / 1000.0,
      "playbackRate" to current.playbackParameters.speed.toDouble(),
      "error" to lastError,
      // While a crossfade is active the outgoing deck ending is expected;
      // reporting isEnded made JS advance/reload the incoming track from 0
      // (buffer + restart at the switch). Native promotes instead.
      "isEnded" to (current.playbackState == Player.STATE_ENDED && !crossfadeActive),
      "decodedAudioFormat" to pcmProcessor?.getDecodedAudioFormat(),
      "estimatedBpm" to pcmProcessor?.getEstimatedBpm(),
      "incomingEstimatedBpm" to incomingPcmProcessor?.getEstimatedBpm(),
      "estimatedEnergy" to pcmProcessor?.getEstimatedEnergy(),
      "incomingEstimatedEnergy" to incomingPcmProcessor?.getEstimatedEnergy(),
      // Same incoming-deck fields as the null branch: without them JS
      // never saw the fade in state, so progress/lyrics stayed on the
      // outgoing song for the whole Automix blend.
      "incomingTrackId" to incomingTrackId,
      "incomingPositionSeconds" to if (crossfadeActive) (incomingPlayer?.currentPosition?.coerceAtLeast(0L) ?: 0L) / 1000.0 else 0.0,
      "incomingDurationSeconds" to if (crossfadeActive) incomingDurationSeconds else 0.0
    )
  }

  /**
   * Everything in stateMap() that matters while paused, with position rounded
   * to whole seconds so a paused seek still counts as a change but a static
   * paused position does not re-emit forever.
   */
  private fun stateSignature(current: ExoPlayer): String = listOf(
    activeTrackId,
    current.playbackState,
    current.currentPosition.coerceAtLeast(0L) / 1_000L,
    current.playWhenReady,
    current.isPlaying,
    current.duration,
    current.playbackParameters.speed,
    lastError,
    pcmProcessor?.getEstimatedBpm(),
    incomingPcmProcessor?.getEstimatedBpm(),
    pcmProcessor?.getDecodedAudioFormat(),
  ).joinToString("|")

  private fun emitState(current: ExoPlayer) {
    if (released.get()) return
    lastEmittedSignature = stateSignature(current)
    sendEvent("onStateChange", stateMap(current))
  }

  /**
   * The MediaLibraryService owns the shared player's lifetime. Destroying the
   * React Native runtime must not tear down playback while Android Auto is active.
   */
  private fun detachModule() {
    if (!released.compareAndSet(false, true)) return
    handler.removeCallbacks(progressEmitter)
    LumaMediaLibraryService.setTrackRequestListener(null)
    LumaMediaLibraryService.setTransportControlListener(null)
    LumaMediaLibraryService.setServiceDestroyedListener(null)
    cancelCrossfadeInternal()
    player?.removeListener(sharedPlayerListener)
    player = null
    pcmProcessor = null
    LumaSharedPlayer.detachModule()
  }

  private companion object {
    /** Paused/idle heartbeat: slow enough to not spam JS, fast enough to self-heal state. */
    const val PAUSED_HEARTBEAT_MS = 2_000L
    /** Muted incoming analysis window; detector needs ~8s, keeps 12s. */
    const val ANALYSIS_WINDOW_MS = 16_000L
  }
}
