import {
  planTransitionWithRules,
  validateTransitionPlan,
  type TrackAudioFeatures,
  type TransitionPlan
} from "./automix";
import { getOpenRouterApiKey } from "./openRouterKeyStore";

/**
 * Optional AI transition planner (OpenRouter, BYOK).
 *
 * The AI never hears or mixes audio. It receives the two songs' features
 * (BPM / key / energy / duration / genre) and returns a TransitionPlan as
 * JSON; the native engine executes the validated plan deterministically.
 * No key, AI disabled, timeout, HTTP error, or invalid JSON all fall back
 * to the rule planner — Automix works fully without AI.
 */

export const AUTOMIX_AI_TIMEOUT_MS = 4_000;
export const DEFAULT_AUTOMIX_AI_MODEL = "openai/gpt-4o-mini";

const SYSTEM_PROMPT = [
  "You are a DJ transition planner. Given two songs' features, reply with ONLY a JSON object:",
  '{"incomingStartOffsetSeconds":number,"durationSeconds":number,"tempoStretchRatio":number,',
  '"curve":"equalPower"|"smooth"|"linear","bassSwapDb":number,"beatAlign":boolean,"rationale":string}',
  "Constraints: durationSeconds 6-12, tempoStretchRatio 0.92-1.08 (1 = no stretch),",
  "incomingStartOffsetSeconds 0-30, bassSwapDb 0-12. Beatmatch when BPMs are close,",
  "shorten the blend when keys clash, swap bass on energetic transitions."
].join(" ");

function featureSummary(features: TrackAudioFeatures): Record<string, unknown> {
  return {
    title: features.title ?? null,
    artist: features.artist ?? null,
    genre: features.genre ?? null,
    durationSeconds: features.durationSeconds ?? null,
    bpm: features.bpm ?? null,
    musicalKey: features.musicalKey ?? null,
    energy: features.energy ?? null
  };
}

/** Extract the first JSON object from a model reply (tolerates code fences). */
export function parseAiPlanJson(content: unknown): unknown {
  if (typeof content !== "string") return null;
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(content.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function planTransition(args: {
  outgoing: TrackAudioFeatures;
  incoming: TrackAudioFeatures;
  preferredDurationSeconds?: number;
  aiEnabled: boolean;
  aiModel?: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  getApiKey?: () => Promise<string | null>;
  timeoutMs?: number;
}): Promise<TransitionPlan> {
  const rulePlan = planTransitionWithRules(args);
  if (!args.aiEnabled) return rulePlan;
  try {
    const apiKey = await (args.getApiKey ?? getOpenRouterApiKey)();
    if (!apiKey) return rulePlan;
    const fetchImpl = args.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), args.timeoutMs ?? AUTOMIX_AI_TIMEOUT_MS);
    try {
      const response = await fetchImpl("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-Title": "LumaMusic Automix"
        },
        body: JSON.stringify({
          model: args.aiModel?.trim() || DEFAULT_AUTOMIX_AI_MODEL,
          temperature: 0.2,
          max_tokens: 220,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                outgoing: featureSummary(args.outgoing),
                incoming: featureSummary(args.incoming),
                preferredDurationSeconds: args.preferredDurationSeconds ?? 8
              })
            }
          ]
        })
      });
      if (!response.ok) return rulePlan;
      const payload = (await response.json()) as {
        choices?: { message?: { content?: unknown } }[];
      };
      const parsed = parseAiPlanJson(payload.choices?.[0]?.message?.content);
      if (!parsed || typeof parsed !== "object") return rulePlan;
      // AI output is untrusted: clamp every field into the safe envelope.
      return validateTransitionPlan({ ...(parsed as Record<string, unknown>), source: "ai" }, args);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return rulePlan;
  }
}
