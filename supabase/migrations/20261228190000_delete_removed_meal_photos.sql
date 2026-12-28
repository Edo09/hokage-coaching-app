-- ==========================================================================
-- The photos that a client removes are deleted too.
--
-- Taking a photo off a meal in the app, changing it or undoing the registration
-- only took it out of sight: the file stayed in the meal-photos bucket, open to
-- anyone with the link. The app did ask Storage to delete it, but Storage only
-- deletes what the client may also see, the bucket never had a policy for that,
-- and the answer was «nothing deleted», without an error. On 2026-12-28, 4 of the
-- 16 photos there were on no meal.
--
-- Now it is the server's job, whatever version of the app the client has and with
-- or without a connection at that moment: when a registration stops showing a
-- photo, a trigger notes it in removed_meal_photos, and a week later the daily
-- clean-up (20261223180000_delete_orphan_photos.sql) deletes it, besides those of
-- deleted accounts. The Edge Function asks the same question as before.
--
-- A deleted file cannot be recovered. What keeps the other photos safe:
--   * A photo that is on no meal is not enough. It may be new, with its
--     registration still waiting in a phone without a connection. Only a photo that
--     a registration showed and no longer shows is noted.
--   * The week. The app saves whole registrations, so a second device that was
--     offline can put the old photo back on the meal days later.
--   * The clean-up looks again: a photo that any meal shows stays, noted or not.
--   * A registration only has a say over photos in its own client's folder.
--
-- A photo that never got to a meal is never noted: its registration was changed or
-- undone while it was still going up. The phone deletes that one itself, and for
-- that a client may now see (and so delete) their own photos that no meal shows. If
-- the phone cannot (the app was closed just then), the file stays while the account
-- does.
--
-- Moving photo_path somewhere else one day? The triggers, the rule and the policy
-- all read it: stop the job and change them together. Emptying the column with the
-- triggers in place notes every photo as removed.
--
-- Idempotent. Run with `supabase db query --remote=<ref> --yes -f <this file>`, after
-- 20261223180000 (running that one again brings its narrower rule back). If it ends
-- with «lock timeout», something was using these tables and nothing changed: run it
-- again. It deletes nothing by itself, and photos removed before it are not noted.
-- ==========================================================================

begin;

-- Clients save meals and sign in while this runs: it gives up before they wait behind it.
set local lock_timeout = '3s';

-- 1) The notes: photos that a registration stopped showing ---------------------------------
create table if not exists public.removed_meal_photos (
  path       text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  removed_at timestamptz not null default now()
);

-- Server-only: row level security with no policies, and no client grants.
alter table public.removed_meal_photos enable row level security;
revoke all on table public.removed_meal_photos from public, anon, authenticated;

-- 2) What writes them -----------------------------------------------------------------------------
-- It never gets in the way: if the note cannot be written, or would have to wait (the
-- account is being deleted), the client's change goes through all the same and the
-- photo stays.
create or replace function public.meal_items_note_removed_photo()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '500ms'
as $$
begin
  begin
    -- Deleting an account deletes its meals, which gets here too: there is nobody
    -- to note it for, and those photos go because their account is gone.
    insert into public.removed_meal_photos (path, user_id)
    select old.photo_path, u.id
      from auth.users u
     where u.id = old.user_id and starts_with(old.photo_path, u.id || '/')
    on conflict (path) do update set removed_at = now();
  exception when others then
    raise warning 'meal_items %: removed photo not noted: %', old.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.meal_items_note_removed_photo() from public, anon, authenticated;

drop trigger if exists trg_meal_items_40_photo_upd on public.meal_items;
create trigger trg_meal_items_40_photo_upd
  after update on public.meal_items
  for each row when (old.photo_path is distinct from new.photo_path and old.photo_path is not null)
  execute function public.meal_items_note_removed_photo();

drop trigger if exists trg_meal_items_40_photo_del on public.meal_items;
create trigger trg_meal_items_40_photo_del
  after delete on public.meal_items
  for each row when (old.photo_path is not null)
  execute function public.meal_items_note_removed_photo();

-- 3) The rule: a deleted account's photos, as until now, and the noted ones after a week --------------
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
     and (not exists (select 1 from auth.users u where u.id::text = lower(split_part(o.name, '/', 1)))
          or exists (select 1 from public.removed_meal_photos r
                      where r.path = o.name and r.removed_at < now() - interval '7 days'))
     and not exists (select 1 from public.meal_items m where m.photo_path = o.name)
   order by o.name
   limit p_limit
$$;

-- 4) The daily job: as it was, but first it drops the notes of photos that are gone ------------------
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
  delete from public.removed_meal_photos r
   where not exists (select 1 from storage.objects o where o.bucket_id = 'meal-photos' and o.name = r.path);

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

-- 5) The phone's part: a client sees, and so may delete, their own photos that no meal shows ----------
drop policy if exists "meal photos: users see own unused" on storage.objects;
create policy "meal photos: users see own unused"
on storage.objects for select to authenticated
using (
  bucket_id = 'meal-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and not exists (select 1 from public.meal_items m
                   where m.user_id = (select auth.uid()) and m.photo_path = objects.name)
);

commit;

-- Right after applying it:
--   1. Run supabase/scripts/smoke_removed_meal_photos.sql and smoke_delete_orphan_photos.sql. If either says
--      anything but «SMOKE OK», stop the job:  select cron.unschedule('delete-orphan-photos');
--   2. select * from public.orphan_meal_photos();   -- what the next run will delete: nothing new for a week
