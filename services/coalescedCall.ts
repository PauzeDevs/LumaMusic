/**
 * Latest-wins coalescing for high-frequency UI updates (EQ/DSP slider drags).
 *
 * A PanResponder drag fires 60-120 move events per second. Forwarding every
 * one across the native bridge (and into a zustand store + persistence)
 * floods the Android main thread with queued bridge calls while the audio
 * renderer is also trying to work — the reported Audio Lab crash/ANR path.
 * This keeps at most one call in flight per window, always with the newest
 * value, and `flush()` guarantees the final value is delivered on release.
 */
export type CoalescedCall<T> = {
  push: (value: T) => void;
  flush: () => void;
  cancel: () => void;
};

export function createCoalescedCall<T>(
  deliver: (value: T) => void,
  windowMs = 80
): CoalescedCall<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { value: T } | null = null;
  let lastDeliveredAt = 0;

  const deliverPending = () => {
    timer = null;
    if (!pending) return;
    const { value } = pending;
    pending = null;
    lastDeliveredAt = Date.now();
    deliver(value);
  };

  return {
    push(value: T) {
      pending = { value };
      if (timer) return;
      const elapsed = Date.now() - lastDeliveredAt;
      if (elapsed >= windowMs) {
        deliverPending();
      } else {
        timer = setTimeout(deliverPending, windowMs - elapsed);
      }
    },
    flush() {
      if (timer) clearTimeout(timer);
      deliverPending();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    }
  };
}
