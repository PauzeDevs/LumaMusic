/**
 * Pure helpers for notification registration sync, kept free of Expo /
 * React Native imports so the race-prone logic can be unit-tested.
 */

export type NotificationPreferences = {
  newMusic: boolean;
  artistReleases: boolean;
  appAnnouncements: boolean;
};

export function sanitizeNotificationPreferences(
  value: Partial<NotificationPreferences> | null | undefined
): NotificationPreferences {
  return {
    newMusic: value?.newMusic === true,
    // No followed-artist feature yet: never sync this category as opted-in.
    artistReleases: false,
    appAnnouncements: value?.appAnnouncements === true
  };
}

const EXPO_PUSH_TOKEN_PATTERN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/;

export function isExpoPushToken(value: unknown): value is string {
  return typeof value === "string" && EXPO_PUSH_TOKEN_PATTERN.test(value.trim());
}

/**
 * Serialise async operations: each task runs only after the previous one
 * settles, so a slow earlier preference sync can never overwrite a newer
 * one on the server. A failed task does not block later tasks.
 */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    // Keep the chain alive without leaking rejections into later tasks.
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}

/**
 * Remove the server registration BEFORE forgetting the local token.
 *
 * The token is the only handle the server accepts for unregistering, so
 * deleting it first (e.g. when notification permission was revoked)
 * orphans the server row: it keeps being targeted until the server-side
 * prune, and the user can never unregister it later. On failure the token
 * is kept, so a later launch/sync can retry the unregister.
 *
 * Returns true when there is no registration left to remove (no token, or
 * the server confirmed removal and the token was forgotten).
 */
export async function removeServerRegistrationBeforeForgettingToken(
  token: string | null,
  unregister: (token: string) => Promise<void>,
  forgetToken: () => Promise<void>
): Promise<boolean> {
  if (!token) {
    await forgetToken();
    return true;
  }
  try {
    await unregister(token);
  } catch {
    return false;
  }
  await forgetToken();
  return true;
}
