-- ==========================================================================
-- Smoke test for the photos of deleted accounts:
--   supabase/migrations/20261223180000_delete_orphan_photos.sql
--
-- Run it right after the migration. It makes two clients with photos of its
-- own, deletes one account the way the Supabase dashboard does, checks with
-- assert which photos would go, what the daily job sends and what it notes, and
-- ends with
--
--   ERROR:  SMOKE OK: photos of deleted accounts; nothing was saved
--
-- which rolls everything back: no row is kept, no request leaves and no file is
-- touched (only the Edge Function removes files). Any other error names the
-- rule that failed: stop the daily job then, before it deletes anything, with
--
--   select cron.unschedule('delete-orphan-photos');
-- ==========================================================================

-- Session-local helpers; they go away with the rollback.
create function pg_temp.act_as_server() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  execute 'set local role service_role';
end $$;

create function pg_temp.act_as_owner() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Stores photos in an account's folder, as the app does (src/services/meal-photos.ts).
create function pg_temp.store_photos(p_account uuid, p_n int) returns text[] language sql as $$
  with stored as (
    insert into storage.objects (bucket_id, name, owner_id)
    select 'meal-photos', p_account || '/' || gen_random_uuid() || '.jpg', p_account::text from generate_series(1, p_n)
    returning name)
  select array_agg(name order by name) from stored
$$;

-- What the server would delete of these accounts. Real leftovers are not looked at.
create function pg_temp.listed_of(p_accounts uuid[]) returns text[] language sql as $$
  select coalesce(array_agg(photo order by photo), '{}') from public.orphan_meal_photos() as photo
   where exists (select 1 from unnest(p_accounts) as a(id) where photo ilike '%' || a.id || '%')
$$;

do $$
declare
  v_ana      uuid := gen_random_uuid();   -- her account is deleted
  v_beto     uuid := gen_random_uuid();   -- his is not
  v_meal     uuid := gen_random_uuid();   -- a meal of his
  v_of_ana   text[];
  v_found    bigint;
  v_last_run bigint := coalesce((select max(id) from public.orphan_photo_runs), 0);
  v_last_req bigint := coalesce((select max(id) from net.http_request_queue), 0);
  v_url      text := (select decrypted_secret from vault.decrypted_secrets where name = 'estimate_meal_url');
  v_secret   text := (select decrypted_secret from vault.decrypted_secrets where name = 'estimate_meal_secret');
  v_sent     bigint;
  v_run      public.orphan_photo_runs%rowtype;
  v_open     bigint;
  v_req      record;
begin
  insert into auth.users (id, email) values
    (v_ana,  'smoke-ana-'  || v_ana  || '@example.test'),
    (v_beto, 'smoke-beto-' || v_beto || '@example.test');
  v_of_ana := pg_temp.store_photos(v_ana, 3);
  perform pg_temp.store_photos(v_beto, 2);

  -- ---- 1. Which photos ---------------------------------------------------------------

  -- No registration uses any of these photos, and that is not a reason to delete them.
  assert pg_temp.listed_of(array[v_ana, v_beto]) = '{}', '1: a client''s photos are never listed, used or not';

  delete from auth.users where id = v_ana;
  assert not exists (select 1 from public.profiles where id = v_ana), '1: an account with photos can be deleted';
  assert pg_temp.listed_of(array[v_ana]) = v_of_ana, '1: then all of its photos are listed';
  assert pg_temp.listed_of(array[v_beto]) = '{}', '1: and none of the other client''s';

  insert into public.meals (id, user_id, name, meal_type, date) values (v_meal, v_beto, 'smoke', 'lunch', current_date);
  insert into public.meal_items (meal_id, user_id, name, photo_path) values (v_meal, v_beto, 'smoke', v_of_ana[1]);
  assert pg_temp.listed_of(array[v_ana]) = v_of_ana[2:], '1: a photo that a meal still shows is kept, whatever the accounts say';
  delete from public.meals where id = v_meal;

  -- What no client stored is nobody's to delete.
  insert into storage.objects (bucket_id, name) values
    ('meal-photos',    'smoke-' || v_ana || '.jpg'),
    ('meal-photos',    'smoke/' || v_ana || '.jpg'),
    ('meal-photos',    'smoke/' || v_ana || '/smoke.jpg'),
    ('meal-photos',    v_ana::text),
    ('exercise-media', v_ana || '/smoke.gif'),
    ('meal-photos',    upper(v_beto::text) || '/smoke.jpg');
  assert pg_temp.listed_of(array[v_ana, v_beto]) = v_of_ana,
    '1: only files inside the folder of a deleted account, only in meal-photos, and capitals change nothing';

  -- ---- 2. The daily job ---------------------------------------------------------------

  v_found := (select count(*) from public.orphan_meal_photos());
  v_sent := public.delete_orphan_meal_photos();
  select * into v_run from public.orphan_photo_runs where id > v_last_run;
  assert v_run.found = v_found, '2: a run is noted with how many photos it found';
  select id, url, headers, convert_from(body, 'UTF8')::jsonb as body into v_req
    from net.http_request_queue where id > v_last_req and url like '%/delete-orphan-photos';
  if v_url is not null and v_secret is not null then
    assert v_sent = v_found, '2: the job says how many it asked to delete';
    assert v_run.finished_at is null and v_run.left_over is null and v_run.error is null, '2: the run waits for its answer';
    assert v_req.url = replace(v_url, 'estimate-meal', 'delete-orphan-photos'), '2: it calls the function beside estimate-meal';
    assert v_req.headers ->> 'x-database-secret' = v_secret, '2: with the secret from Vault';
    assert v_req.body = jsonb_build_object('run', v_run.id), '2: the call names its run, never a photo or an account';
  else
    assert v_sent = 0 and v_req.id is null, '2: with nothing in Vault, nothing is sent';
    assert v_run.finished_at is not null and v_run.left_over = v_found and v_run.error like '%Vault%', '2: and the run says why';
    insert into public.orphan_photo_runs (found) values (v_found) returning * into v_run;
  end if;

  -- ---- 3. The Edge Function's side -----------------------------------------------------

  perform pg_temp.act_as_server();
  assert (select count(*) from public.orphan_meal_photos(2)) = 2, '3: the function reads the list page by page';
  perform public.finish_orphan_photo_run(v_run.id, null);
  perform pg_temp.act_as_owner();
  select * into v_run from public.orphan_photo_runs where id = v_run.id;
  assert v_run.finished_at is not null and v_run.left_over = v_found, '3: a finished run says what is left, by the database''s own count';
  assert v_run.error = format('%s photos are still there', v_found), '3: and photos left behind are a failure, whatever Storage said';

  insert into public.orphan_photo_runs (found) values (v_found) returning id into v_open;
  insert into public.orphan_photo_runs (found) values (v_found) returning * into v_run;
  perform pg_temp.act_as_server();
  perform public.finish_orphan_photo_run(v_run.id, 'Storage is down');
  perform pg_temp.act_as_owner();
  assert (select error from public.orphan_photo_runs where id = v_run.id) = 'Storage is down', '3: a failure keeps its reason';
  assert (select finished_at is null from public.orphan_photo_runs where id = v_open), '3: and closes no other run';
  perform public.finish_orphan_photo_run(v_run.id, null);
  assert (select error from public.orphan_photo_runs where id = v_run.id) = 'Storage is down', '3: and a finished run is not rewritten';

  -- ---- 4. Nothing to delete -------------------------------------------------------------
  -- Every leftover gets its account back, here only: then no photo is an orphan. Those
  -- that clients removed have their own script (smoke_removed_meal_photos.sql).

  if to_regclass('public.removed_meal_photos') is not null then
    execute 'delete from public.removed_meal_photos';
  end if;
  insert into auth.users (id, email)
  select distinct split_part(photo, '/', 1)::uuid, 'smoke-' || split_part(photo, '/', 1) || '@example.test'
    from public.orphan_meal_photos() as photo;
  assert not exists (select 1 from public.orphan_meal_photos()), '4: an account that exists again keeps its photos';

  insert into public.orphan_photo_runs (found) values (v_found) returning * into v_run;
  perform public.finish_orphan_photo_run(v_run.id, null);
  select * into v_run from public.orphan_photo_runs where id = v_run.id;
  assert v_run.left_over = 0 and v_run.error is null, '4: a run that left nothing is a success';

  v_last_run := v_run.id;
  v_last_req := coalesce((select max(id) from net.http_request_queue), 0);
  assert public.delete_orphan_meal_photos() = 0, '4: the job has nothing to ask for';
  assert not exists (select 1 from public.orphan_photo_runs where id > v_last_run)
     and not exists (select 1 from net.http_request_queue where id > v_last_req and url like '%/delete-orphan-photos'),
    '4: so it sends nothing and notes nothing';

  -- ---- 5. Who may do what, and when ---------------------------------------------------------

  assert has_function_privilege('service_role', 'public.orphan_meal_photos(integer)', 'execute')
     and has_function_privilege('service_role', 'public.finish_orphan_photo_run(bigint, text)', 'execute'), '5: the function may read the list and finish';
  assert not exists (
    select 1 from unnest(array['anon', 'authenticated']) as r(role)
      cross join unnest(array['public.orphan_meal_photos(integer)', 'public.finish_orphan_photo_run(bigint, text)',
                              'public.delete_orphan_meal_photos()']) as f(signature)
     where has_function_privilege(r.role, f.signature, 'execute')), '5: clients and the coach may not';
  assert not has_table_privilege('authenticated', 'public.orphan_photo_runs', 'select')
     and not has_table_privilege('anon', 'public.orphan_photo_runs', 'select')
     and (select relrowsecurity from pg_class where oid = 'public.orphan_photo_runs'::regclass), '5: nor read the runs';
  assert (select count(*) from cron.job
           where jobname = 'delete-orphan-photos' and schedule ~ '^\d+ \d+ \* \* \*$'
             and command = 'select public.delete_orphan_meal_photos()') = 1, '5: the job runs once a day';

  -- ---- 6. No account in sight ------------------------------------------------------------------
  -- Only on a test copy of the database, where every account is made up.

  if not exists (select 1 from auth.users where coalesce(email, '') not like '%@example.test') then
    delete from auth.users;
    assert not exists (select 1 from public.orphan_meal_photos()), '6: seeing no accounts is a fault, not everybody leaving';
  end if;

  raise exception 'SMOKE OK: photos of deleted accounts; nothing was saved';
end $$;
