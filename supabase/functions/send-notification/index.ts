// DECOMMISSIONED: LumaMusic push notifications were removed from the
// app (the media/playback notification is local and unaffected). No
// build registers push tokens or calls this endpoint any more, so the
// sender is now a stub that refuses every request without touching
// Supabase, Expo, or any stored registration.
//
// OWNER STEPS (repo code alone changes nothing live):
// 1. Deploy this stub over the old function, or delete the function
//    entirely: `supabase functions deploy send-notification`
//    (or `supabase functions delete send-notification`).
// 2. Apply supabase/migrations/202701010001_push_decommission.sql to
//    revoke the anon-callable registration RPCs. It deletes no data.
// 3. Remove the NOTIFICATION_ADMIN_SECRET / SUPABASE_SERVICE_ROLE_KEY
//    edge-function secrets once the stub is live.
// 4. When you are sure no old build needs them, export then drop the
//    device_push_tokens / notification_sends / push_registration_attempts
//    / push_rate_limit_salt tables. That step is destructive and is
//    deliberately not automated here.

Deno.serve(() => {
  return Response.json(
    { error: "Push notifications have been removed from LumaMusic. This endpoint is decommissioned." },
    { status: 410 }
  );
});
