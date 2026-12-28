-- ==========================================================================
-- The photos of a deleted account are deleted too.
--
-- Deleting an account by hand, in the Supabase dashboard, takes its rows with
-- it, but not its files: a client's meal photos stayed in the meal-photos
-- bucket, open to anyone with the link, while the privacy page promises that
-- they are gone within 30 days. On 2026-12-23, 5 of the 21 photos there were of
-- accounts that no longer existed.
--
-- Once a day a pg_cron job looks for photos whose account no longer exists
-- (orphans). If there are any it calls the Edge Function delete-orphan-photos,
-- which removes them through the Storage API: SQL can only delete the row, and
-- the file would stay. It does not matter who deleted the account or from where,
-- as long as it is gone (a soft delete keeps it), and a day that fails is made up
-- for by the next.
--
-- What keeps everybody else's photos safe:
--   * One rule decides, orphan_meal_photos(). The function asks it again before
--     each deletion, and the call that starts it names no photo and no account.
--   * The rule is about the account: a photo that no meal shows is still its
--     client's. And one that a meal still shows is kept, whatever the accounts say:
--     a deleted account's meals go with it, so if one is left, accounts are missing
--     that should be there (a restore half done).
--   * If no account can be seen at all, no photo is an orphan. auth.users has row
--     security and no policies, so without its right to skip that, this code
--     would see no accounts, and every photo would look like a leftover.
--
-- Applying this starts the job: its first run (08:30 UTC) deletes every orphan
-- there is by then, for good. So check it right after, as the end of this file
-- says.
--
-- Idempotent. Run with `supabase db query --remote=<ref> --yes -f <this file>`,
-- once delete-orphan-photos is deployed (docs/ADMIN_WEB_DB_CONNECTION.md §6.8).
-- ==========================================================================

begin;

-- 1) The rule: photos in the folder of an account that no longer exists -----------------
-- The app stores a photo under «<account id>/<uuid>.<ext>», and row security
-- lets a client write only in their own folder. A file anywhere else was not
-- stored by a client and is left alone.
create or replace function public.orphan_meal_photos(p_limit integer default null)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
    from storage.objects o
   where o.bucket_id = 'meal-photos'
     and o.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
     and exists (select 1 from auth.users)
     and not exists (select 1 from auth.users u where u.id::text = lower(split_part(o.name, '/', 1)))
     and not exists (select 1 from public.meal_items m where m.photo_path = o.name)
   order by o.name
   limit p_limit
$$;

-- 2) What was done: one row for each day that had something to delete ----------------------
create table if not exists public.orphan_photo_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  found       integer not null,  -- orphans when the job looked
  finished_at timestamptz,       -- null: the function has not answered
  left_over   integer,           -- orphans when it finished: 0, and no error, is a success
  error       text               -- why some were left
);

-- Server-only: row level security with no policies, and no client grants.
alter table public.orphan_photo_runs enable row level security;
revoke all on table public.orphan_photo_runs from public, anon, authenticated;

-- 3) The function's last word on a run -------------------------------------------------------
-- What is left is counted here, not taken from Storage's answer. It would say
-- «deleted» and keep the file if versions were ever turned on for the bucket. A
-- finished run stays as it was noted.
create or replace function public.finish_orphan_photo_run(p_run bigint, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_left integer := (select count(*) from public.orphan_meal_photos());
begin
  update public.orphan_photo_runs
     set finished_at = now(),
         left_over = v_left,
         error = coalesce(p_error, case when v_left > 0 then format('%s photos are still there', v_left) end)
   where id = p_run and finished_at is null;
end;
$$;

-- 4) The daily job ----------------------------------------------------------------------------------
-- Returns how many photos it asked to delete. The function lives beside
-- estimate-meal and shares its secret, so both come from the Vault entries that
-- one already has (20261105120000_meal_registrations.sql).
create or replace function public.delete_orphan_meal_photos()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_found  integer := (select count(*) from public.orphan_meal_photos());
  v_url    text;
  v_secret text;
  v_run    bigint;
begin
  if v_found = 0 then
    return 0;
  end if;

  select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'estimate_meal_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'estimate_meal_secret';
  if v_url is null or v_secret is null then
    insert into public.orphan_photo_runs (found, finished_at, left_over, error)
    values (v_found, now(), v_found, 'not sent: Vault has no estimate_meal_url or estimate_meal_secret');
    return 0;
  end if;

  insert into public.orphan_photo_runs (found) values (v_found) returning id into v_run;
  perform net.http_post(
    url                  := regexp_replace(v_url, '[^/]+/?$', 'delete-orphan-photos'),
    body                 := jsonb_build_object('run', v_run),
    headers              := jsonb_build_object('Content-Type', 'application/json',
                                               'x-database-secret', v_secret),
    timeout_milliseconds := 10000);
  return v_found;
end;
$$;

-- 5) Who may call what: the Edge Function (service role) reads the list and finishes ------------------
revoke all on function public.orphan_meal_photos(integer)           from public, anon, authenticated;
revoke all on function public.finish_orphan_photo_run(bigint, text) from public, anon, authenticated;
revoke all on function public.delete_orphan_meal_photos()           from public, anon, authenticated;
grant execute on function public.orphan_meal_photos(integer)           to service_role;
grant execute on function public.finish_orphan_photo_run(bigint, text) to service_role;

-- 6) Every day at 08:30 UTC, the coach's early morning --------------------------------------------------
-- cron.schedule with a job name replaces that job, so this is safe to re-run.
select cron.schedule('delete-orphan-photos', '30 8 * * *', 'select public.delete_orphan_meal_photos()');

-- 7) PostgREST: pick up the new functions (sent on commit) ------------------------------------------------
notify pgrst, 'reload schema';

commit;

-- Right after applying it:
--   1. Run supabase/scripts/smoke_delete_orphan_photos.sql. If it says anything but «SMOKE OK», stop the job:
--      select cron.unschedule('delete-orphan-photos');
--   2. select * from public.orphan_meal_photos();                                      -- what the next run will delete
--   3. select jobname, schedule from cron.job where jobname = 'delete-orphan-photos';  -- 1 row
-- To run the job now, and a minute later see how it went:
--   select public.delete_orphan_meal_photos();
--   select * from public.orphan_photo_runs order by id desc limit 5;                   -- left_over = 0 and no error
