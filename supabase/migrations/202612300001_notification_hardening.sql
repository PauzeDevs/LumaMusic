-- Hardening for device push registration.
--
-- Before this migration the anon-callable register RPC accepted unlimited
-- new tokens from anyone (the format check even allowed trailing garbage
-- after "ExponentPushToken["), there was no way to unregister (clearing
-- local data left the server row targeted forever), stale tokens were never
-- pruned, and the sender had no idempotency record, so a retried admin
-- request re-blasted every device.

-- 1. Drop rows that do not look like real Expo tokens, then enforce the
--    exact shape. Real tokens are ExponentPushToken[<url-safe id>].
delete from public.device_push_tokens
where expo_push_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$';

alter table public.device_push_tokens
  drop constraint if exists expo_push_token_format;
alter table public.device_push_tokens
  add constraint expo_push_token_format check (
    expo_push_token ~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$'
  );

create index if not exists device_push_tokens_updated_at_idx
  on public.device_push_tokens (updated_at);
create index if not exists device_push_tokens_new_music_idx
  on public.device_push_tokens (expo_push_token) where new_music;
create index if not exists device_push_tokens_artist_releases_idx
  on public.device_push_tokens (expo_push_token) where artist_releases;
create index if not exists device_push_tokens_app_announcements_idx
  on public.device_push_tokens (expo_push_token) where app_announcements;

-- 2. Rate-limit bookkeeping. Only a hash of the caller IP is stored, and
--    rows are pruned after a day. No client role can read this table.
create table if not exists public.push_registration_attempts (
  ip_hash text not null,
  is_new_token boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists push_registration_attempts_ip_time_idx
  on public.push_registration_attempts (ip_hash, created_at desc);
create index if not exists push_registration_attempts_created_at_idx
  on public.push_registration_attempts (created_at);
alter table public.push_registration_attempts enable row level security;
revoke all on public.push_registration_attempts from anon, authenticated;

create or replace function public.push_caller_ip_hash()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  headers json;
  forwarded text;
begin
  begin
    headers := current_setting('request.headers', true)::json;
  exception when others then
    headers := null;
  end;
  forwarded := coalesce(headers ->> 'x-forwarded-for', headers ->> 'x-real-ip', 'unknown');
  -- First hop is the original client as seen by the Supabase gateway.
  forwarded := split_part(forwarded, ',', 1);
  return encode(sha256(convert_to(trim(forwarded), 'UTF8')), 'hex');
end;
$$;
revoke all on function public.push_caller_ip_hash() from public, anon, authenticated;

-- Returns true when the caller is within limits, and records the attempt.
-- Limits: 60 registration calls/hour/IP, 10 brand-new tokens/hour/IP
-- (a household/NAT reinstalling repeatedly still fits; a script minting
-- fake tokens to flood the table or the sender does not).
create or replace function public.push_registration_allowed(p_is_new_token boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller text := public.push_caller_ip_hash();
  calls_last_hour integer;
  new_last_hour integer;
begin
  delete from public.push_registration_attempts
  where created_at < now() - interval '1 day';

  select count(*), count(*) filter (where is_new_token)
    into calls_last_hour, new_last_hour
  from public.push_registration_attempts
  where ip_hash = caller and created_at > now() - interval '1 hour';

  if calls_last_hour >= 60 then
    return false;
  end if;
  if p_is_new_token and new_last_hour >= 10 then
    return false;
  end if;

  insert into public.push_registration_attempts (ip_hash, is_new_token)
  values (caller, p_is_new_token);
  return true;
end;
$$;
revoke all on function public.push_registration_allowed(boolean) from public, anon, authenticated;

-- 3. Registration: strict validation, rate limits, idempotent no-op when
--    nothing changed recently (the app re-registers on every launch).
create or replace function public.register_device_push_token(
  p_expo_push_token text,
  p_platform text,
  p_new_music boolean,
  p_artist_releases boolean,
  p_app_announcements boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.device_push_tokens%rowtype;
begin
  if p_expo_push_token is null
    or p_expo_push_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$' then
    raise exception 'Invalid Expo push token';
  end if;
  if p_platform not in ('android', 'ios') then
    raise exception 'Unsupported platform';
  end if;
  if p_new_music is null or p_artist_releases is null or p_app_announcements is null then
    raise exception 'Notification preferences are required';
  end if;
  -- All categories off is an opt-out, not a registration.
  if not (p_new_music or p_artist_releases or p_app_announcements) then
    delete from public.device_push_tokens where expo_push_token = p_expo_push_token;
    return;
  end if;

  select * into existing
  from public.device_push_tokens
  where expo_push_token = p_expo_push_token;

  if found
     and existing.platform = p_platform
     and existing.new_music = p_new_music
     and existing.artist_releases = p_artist_releases
     and existing.app_announcements = p_app_announcements
     and existing.updated_at > now() - interval '1 hour' then
    return; -- idempotent launch-time re-registration; nothing to write
  end if;

  if not public.push_registration_allowed(not found) then
    raise exception 'Too many registration attempts. Try again later.';
  end if;

  insert into public.device_push_tokens (
    expo_push_token, platform, new_music, artist_releases, app_announcements, updated_at
  ) values (
    p_expo_push_token, p_platform, p_new_music, p_artist_releases, p_app_announcements, now()
  )
  on conflict (expo_push_token) do update set
    platform = excluded.platform,
    new_music = excluded.new_music,
    artist_releases = excluded.artist_releases,
    app_announcements = excluded.app_announcements,
    updated_at = now();
end;
$$;

revoke all on function public.register_device_push_token(text, text, boolean, boolean, boolean)
  from public, authenticated;
grant execute on function public.register_device_push_token(text, text, boolean, boolean, boolean)
  to anon;

-- 4. Unregister: used when the user turns every category off or clears
--    local data. Knowing the token is the credential, same as registration.
create or replace function public.unregister_device_push_token(p_expo_push_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_expo_push_token is null
    or p_expo_push_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$' then
    raise exception 'Invalid Expo push token';
  end if;
  if not public.push_registration_allowed(false) then
    raise exception 'Too many registration attempts. Try again later.';
  end if;
  delete from public.device_push_tokens where expo_push_token = p_expo_push_token;
end;
$$;

revoke all on function public.unregister_device_push_token(text) from public, authenticated;
grant execute on function public.unregister_device_push_token(text) to anon;

-- 5. Prune stale registrations. Called by the sender function (service
--    role) before each send; never callable by clients.
create or replace function public.prune_stale_push_tokens(p_max_age_days integer default 180)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  if p_max_age_days is null or p_max_age_days < 30 or p_max_age_days > 730 then
    raise exception 'Invalid prune window';
  end if;
  delete from public.device_push_tokens
  where updated_at < now() - make_interval(days => p_max_age_days);
  get diagnostics removed = row_count;
  delete from public.push_registration_attempts
  where created_at < now() - interval '1 day';
  return removed;
end;
$$;
revoke all on function public.prune_stale_push_tokens(integer) from public, anon, authenticated;

-- 6. Sender idempotency: one row per admin send request. The edge function
--    claims the key before sending, so a retry with the same key returns
--    the recorded result instead of notifying every device twice.
create table if not exists public.notification_sends (
  idempotency_key text primary key check (length(idempotency_key) between 8 and 200),
  category text not null check (category in ('new_music', 'artist_releases', 'app_announcements')),
  status text not null default 'sending' check (status in ('sending', 'completed', 'failed')),
  targeted integer,
  accepted integer,
  pruned integer,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table public.notification_sends enable row level security;
revoke all on public.notification_sends from anon, authenticated;

revoke all on public.device_push_tokens from anon, authenticated;
