// Admin sender for LumaMusic push notifications.
//
// Hardening vs. the original version:
// - constant-time admin-secret comparison, no wildcard CORS (this endpoint
//   is called by the owner with curl/scripts, never by browsers)
// - request body + data payload size caps
// - required Idempotency-Key: a retried request returns the recorded result
//   instead of notifying every device again
// - stale registrations pruned before sending; DeviceNotRegistered tokens
//   deleted from Expo ticket responses
// - recipients paginated (PostgREST silently caps a plain select at 1000
//   rows) with an overall recipient cap
// - "accepted" counts only Expo tickets with status "ok" (previously the
//   whole batch was counted even when every ticket was an error)
// - internal error details are not echoed to the caller
// - per-batch Expo timeout, and a crashed send does not wedge its
//   Idempotency-Key forever: a "failed" row (nothing was sent yet on
//   that path) or a "sending" row with no heartbeat for 10 minutes can
//   be reclaimed by a retry with the same key. Live sends heartbeat
//   created_at after every batch so they never look stale.
//
// OWNER STEP: this file is repo code only. Deploy it
// (supabase functions deploy send-notification) for the fix to take
// effect; merging this PR does not deploy anything.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_DATA_BYTES = 4 * 1024;
const MAX_RECIPIENTS = 50_000;
const PAGE_SIZE = 1000;
const EXPO_BATCH_SIZE = 100;
const EXPO_BATCH_TIMEOUT_MS = 15_000;
const STALE_SENDING_MS = 10 * 60 * 1000;
const CATEGORIES = ["new_music", "artist_releases", "app_announcements"] as const;
type Category = (typeof CATEGORIES)[number];

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

type ExpoTicket = {
  status?: string;
  id?: string;
  message?: string;
  details?: { error?: string };
};

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const adminSecret = Deno.env.get("NOTIFICATION_ADMIN_SECRET");
  const suppliedSecret = request.headers.get("x-notification-admin-secret");
  if (!adminSecret || !suppliedSecret || !timingSafeEqual(suppliedSecret, adminSecret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return Response.json(
      { error: "Provide an Idempotency-Key header (8-200 chars), unique per announcement, so retries cannot double-send." },
      { status: 400 }
    );
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return Response.json({ error: "Request body too large." }, { status: 413 });
  }
  let payload: { title?: unknown; body?: unknown; category?: unknown; data?: unknown } | null = null;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    payload = null;
  }
  const title = typeof payload?.title === "string" ? payload.title.trim() : "";
  const body = typeof payload?.body === "string" ? payload.body.trim() : "";
  const category = payload?.category as Category;
  const data = payload?.data ?? {};
  if (!title || !body || title.length > 100 || body.length > 500 || !CATEGORIES.includes(category)) {
    return Response.json({ error: "Provide title, body and a valid category." }, { status: 400 });
  }
  if (typeof data !== "object" || data === null || Array.isArray(data) ||
      JSON.stringify(data).length > MAX_DATA_BYTES) {
    return Response.json({ error: "data must be a small JSON object." }, { status: 400 });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return Response.json({ error: "Server notification secrets are not configured." }, { status: 500 });
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  // Claim the idempotency key before sending anything.
  const { error: claimError } = await supabase
    .from("notification_sends")
    .insert({ idempotency_key: idempotencyKey, category });
  if (claimError) {
    const { data: existing } = await supabase
      .from("notification_sends")
      .select("status, targeted, accepted, pruned, created_at")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (existing?.status === "completed") {
      return Response.json({
        targeted: existing.targeted ?? 0,
        accepted: existing.accepted ?? 0,
        pruned: existing.pruned ?? 0,
        duplicate: true
      });
    }
    // Reclaim instead of 409-forever: "failed" is only set before any Expo
    // batch is sent, and "sending" with no heartbeat for STALE_SENDING_MS
    // means the previous invocation crashed mid-send. The update is
    // conditioned on the exact row state we read, so two concurrent
    // retries cannot both reclaim.
    const staleSending = existing?.status === "sending" &&
      typeof existing.created_at === "string" &&
      Date.now() - Date.parse(existing.created_at) > STALE_SENDING_MS;
    let reclaimed = false;
    if (existing && (existing.status === "failed" || staleSending)) {
      const { data: updated } = await supabase
        .from("notification_sends")
        .update({ status: "sending", category, targeted: null, accepted: null, pruned: null, completed_at: null, created_at: new Date().toISOString() })
        .eq("idempotency_key", idempotencyKey)
        .eq("status", existing.status)
        .eq("created_at", existing.created_at)
        .select("idempotency_key");
      reclaimed = Array.isArray(updated) && updated.length === 1;
    }
    if (!reclaimed) {
      if (existing) {
        return Response.json(
          { error: "A send with this Idempotency-Key is already in progress; retry with the same key after it finishes (a crashed send becomes reclaimable after 10 minutes)." },
          { status: 409 }
        );
      }
      return Response.json({ error: "Could not record the send request." }, { status: 500 });
    }
  }

  const fail = async (message: string, status = 500) => {
    await supabase.from("notification_sends")
      .update({ status: "failed", completed_at: new Date().toISOString() })
      .eq("idempotency_key", idempotencyKey);
    return Response.json({ error: message }, { status });
  };

  // Prune registrations that have not been seen in 180 days.
  let pruned = 0;
  const { data: pruneResult, error: pruneError } = await supabase.rpc("prune_stale_push_tokens", { p_max_age_days: 180 });
  if (!pruneError && typeof pruneResult === "number") pruned = pruneResult;

  // Page through recipients; a single select would silently stop at 1000.
  const tokens: string[] = [];
  for (let from = 0; from < MAX_RECIPIENTS; from += PAGE_SIZE) {
    const { data: devices, error } = await supabase
      .from("device_push_tokens")
      .select("expo_push_token")
      .eq(category, true)
      .order("expo_push_token", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) return fail("Could not load registered devices.");
    const page = (devices ?? []).map((device) => device.expo_push_token as string);
    tokens.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  let accepted = 0;
  const errorCounts: Record<string, number> = {};
  const deadTokens: string[] = [];

  for (let index = 0; index < tokens.length; index += EXPO_BATCH_SIZE) {
    const batch = tokens.slice(index, index + EXPO_BATCH_SIZE);
    const messages = batch.map((token) => ({
      to: token,
      sound: "default",
      title,
      body,
      channelId: "lumamusic-updates",
      data
    }));
    let tickets: ExpoTicket[] = [];
    try {
      // Per-batch timeout: a hung Expo request used to hang the whole
      // invocation (and leave the row "sending" until it was killed).
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), EXPO_BATCH_TIMEOUT_MS);
      let result: Response;
      try {
        result = await fetch("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(messages),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
      const resultBody = await result.json().catch(() => ({})) as { data?: ExpoTicket[] };
      if (!result.ok || !Array.isArray(resultBody.data)) {
        errorCounts[`expo_http_${result.status}`] = (errorCounts[`expo_http_${result.status}`] ?? 0) + batch.length;
        continue;
      }
      tickets = resultBody.data;
    } catch {
      errorCounts.network = (errorCounts.network ?? 0) + batch.length;
      continue;
    }
    tickets.forEach((ticket, ticketIndex) => {
      if (ticket.status === "ok") {
        accepted += 1;
      } else {
        const code = ticket.details?.error ?? "unknown";
        errorCounts[code] = (errorCounts[code] ?? 0) + 1;
        if (code === "DeviceNotRegistered" && batch[ticketIndex]) {
          deadTokens.push(batch[ticketIndex]);
        }
      }
    });
    // Expo can return fewer tickets than messages; count the gap as errors.
    if (tickets.length < batch.length) {
      errorCounts.missing_tickets = (errorCounts.missing_tickets ?? 0) + (batch.length - tickets.length);
    }
    // Heartbeat: a live long send must never look like a crashed one to
    // the stale-reclaim check above.
    await supabase.from("notification_sends")
      .update({ created_at: new Date().toISOString() })
      .eq("idempotency_key", idempotencyKey)
      .eq("status", "sending");
  }

  // Chunked + error-checked: one huge .in() delete can exceed PostgREST
  // URL limits at scale, and the old code counted tokens as pruned even
  // when the delete failed.
  for (let start = 0; start < deadTokens.length; start += 100) {
    const chunk = deadTokens.slice(start, start + 100);
    const { error } = await supabase.from("device_push_tokens").delete().in("expo_push_token", chunk);
    if (error) {
      console.error("dead token cleanup failed", error.message);
    } else {
      pruned += chunk.length;
    }
  }

  await supabase.from("notification_sends")
    .update({
      status: "completed",
      targeted: tokens.length,
      accepted,
      pruned,
      completed_at: new Date().toISOString()
    })
    .eq("idempotency_key", idempotencyKey);

  // accepted = Expo accepted the ticket for delivery; it is not a guarantee
  // the device displayed it (that requires checking Expo push receipts).
  return Response.json({ targeted: tokens.length, accepted, pruned, errors: errorCounts });
});
