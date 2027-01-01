/**
 * Automix transition planning.
 *
 * Architecture (explicit): a planner — the deterministic rule planner by
 * default, or an optional BYOK AI planner — receives the two songs'
 * features (BPM / key / energy / duration / genre when known) and returns a
 * TransitionPlan. The native engine executes that plan deterministically;
 * it never asks the AI anything during playback. Every plan, AI or rule,
 * passes through validateTransitionPlan(), which clamps every field to a
 * safe range, so a malformed or hostile AI response cannot produce a
 * dangerous transition (no extreme rates, no huge EQ boosts, no offsets
 * past the intro).
 */

export type AutomixCurve = "equalPower" | "smooth" | "linear";

export type TrackAudioFeatures = {
  title?: string;
  artist?: string;
  genre?: string;
  durationSeconds?: number | null;
  /** Beats per minute when analysed or provided by metadata. */
  bpm?: number | null;
  /** Musical key, e.g. "A minor", "F# major", or Camelot "8A"/"11B". */
  musicalKey?: string | null;
  /** 0..1 perceived energy when known. */
  energy?: number | null;
};

export type TransitionPlan = {
  /** Seconds into the incoming track where it starts (skip a quiet intro). */
  incomingStartOffsetSeconds: number;
  /** Crossfade length, 6–12s. */
  durationSeconds: number;
  /**
   * Incoming tempo multiplier at transition start, ramped back to 1.0 by
   * the end. 1 = no stretch. Clamped to ±8% — beyond that pitch/tempo
   * artifacts are audible even with Media3 pitch correction.
   */
  tempoStretchRatio: number;
  curve: AutomixCurve;
  /** Bass EQ swap depth in dB: outgoing bass cut / incoming bass held back, swapped mid-fade. 0 = off. */
  bassSwapDb: number;
  /** Align the fade start to the next beat/phrase boundary when BPM is known. */
  beatAlign: boolean;
  /** Which planner produced this plan (for honest UI copy / debugging). */
  source: "rules" | "ai";
  /** Short human-readable reason, shown in settings/debug only. */
  rationale: string;
};

export const AUTOMIX_LIMITS = {
  minDurationSeconds: 6,
  maxDurationSeconds: 12,
  maxStartOffsetSeconds: 30,
  minTempoStretchRatio: 0.92,
  maxTempoStretchRatio: 1.08,
  maxBassSwapDb: 12
} as const;

const clamp = (value: number, min: number, max: number, fallback: number): number =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function sanitizeBpm(bpm: number | null | undefined): number | null {
  return typeof bpm === "number" && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240 ? bpm : null;
}

export function sanitizeEnergy(energy: number | null | undefined): number | null {
  return typeof energy === "number" && Number.isFinite(energy) ? clamp(energy, 0, 1, 0) : null;
}

/**
 * Tempo ratio to bring `incomingBpm` to `outgoingBpm`, folding half/double
 * time (70 vs 140 BPM is already beat-compatible). Returns 1 when either
 * tempo is unknown or the required stretch exceeds the safe ±8% window —
 * forcing a bigger stretch sounds worse than an honest crossfade.
 */
export function tempoStretchFor(outgoingBpm: number | null | undefined, incomingBpm: number | null | undefined): number {
  const out = sanitizeBpm(outgoingBpm);
  const inc = sanitizeBpm(incomingBpm);
  if (!out || !inc) return 1;
  let ratio = out / inc;
  while (ratio > 1.5) ratio /= 2;
  while (ratio < 0.75) ratio *= 2;
  if (ratio < AUTOMIX_LIMITS.minTempoStretchRatio || ratio > AUTOMIX_LIMITS.maxTempoStretchRatio) return 1;
  return ratio;
}

const CAMELOT: Record<string, string> = {
  "g# minor": "1A", "ab minor": "1A", "b major": "1B",
  "d# minor": "2A", "eb minor": "2A", "f# major": "2B", "gb major": "2B",
  "a# minor": "3A", "bb minor": "3A", "c# major": "3B", "db major": "3B",
  "f minor": "4A", "g# major": "4B", "ab major": "4B",
  "c minor": "5A", "d# major": "5B", "eb major": "5B",
  "g minor": "6A", "a# major": "6B", "bb major": "6B",
  "d minor": "7A", "f major": "7B",
  "a minor": "8A", "c major": "8B",
  "e minor": "9A", "g major": "9B",
  "b minor": "10A", "d major": "10B",
  "f# minor": "11A", "gb minor": "11A", "a major": "11B",
  "c# minor": "12A", "db minor": "12A", "e major": "12B"
};

export function toCamelot(key: string | null | undefined): string | null {
  if (!key || typeof key !== "string") return null;
  const trimmed = key.trim();
  if (/^(1[0-2]|[1-9])[AB]$/i.test(trimmed)) return trimmed.toUpperCase();
  return CAMELOT[trimmed.toLowerCase()] ?? null;
}

/** 1 = harmonically compatible (same/adjacent Camelot), 0 = clash, null = unknown. */
export function keyCompatibility(a: string | null | undefined, b: string | null | undefined): number | null {
  const ca = toCamelot(a);
  const cb = toCamelot(b);
  if (!ca || !cb) return null;
  const na = parseInt(ca, 10);
  const nb = parseInt(cb, 10);
  const distance = Math.min(Math.abs(na - nb), 12 - Math.abs(na - nb));
  if (distance === 0) return 1;
  if (distance === 1 && ca.slice(-1) === cb.slice(-1)) return 0.85;
  if (distance === 1) return 0.6;
  return Math.max(0, 0.5 - distance * 0.15);
}

/**
 * Deterministic rule planner. Same inputs → same plan, always. This is the
 * default and the fallback whenever the AI planner is off, keyless, slow,
 * or returns something invalid.
 */
export function planTransitionWithRules(args: {
  outgoing: TrackAudioFeatures;
  incoming: TrackAudioFeatures;
  preferredDurationSeconds?: number;
}): TransitionPlan {
  const { outgoing, incoming } = args;
  const preferred = clamp(args.preferredDurationSeconds ?? 8, AUTOMIX_LIMITS.minDurationSeconds, AUTOMIX_LIMITS.maxDurationSeconds, 8);
  const outBpm = sanitizeBpm(outgoing.bpm);
  const incBpm = sanitizeBpm(incoming.bpm);
  const stretch = tempoStretchFor(outBpm, incBpm);
  const keyScore = keyCompatibility(outgoing.musicalKey, incoming.musicalKey);
  const outEnergy = sanitizeEnergy(outgoing.energy);
  const incEnergy = sanitizeEnergy(incoming.energy);
  const energyDelta = outEnergy !== null && incEnergy !== null ? Math.abs(outEnergy - incEnergy) : null;

  // Compatible tempo+key earns a long blend; a clash gets a shorter,
  // cleaner hand-off so the two keys don't grind against each other.
  let duration = preferred;
  if (stretch !== 1 && (keyScore === null || keyScore >= 0.6)) duration = Math.min(AUTOMIX_LIMITS.maxDurationSeconds, preferred + 2);
  if (keyScore !== null && keyScore < 0.35) duration = Math.max(AUTOMIX_LIMITS.minDurationSeconds, preferred - 2);
  if (energyDelta !== null && energyDelta > 0.45) duration = Math.max(AUTOMIX_LIMITS.minDurationSeconds, duration - 1);

  const incomingDuration = incoming.durationSeconds;
  const maxOffset = typeof incomingDuration === "number" && Number.isFinite(incomingDuration) && incomingDuration > 60
    ? Math.min(AUTOMIX_LIMITS.maxStartOffsetSeconds, incomingDuration / 8)
    : 0;

  return validateTransitionPlan({
    // Only skip intro when we know the track is long enough to spare it;
    // a wrong guess here eats the hook, so stay conservative.
    incomingStartOffsetSeconds: maxOffset > 0 && incEnergy !== null && incEnergy > 0.65 ? Math.min(8, maxOffset) : 0,
    durationSeconds: duration,
    tempoStretchRatio: stretch,
    curve: keyScore !== null && keyScore < 0.35 ? "smooth" : "equalPower",
    bassSwapDb: outBpm && incBpm ? 9 : 6,
    beatAlign: Boolean(outBpm),
    source: "rules",
    rationale: !outBpm || !incBpm
      ? "Timed crossfade (tempo unknown)"
      : stretch !== 1
        ? `Beatmatched ${Math.round(incBpm)}→${Math.round(outBpm)} BPM`
        : `Crossfade at ${Math.round(outBpm)} BPM`
  }, args);
}

/**
 * Validate + clamp ANY plan (especially AI output) into the safe envelope.
 * Unknown fields are dropped; non-finite numbers fall back to rule-plan
 * values. The engine only ever executes the output of this function.
 */
export function validateTransitionPlan(
  raw: unknown,
  context: { outgoing: TrackAudioFeatures; incoming: TrackAudioFeatures; preferredDurationSeconds?: number }
): TransitionPlan {
  const fallback = {
    incomingStartOffsetSeconds: 0,
    durationSeconds: clamp(context.preferredDurationSeconds ?? 8, AUTOMIX_LIMITS.minDurationSeconds, AUTOMIX_LIMITS.maxDurationSeconds, 8),
    tempoStretchRatio: 1,
    curve: "equalPower" as AutomixCurve,
    bassSwapDb: 0,
    beatAlign: Boolean(sanitizeBpm(context.outgoing.bpm))
  };
  const plan = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (value: unknown): number => (typeof value === "number" ? value : Number.NaN);
  const incomingDuration = context.incoming.durationSeconds;
  const offsetCap = typeof incomingDuration === "number" && Number.isFinite(incomingDuration) && incomingDuration > 0
    ? Math.min(AUTOMIX_LIMITS.maxStartOffsetSeconds, Math.max(0, incomingDuration - 30))
    : AUTOMIX_LIMITS.maxStartOffsetSeconds;
  const curve = plan.curve === "smooth" || plan.curve === "linear" || plan.curve === "equalPower"
    ? plan.curve
    : fallback.curve;
  // Tempo math is deterministic, not a planner opinion: when both BPMs are
  // measured, the stretch is exactly the ratio that beatmatches them
  // (within ±8%, else 1) and the fade aligns to the outgoing beat. An AI
  // plan may choose duration/curve/bass/offset, never a wrong stretch.
  const outBpm = sanitizeBpm(context.outgoing.bpm);
  const incBpm = sanitizeBpm(context.incoming.bpm);
  const knownTempos = outBpm !== null && incBpm !== null;
  return {
    incomingStartOffsetSeconds: clamp(num(plan.incomingStartOffsetSeconds), 0, offsetCap, fallback.incomingStartOffsetSeconds),
    durationSeconds: clamp(num(plan.durationSeconds), AUTOMIX_LIMITS.minDurationSeconds, AUTOMIX_LIMITS.maxDurationSeconds, fallback.durationSeconds),
    tempoStretchRatio: knownTempos
      ? tempoStretchFor(outBpm, incBpm)
      : clamp(num(plan.tempoStretchRatio), AUTOMIX_LIMITS.minTempoStretchRatio, AUTOMIX_LIMITS.maxTempoStretchRatio, 1),
    curve,
    bassSwapDb: clamp(num(plan.bassSwapDb), 0, AUTOMIX_LIMITS.maxBassSwapDb, fallback.bassSwapDb),
    // No outgoing tempo = nothing to align to, whatever the plan claims.
    beatAlign: outBpm !== null,
    source: plan.source === "ai" ? "ai" : "rules",
    rationale: typeof plan.rationale === "string" ? plan.rationale.slice(0, 120) : ""
  };
}

/**
 * How much outgoing track must remain when the transition is triggered:
 * the plan's own duration (which may differ from the user's preferred
 * blend length — triggering on the preference truncated or padded the
 * fade) plus up to one beat of alignment wait, during which the incoming
 * deck stays paused at its start offset so its intro is not consumed.
 */
export function automixTriggerDurationSeconds(
  plan: Pick<TransitionPlan, "durationSeconds" | "beatAlign">,
  outgoingBpm: number | null | undefined
): number {
  const bpm = sanitizeBpm(outgoingBpm);
  const beatAllowance = plan.beatAlign && bpm ? Math.min(1, 60 / bpm) : 0;
  return plan.durationSeconds + beatAllowance;
}

/** Volume levels for a curve at progress 0..1. Equal-power keeps perceived loudness constant. */
export function automixLevels(curve: AutomixCurve, progress: number): { outgoing: number; incoming: number } {
  const p = clamp(progress, 0, 1, 0);
  if (curve === "linear") return { outgoing: 1 - p, incoming: p };
  if (curve === "smooth") {
    const s = p * p * (3 - 2 * p);
    return { outgoing: Math.cos((s * Math.PI) / 2), incoming: Math.sin((s * Math.PI) / 2) };
  }
  return { outgoing: Math.cos((p * Math.PI) / 2), incoming: Math.sin((p * Math.PI) / 2) };
}

/** Incoming tempo multiplier at a point in the transition: stretch → 1.0. */
export function tempoStretchAt(plan: TransitionPlan, progress: number): number {
  const p = clamp(progress, 0, 1, 0);
  return plan.tempoStretchRatio + (1 - plan.tempoStretchRatio) * p;
}

/**
 * Bass EQ swap: before the midpoint the outgoing track keeps the bass and
 * the incoming is held back; after it they swap. Returns dB offsets for the
 * low bands of each deck.
 */
export function bassSwapAt(plan: TransitionPlan, progress: number): { outgoingDb: number; incomingDb: number } {
  const p = clamp(progress, 0, 1, 0);
  const depth = clamp(plan.bassSwapDb, 0, AUTOMIX_LIMITS.maxBassSwapDb, 0);
  if (depth === 0) return { outgoingDb: 0, incomingDb: 0 };
  const swap = p < 0.5 ? 0 : Math.min(1, (p - 0.5) * 4); // quick swap just past midpoint
  return { outgoingDb: -depth * swap + 0, incomingDb: -depth * (1 - swap) + 0 };
}

export type AutomixPhase = "idle" | "preloaded" | "aligning" | "mixing" | "promoted" | "cancelled";
export type AutomixEvent =
  | "preloadReady" | "startRequested" | "beatReached" | "progressComplete"
  | "pause" | "resume" | "next" | "seek" | "queueChanged" | "error" | "reset";

/**
 * Transition state machine. Pause during mixing holds the mix (both decks
 * pause together natively); next/seek/queue edits cancel to a clean state
 * with outgoing volume restored by the native cancel path.
 */
export function automixTransition(phase: AutomixPhase, event: AutomixEvent): AutomixPhase {
  switch (event) {
    case "reset": return "idle";
    case "next": case "seek": case "queueChanged": case "error":
      return phase === "idle" ? "idle" : "cancelled";
    case "pause": case "resume":
      return phase; // held, not cancelled — native pauses both decks
    case "preloadReady":
      return phase === "idle" || phase === "cancelled" || phase === "promoted" ? "preloaded" : phase;
    case "startRequested":
      return phase === "preloaded" ? "aligning" : phase;
    case "beatReached":
      return phase === "aligning" ? "mixing" : phase;
    case "progressComplete":
      return phase === "mixing" || phase === "aligning" ? "promoted" : phase;
    default:
      return phase;
  }
}
