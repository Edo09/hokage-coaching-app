-- ==========================================================================
-- Smoke test for the photos that a client removes:
--   supabase/migrations/20261228190000_delete_removed_meal_photos.sql
--
-- Run it right after the migration, together with smoke_delete_orphan_photos.sql.
-- It makes two clients of its own, has one of them remove, change and undo
-- photos the way the app does, checks with assert which photos the daily job
-- would delete a week later, and ends with
--
--   ERROR:  SMOKE OK: photos that clients remove; nothing was saved
--
-- which rolls everything back: no row is kept, no request leaves and no file is
-- touched (only the Edge Function removes files). Any other error names the
-- rule that failed: stop the daily job then, before it deletes anything, with
--
--   select cron.unschedule('delete-orphan-photos');
-- ==========================================================================

-- Session-local helpers; they go away with the rollback.
create function pg_temp.act_as(p_user uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create function pg_temp.act_as_owner() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Stores a photo in an account's folder, as the app does (src/services/meal-photos.ts).
create function pg_temp.store_photo(p_account uuid) returns text language sql as $$
  insert into storage.objects (bucket_id, name, owner_id)
  values ('meal-photos', p_account || '/' || gen_random_uuid() || '.jpg', p_account::text)
  returning name
$$;

-- What the server would delete of these accounts once so many days have gone by.
-- Real leftovers are not looked at.
create function pg_temp.listed_of(p_accounts uuid[], p_days integer default 8) returns text[] language plpgsql as $$
declare
  v_time   interval := p_days * interval '24 hours';
  v_photos text[];
begin
  update public.removed_meal_photos set removed_at = removed_at - v_time where user_id = any(p_accounts);
  select coalesce(array_agg(photo order by photo), '{}') into v_photos from public.orphan_meal_photos() as photo
   where exists (select 1 from unnest(p_accounts) as a(id) where photo ilike '%' || a.id || '%');
  update public.removed_meal_photos set removed_at = removed_at + v_time where user_id = any(p_accounts);
  return v_photos;
end $$;

create function pg_temp.sorted(p_photos text[]) returns text[] language sql as $$
  select coalesce(array_agg(p order by p), '{}') from unnest(p_photos) as p
$$;

-- Deletes these files as the caller, with the statement the Storage API uses.
create function pg_temp.delete_files(p_photos text[]) returns text[] language plpgsql as $$
declare
  v_gone text[];
begin
  perform set_config('storage.allow_delete_query', 'true', true);
  with gone as (delete from storage.objects where bucket_id = 'meal-photos' and name = any(p_photos) returning name)
  select coalesce(array_agg(name order by name), '{}') into v_gone from gone;
  perform set_config('storage.allow_delete_query', 'false', true);
  return v_gone;
end $$;

do $$
declare
  v_ana    uuid := gen_random_uuid();   -- she removes photos
  v_beto   uuid := gen_random_uuid();   -- he does not
  v_both   uuid[] := array[v_ana, v_beto];
  v_meal   uuid := gen_random_uuid();   -- her meal…
  v_other  uuid := gen_random_uuid();   -- …and another one
  v_his    uuid := gen_random_uuid();   -- his
  v_item   uuid[] := array(select gen_random_uuid() from generate_series(1, 7));   -- registrations of hers
  p        text[];                      -- the photo of each one
  v_new    text;
  v_wait   text;                        -- uploaded; its registration has not arrived
  v_beto_p text;
  v_seen   text[];
  v_last_run bigint := coalesce((select max(id) from public.orphan_photo_runs), 0);
begin
  -- A client without Premium could not change a meal while it is asked for.
  update public.premium_settings set enforced = false;
  insert into auth.users (id, email) values
    (v_ana,  'smoke-ana-'  || v_ana  || '@example.test'),
    (v_beto, 'smoke-beto-' || v_beto || '@example.test');
  p := array(select pg_temp.store_photo(v_ana) from generate_series(1, 7));
  v_new := pg_temp.store_photo(v_ana);
  v_wait := pg_temp.store_photo(v_ana);
  v_beto_p := pg_temp.store_photo(v_beto);
  insert into public.meals (id, user_id, name, meal_type, date) values
    (v_meal, v_ana, 'smoke', 'lunch', current_date), (v_other, v_ana, 'smoke', 'dinner', current_date), (v_his, v_beto, 'smoke', 'lunch', current_date);
  insert into public.meal_items (id, meal_id, user_id, name, photo_path)
  select v_item[n], case when n = 6 then v_other else v_meal end, v_ana, 'smoke', p[n] from generate_series(1, 7) n;
  insert into public.meal_items (meal_id, user_id, name, photo_path) values (v_his, v_beto, 'smoke', v_beto_p);

  -- ---- 1. Which photos go ------------------------------------------------------------------

  assert pg_temp.listed_of(v_both) = '{}', '1: a photo that a meal shows stays, and so does one whose registration has not arrived';

  -- The app writes the whole row each time.
  perform pg_temp.act_as(v_ana);
  update public.meal_items set name = 'smoke 2', photo_path = p[4] where id = v_item[4];
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both) = '{}' and not exists (select 1 from public.removed_meal_photos where path = p[4]),
    '1: saving a registration with the same photo removes nothing';

  perform pg_temp.act_as(v_ana);
  update public.meal_items set photo_path = null where id = v_item[1];
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both, 6) = '{}', '1: a photo taken off its registration has a week before it goes';
  assert pg_temp.listed_of(v_both) = array[p[1]], '1: and then it goes';

  perform pg_temp.act_as(v_ana);
  insert into public.meal_items (id, meal_id, user_id, name, photo_path) values (v_item[2], v_meal, v_ana, 'smoke', v_new)
    on conflict (id) do update set photo_path = excluded.photo_path;
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p[1:2]), '1: of a changed photo, the old one goes and the new one stays';

  perform pg_temp.act_as(v_ana);
  delete from public.meal_items where id = v_item[3];
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p[1:3]), '1: the photo of an undone registration goes';

  perform pg_temp.act_as(v_ana);
  update public.meal_items set kind = 'skipped' where id = v_item[7];
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p[1:3] || p[7]), '1: and so does the photo of a meal that she marks as not eaten';

  -- Another phone of hers, which still had the photo, saves the registration again.
  perform pg_temp.act_as(v_ana);
  update public.meal_items set photo_path = p[1] where id = v_item[1];
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p[2:3] || p[7]), '1: a photo that a meal shows again stays';

  update public.removed_meal_photos set removed_at = removed_at - interval '30 days' where path = p[1];
  perform pg_temp.act_as(v_ana);
  update public.meal_items set photo_path = null where id = v_item[1];
  perform pg_temp.act_as_owner();
  assert pg_temp.listed_of(v_both, 6) = '{}', '1: and when it is taken off again it has its week again';

  -- Two registrations with one photo.
  update public.meal_items set photo_path = p[4] where id = v_item[5];
  delete from public.meal_items where id = v_item[4];
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p[1:3] || p[5] || p[7]), '1: a photo that another registration still shows stays';

  delete from public.meals where id = v_meal;
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p[1:5] || p[7] || v_new), '1: a deleted meal takes the photos of all its registrations';

  -- A registration of hers that names his photo gives her no say over it.
  perform pg_temp.act_as(v_ana);
  update public.meal_items set photo_path = v_beto_p where id = v_item[6];
  update public.meal_items set photo_path = null where id = v_item[6];
  perform pg_temp.act_as_owner();
  assert not exists (select 1 from public.removed_meal_photos where path = v_beto_p), '1: nobody removes another client''s photo';
  assert pg_temp.listed_of(v_both) = pg_temp.sorted(p || v_new), '1: and her own still goes';

  -- ---- 2. What a client may delete from the phone ------------------------------------------------
  -- Storage only deletes what the client may also see.

  update public.meal_items set photo_path = p[6] where id = v_item[6];
  insert into storage.objects (bucket_id, name) values ('exercise-media', v_ana || '/smoke.gif');
  perform pg_temp.act_as(v_ana);
  -- Everyone signed in sees the coach's sounds.
  v_seen := array(select name from storage.objects where bucket_id <> 'app-sounds' order by name);
  assert v_seen = pg_temp.sorted(p[1:5] || p[7] || v_new || v_wait), '2: a client sees only photos of hers that no meal shows';
  assert pg_temp.delete_files(array[v_wait, p[6], v_beto_p]) = array[v_wait], '2: and deletes only those';
  perform pg_temp.act_as(v_beto);
  assert not exists (select 1 from storage.objects where bucket_id = 'meal-photos'), '2: his is on a meal, so he sees none';
  perform pg_temp.act_as_owner();

  -- ---- 3. The daily job and the notes ---------------------------------------------------------------

  assert pg_temp.delete_files(array[p[1]]) = array[p[1]], '3: (the clean-up deleted this one)';
  update public.removed_meal_photos set removed_at = now() - interval '30 days' where path = p[2];
  perform public.delete_orphan_meal_photos();
  assert (select r.found from public.orphan_photo_runs r where r.id > v_last_run) = (select count(*) from public.orphan_meal_photos()),
    '3: the daily job asks for the removed photos too';
  assert not exists (select 1 from public.removed_meal_photos where path = p[1]), '3: a photo that is gone needs no note any more';
  assert exists (select 1 from public.removed_meal_photos where path = p[2]), '3: one that is still there does, however old it is';

  assert not exists (
    select 1 from unnest(array['anon', 'authenticated']) as r(role)
      cross join unnest(array['select', 'insert', 'update', 'delete']) as w(privilege)
     where has_table_privilege(r.role, 'public.removed_meal_photos', w.privilege))
     and (select relrowsecurity from pg_class where oid = 'public.removed_meal_photos'::regclass), '3: the notes are the server''s alone';

  -- ---- 4. It never gets in the way --------------------------------------------------------------------

  delete from auth.users where id = v_ana;
  assert not exists (select 1 from public.profiles where id = v_ana)
     and not exists (select 1 from public.removed_meal_photos where path like v_ana || '/%'), '4: an account with notes can be deleted, and they go with it';
  assert pg_temp.listed_of(array[v_ana], 0) = pg_temp.sorted(p[2:7] || v_new), '4: then every photo of hers goes, without waiting for the week';

  alter table public.removed_meal_photos add constraint smoke_no_more_notes check (false) not valid;
  perform pg_temp.act_as(v_beto);
  update public.meal_items set photo_path = null where user_id = v_beto;
  perform pg_temp.act_as_owner();
  assert not exists (select 1 from public.meal_items where user_id = v_beto and photo_path is not null), '4: a note that cannot be written does not stop the client';
  assert pg_temp.listed_of(array[v_beto]) = '{}', '4: the photo just stays';
  assert exists (select 1 from pg_proc, unnest(proconfig) as c(setting)
                  where oid = 'public.meal_items_note_removed_photo()'::regprocedure and c.setting like 'lock_timeout=%'),
    '4: nor does one that would have to wait';

  raise exception 'SMOKE OK: photos that clients remove; nothing was saved';
end $$;
