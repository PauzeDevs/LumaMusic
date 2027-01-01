/**
 * Client-side timelapse/timeline for import & login requests routed
 * through the website. Steps are timestamped locally (device clock) and
 * kept only in the on-device import history — nothing is sent to a
 * server, and codes/tokens/links are never recorded (only the service
 * name and counts).
 */

export type ImportTimelineStep = {
  /** Stable step id, e.g. "started", "callback", "handoff", "matched". */
  id: string;
  label: string;
  /** Epoch ms on the device when the step happened. */
  at: number;
};

export function timelineStep(id: string, label: string, at: number = Date.now()): ImportTimelineStep {
  return { id: id.slice(0, 40), label: label.slice(0, 120), at: Number.isFinite(at) ? at : Date.now() };
}

/** Append a step, replacing any earlier step with the same id. */
export function appendTimelineStep(
  steps: readonly ImportTimelineStep[],
  step: ImportTimelineStep
): ImportTimelineStep[] {
  return [...steps.filter((existing) => existing.id !== step.id), step]
    .sort((a, b) => a.at - b.at)
    .slice(-12);
}

/** "+0.0s" / "+12.4s" offset from the first step, for the timelapse UI. */
export function timelineOffsetLabel(steps: readonly ImportTimelineStep[], step: ImportTimelineStep): string {
  const first = steps[0]?.at ?? step.at;
  const seconds = Math.max(0, (step.at - first) / 1000);
  return `+${seconds.toFixed(1)}s`;
}

export function sanitizeTimeline(value: unknown): ImportTimelineStep[] {
  if (!Array.isArray(value)) return [];
  const steps: ImportTimelineStep[] = [];
  for (const item of value.slice(0, 24)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.label !== "string") continue;
    const at = Number(record.at);
    if (!Number.isFinite(at) || at <= 0) continue;
    steps.push(timelineStep(record.id, record.label, at));
  }
  return steps.sort((a, b) => a.at - b.at).slice(-12);
}
