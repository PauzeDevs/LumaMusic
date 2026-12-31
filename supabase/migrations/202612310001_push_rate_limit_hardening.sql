-- Push registration rate-limit hardening (audit batch E, #37).
--
-- OWNER STEP: repo code only. Apply with `supabase db push` (and redeploy
-- the send-notification function) for this to take effect; merging the PR
-- does not apply the migration.
--
-- Fixes vs 202612300001:
-- 1. Spoofable caller IP: the old function hashed the FIRST
--    x-forwarded-for hop, which is whatever the client claims. The
--    Supabase gateway appends the real client IP as the LAST hop, so the
--    last hop is the trustworthy one.
-- 2. Reversible IP hash: unsalted sha256 of an IPv4 address is a
--    2^32 dictionary away from the raw IP. Now HMAC-SHA256 keyed by a
--    random salt that only the database holds (no client role can read
--    it), so stored hashes cannot be reversed offline.
-- 3. Count-then-insert race: concurrent calls could all pass the count
--    check before any of them inserted. A per-caller advisory
--    transaction lock serializes the check+insert.

create extension if not exists pgcrypto with schema extensions;

-- 1. Private HMAC salt. One row, generated here, never exposed to clients.
create table if not exists public.push_rate_limit_salt (
  id boolean primary key default true check (id),
  salt text not null
);
insert into public.push_rate_limit_salt (id, salt)
values (true, gen_random_uuid()::text || gen_random_uuid()::text)
on conflict (id) do nothing;
alter table public.push_rate_limit_salt enable row level security;
revoke all on public.push_rate_limit_salt from anon, authenticated;

-- Old attempt rows are keyed by the old unsalted first-hop hash; they
-- would never match a new caller hash, so clear them (limits reset once).
delete from public.push_registration_attempts;

-- 2. Caller identity: last x-forwarded-for hop (gateway-appended), HMACed.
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
  hops text[];
  caller_ip text;
  salt_value text;
begin
  begin
    headers := current_setting('request.headers', true)::json;
  exception when others then
    headers := null;
  end;
  forwarded := coalesce(headers ->> 'x-forwarded-for', headers ->> 'x-real-ip', 'unknown');
  hops := string_to_array(forwarded, ',');
  caller_ip := trim(hops[array_length(hops, 1)]);
  if caller_ip is null or caller_ip = '' then
    caller_ip := 'unknown';
  end if;
  select salt into salt_value from public.push_rate_limit_salt where id;
  if salt_value is null then
    -- Salt row missing (should not happen after this migration): fall
    -- back to a plain hash rather than breaking registration entirely.
    return encode(sha256(convert_to(caller_ip, 'UTF8')), 'hex');
  end if;
  return encode(
    extensions.hmac(convert_to(caller_ip, 'UTF8'), convert_to(salt_value, 'UTF8'), 'sha256'),
    'hex'
  );
end;
$$;
revoke all on function public.push_caller_ip_hash() from public, anon, authenticated;

-- 3. Same limits, serialized per caller so count+insert is atomic.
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
  -- One caller at a time through the count/insert below; released at
  -- transaction end. Different callers never block each other.
  perform pg_advisory_xact_lock(hashtext(caller));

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
