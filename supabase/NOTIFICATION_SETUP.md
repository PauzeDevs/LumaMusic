# LumaMusic push notifications: decommissioned

Push notifications were removed from the app. No build registers Expo
push tokens, stores notification preferences, or calls Supabase; the
only notification left is the local media/playback notification, which
needs no server. The old setup instructions (migrations, sender
deploy, Firebase/FCM configuration) were removed with the feature —
do not follow cached copies of them.

What remains in this folder is kept only so the owner can shut the
server side down deliberately, without losing data by accident:

- `functions/send-notification/index.ts` is now a stub that answers
  `410 Gone` to everything and touches no database.
- `migrations/202701010001_push_decommission.sql` revokes the
  anon-callable registration RPCs and deletes nothing.
- The earlier migrations are history; they describe tables that may
  still exist in the Supabase project.

## Owner shutdown steps

Repo changes alone change nothing live. In order:

1. Deploy the stub over the old sender, or delete the function:
   `supabase functions deploy send-notification`
   (or `supabase functions delete send-notification`).
2. Apply the decommission migration: `supabase db push`.
3. Remove the `NOTIFICATION_ADMIN_SECRET` and
   `SUPABASE_SERVICE_ROLE_KEY` edge-function secrets.
4. When sure no old build needs them, export and then drop the
   `device_push_tokens`, `notification_sends`,
   `push_registration_attempts` and `push_rate_limit_salt` tables.
   This is the only destructive step and is deliberately manual.
5. Delete the Supabase project and any Firebase/FCM credentials
   created for push, if nothing else uses them.

Until step 4, any push tokens registered by old builds remain in
`device_push_tokens`; the stub sender cannot message them and the
revoked RPCs cannot add new ones.
