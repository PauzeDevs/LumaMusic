# LumaMusic push notifications: Supabase setup

The app registers Expo push tokens and notification preferences in Supabase. Push delivery is handled by Expo's Push API; Supabase stores device registrations and provides a protected sender function.

## 1. Apply the database migration

In the Supabase dashboard, open **SQL Editor**, create a query, paste the contents of `migrations/202611170001_notification_devices.sql`, and run it. Then run `migrations/202612300001_notification_hardening.sql` the same way (strict token format, registration rate limits, unregister + stale-token pruning, sender idempotency).

## 2. Deploy the sender function

Install the Supabase CLI, log in, link this project, then deploy:

```sh
supabase login
supabase link --project-ref vzvxcxmoxhyycwzddzbm
supabase functions deploy send-notification
```

## 3. Configure server-only secrets

In **Supabase → Edge Functions → Secrets**, set:

- `SUPABASE_SERVICE_ROLE_KEY`: the project's service-role/secret key. Keep it only in Supabase server secrets. Never put it in the app or GitHub.
- `NOTIFICATION_ADMIN_SECRET`: a long, random secret you generate. This protects the notification sender endpoint.

The sender function uses its own admin-secret header and the service-role key server-side.

## 4. Send a test notification

Send an HTTP POST to:

`https://vzvxcxmoxhyycwzddzbm.supabase.co/functions/v1/send-notification`

Headers:
- `Content-Type: application/json`
- `x-notification-admin-secret: YOUR_NOTIFICATIONS_ADMIN_SECRET`

Body:
```json
{
  "title": "Hello from LumaMusic",
  "body": "Push notifications are connected.",
  "category": "app_announcements"
}
```

Valid categories: `new_music`, `artist_releases`, `app_announcements`.

## Notes

- The app's Supabase publishable key and Expo project ID are public app configuration, not server secrets.
- A development/production Android build is required to test real remote push delivery. A local simulator or Expo Go may not behave like the installed app.
- This sender supports manual/admin announcements. Automatic artist-release discovery still needs a separate release-monitoring source and scheduler.

## 5. Android / Firebase (required for remote push on Android)

The Android build currently ships **without** `google-services.json`, so
remote push cannot work on Android yet: the app will honestly show
"Remote push unavailable in this build" even when the user grants
notification permission. No placeholder/fake Firebase config is committed —
this step needs the app owner's real Firebase project:

1. In the [Firebase console](https://console.firebase.google.com), create (or
   open) the LumaMusic project and add an Android app with package name
   `dev.pauze.lumamusic`.
2. Download `google-services.json` and place it in the repository root
   (or another path you control).
3. Add it to `app.json`:

   ```json
   "android": {
     "package": "dev.pauze.lumamusic",
     "googleServicesFile": "./google-services.json"
   }
   ```

4. In Expo/EAS, upload the FCM V1 service-account key for the project
   (`eas credentials` → Android → Push Notifications), so Expo can deliver
   through Firebase Cloud Messaging.
5. Rebuild and reinstall the Android app. Existing installs without the
   Firebase config will keep showing the unavailable state until updated.

iOS remote push additionally needs an APNs key configured in EAS credentials.

## Behaviour notes

- Registration is rate-limited per IP (60 calls/hour, 10 new tokens/hour)
  and re-registering unchanged preferences within an hour is a no-op.
- Turning every category off in the app, or clearing local data, deletes
  the device's server registration (`unregister_device_push_token`).
- The sender prunes registrations unseen for 180 days and deletes tokens
  Expo reports as `DeviceNotRegistered`. `accepted` in the response counts
  Expo tickets with status `ok`; it is not a delivery/display guarantee
  (that requires checking Expo push receipts).
- `artist_releases` exists as a category but there is no artist-following
  feature or release-monitoring source yet, so the app shows that toggle as
  unavailable and nothing sends to it automatically.
