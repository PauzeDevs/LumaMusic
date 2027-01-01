-- Push decommission hardening (2027-01-01).
--
-- Push notifications were removed from the app: no build registers
-- tokens or unregisters them any more. The anon-callable registration
-- RPCs are therefore pure attack surface (anyone with the publishable
-- key could still write rows). Revoke them.
--
-- This migration deletes NO data. device_push_tokens,
-- notification_sends, push_registration_attempts and
-- push_rate_limit_salt are left intact for the owner to export/drop
-- deliberately. To undo, re-grant execute to anon.
--
-- OWNER STEP: repo code only. Apply with `supabase db push` (and
-- deploy/delete the send-notification function) for this to take
-- effect; merging the PR does not apply the migration.

revoke execute on function public.register_device_push_token(text, text, boolean, boolean, boolean)
  from anon, authenticated;
revoke execute on function public.unregister_device_push_token(text)
  from anon, authenticated;
