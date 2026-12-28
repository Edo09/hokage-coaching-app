-- ==========================================================================
-- Smoke test for who sees and changes what (the row level security policies):
--   supabase/migrations/20261228210000_policies_ask_once.sql
--
-- Run it after any migration that touches a policy, and after adding a table:
-- it fails on a table with policies that `expected` below does not know.
-- It makes two clients of its own with a row in every table, acts as one of
-- them, as the coach and as someone with no account, and checks with assert
-- that a client reaches only what is theirs, that the coach reaches everybody's,
-- and that no policy asks who is there once per row. It ends with
--
--   ERROR:  SMOKE OK: access rules; nothing was saved
--
-- which rolls everything back: no row is kept and no push leaves. While the rules
-- are right it changes no row of a real client, not even for a moment: a change
-- tried on a whole table is tried as its own client, whom the rules keep to their
-- own rows. Any other error names the rule that failed.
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

-- What comes of a statement under the current role, undone: the rows it touched, or its SQLSTATE.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  raise exception using errcode = 'SMOKE', message = n::text;
exception
  when sqlstate 'SMOKE' then return sqlerrm;
  when others then return sqlstate;
end $$;

create function pg_temp.count_of(p_from text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute 'select count(*) from public.' || p_from into n;
  return n;
end $$;

-- The statement that adds a copy of a row. The policies come first: a key that is already there (23505)
-- is only found out after they have let the row through.
create function pg_temp.copy_of(p_tbl text, p_where text, p_with jsonb default '{}') returns text language plpgsql as $$
declare v_cols text; v_row jsonb;
begin
  select string_agg(quote_ident(a.attname), ', ') into v_cols from pg_attribute a
   where a.attrelid = ('public.' || p_tbl)::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity <> 'a';
  execute format('select to_jsonb(t) from public.%I t where %s limit 1', p_tbl, p_where) into v_row;
  return format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_record(null::public.%1$I, %3$L)', p_tbl, v_cols, v_row || p_with);
end $$;

-- One row of this client's in every table with policies (and in some, one more that the coach assigned).
create function pg_temp.fill(p_user uuid, p_coach uuid) returns void language plpgsql as $$
declare
  v_exercise uuid := (select id from public.exercises where name = 'smoke in use');
  v_id uuid; v_child uuid; v_item uuid;
begin
  insert into auth.users (id, email) values (p_user, 'smoke-' || p_user || '@example.test'); -- its trigger makes the profile

  insert into public.programs (user_id, assigned_by, name) values (p_user, p_coach, 'smoke') returning id into v_id;
  insert into public.program_weeks (program_id, week_number) values (v_id, 1);
  insert into public.program_days (program_id, day_index) values (v_id, 1) returning id into v_child;
  insert into public.program_exercises (program_day_id, exercise_id) values (v_child, v_exercise) returning id into v_item;
  insert into public.program_exercise_completions (user_id, program_exercise_id, week_number) values (p_user, v_item, 1);
  insert into public.workout_set_logs (user_id, program_exercise_id, week_number, set_index) values (p_user, v_item, 1, 1);

  insert into public.nutrition_plans (user_id, assigned_by, name) values (p_user, p_coach, 'smoke') returning id into v_id;
  insert into public.nutrition_plan_targets (plan_id, day_type) values (v_id, 'both');
  insert into public.nutrition_plan_meals (plan_id, slot_index) values (v_id, 1) returning id into v_child;
  insert into public.nutrition_plan_options (plan_meal_id) values (v_child) returning id into v_item;
  insert into public.nutrition_plan_option_items (option_id, name) values (v_item, 'smoke');

  insert into public.supplement_plans (user_id, assigned_by, name) values (p_user, p_coach, 'smoke') returning id into v_id;
  insert into public.supplement_plan_items (plan_id, name) values (v_id, 'smoke');
  insert into public.supplement_intake_logs (user_id, taken_on, supplement_name) values (p_user, current_date, 'smoke');

  foreach v_child in array array[null, p_coach] loop -- theirs, and one that the coach assigned
    insert into public.meals (user_id, assigned_by, name, meal_type) values (p_user, v_child, 'smoke', 'lunch') returning id into v_id;
    insert into public.meal_items (meal_id, user_id, name) values (v_id, p_user, 'smoke');
    insert into public.routines (user_id, assigned_by, name) values (p_user, v_child, 'smoke') returning id into v_id;
    insert into public.routine_exercises (routine_id, user_id, exercise_id) values (v_id, p_user, v_exercise);
  end loop;

  insert into public.workout_logs (user_id, routine_name) values (p_user, 'smoke');
  insert into public.body_measurements (user_id, measured_on) values (p_user, current_date - 1);
  insert into public.client_notes (client_id, updated_by) values (p_user, p_coach);
  insert into public.coach_notifications (client_id, kind, dedupe_key) values (p_user, 'inactive', 'smoke ' || p_user);
  insert into public.content_requests (user_id, kind) values (p_user, 'program');
  insert into public.memberships (client_id, coach_id) values (p_user, p_coach) on conflict do nothing;
  insert into public.push_tokens (token, user_id, platform) values ('ExponentPushToken[smoke-' || p_user || ']', p_user, 'android');
  insert into public.premium_log (client_id, client_name, kind) values (p_user, 'smoke', 'purchase');
  insert into public.subscriptions (user_id, product_id, store, environment, status) values (p_user, 'smoke', 'play_store', 'sandbox', 'expired');
end $$;

do $$
declare
  v_coach   uuid;
  v_a       uuid := gen_random_uuid();
  v_b       uuid := gen_random_uuid();
  v_all     bigint;  -- rows in the table
  v_each    bigint;  -- the first client's, and as many of the second's
  v_free    bigint;  -- and those that the coach did not assign
  v_value   text;    -- what one of these has in `col`
  v_own     text;    -- adds a copy of one of the first client's rows
  v_others  text;    -- and of one of the second's
  v_claimed text;    -- and one that says that the coach assigned it, where a client could say so
  v_text    text;
  t         record;
begin
  select id into v_coach from public.profiles where role = 'coach' limit 1;
  assert v_coach is not null, 'there is no coach to act as';

  -- 1. Policies ask who is there once per query. Written bare, PostgreSQL calls the function for
  --    every row it looks at: (select public.is_coach()), (select auth.uid()).
  perform set_config('search_path', '', true);
  select string_agg(format('«%s» on %s', p.policyname, p.tablename), ', ' order by p.tablename, p.policyname) into v_text
    from pg_catalog.pg_policies p
   where p.schemaname = 'public'
     and replace(replace(concat(p.qual, ' ', p.with_check),
                 '( SELECT public.is_coach() AS is_coach)', ''),
                 '( SELECT auth.uid() AS uid)', '') ~ '(is_coach|auth\.uid)\(\)';
  perform set_config('search_path', 'public', true);
  assert v_text is null, format('1: these policies ask once per row: %s', v_text);

  -- 2. Whose a row is, by table, and what a client may do with their own and the coach with everybody's:
  --    r read, a add, c change, d delete.
  create temp table expected (tbl text, whose text, client text, coach text);
  insert into expected values
    ('profiles',                     't.id',        'rac',  'rc'),
    ('programs',                     't.user_id',   'r',    'racd'),
    ('program_weeks',                '(select p.user_id from public.programs p where p.id = t.program_id)', 'r', 'racd'),
    ('program_days',                 '(select p.user_id from public.programs p where p.id = t.program_id)', 'r', 'racd'),
    ('program_exercises',            '(select p.user_id from public.program_days d join public.programs p on p.id = d.program_id where d.id = t.program_day_id)', 'r', 'racd'),
    ('program_exercise_completions', 't.user_id',   'racd', 'r'),
    ('workout_set_logs',             't.user_id',   'racd', 'r'),
    ('nutrition_plans',              't.user_id',   'r',    'racd'),
    ('nutrition_plan_targets',       '(select p.user_id from public.nutrition_plans p where p.id = t.plan_id)', 'r', 'racd'),
    ('nutrition_plan_meals',         '(select p.user_id from public.nutrition_plans p where p.id = t.plan_id)', 'r', 'racd'),
    ('nutrition_plan_options',       '(select p.user_id from public.nutrition_plan_meals m join public.nutrition_plans p on p.id = m.plan_id where m.id = t.plan_meal_id)', 'r', 'racd'),
    ('nutrition_plan_option_items',  '(select p.user_id from public.nutrition_plan_options o join public.nutrition_plan_meals m on m.id = o.plan_meal_id join public.nutrition_plans p on p.id = m.plan_id where o.id = t.option_id)', 'r', 'racd'),
    ('supplement_plans',             't.user_id',   'r',    'racd'),
    ('supplement_plan_items',        '(select p.user_id from public.supplement_plans p where p.id = t.plan_id)', 'r', 'racd'),
    ('supplement_intake_logs',       't.user_id',   'racd', 'r'),
    ('meals',                        't.user_id',   'racd', 'racd'),
    ('meal_items',                   't.user_id',   'racd', 'racd'),
    ('routines',                     't.user_id',   'racd', 'racd'),
    ('routine_exercises',            't.user_id',   'racd', 'racd'),
    ('workout_logs',                 't.user_id',   'racd', 'racd'),
    ('body_measurements',            't.user_id',   'racd', 'r'),
    ('client_notes',                 't.client_id', '',     'racd'),
    ('coach_notifications',          't.client_id', '',     'rcd'),
    ('content_requests',             't.user_id',   'r',    'rc'),
    ('memberships',                  't.client_id', 'r',    'racd'),
    ('subscriptions',                't.user_id',   'r',    'r'),
    ('premium_log',                  't.client_id', '',     'r'),
    ('push_tokens',                  't.user_id',   'racd', '');

  select string_agg(distinct p.tablename, ', ') into v_text from pg_policies p
   where p.schemaname = 'public' and p.tablename not in (select e.tbl from expected e)
     and p.tablename not in ('exercises', 'bodyparts', 'app_sound_settings'); -- the same for everybody: section 7
  assert v_text is null, format('2: say in `expected` who does what in these tables: %s', v_text);
  select string_agg(c.relname, ', ') into v_text from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity;
  assert v_text is null, format('2: these tables have no row level security: %s', v_text);

  insert into public.exercises (name) values ('smoke in use'), ('smoke'); -- the second to try to delete it
  perform pg_temp.fill(v_a, v_coach), pg_temp.fill(v_b, v_coach);

  for t in
    -- `col`: a column to change, one that signed-in people may change if there is any. `owner`: the one that says whose
    -- a row is. `free`: a client may change the row; those that the coach assigned are read-only.
    select e.*, c.col, 'public.' || quote_ident(e.tbl) as name,
           case when has_column_privilege('authenticated', 'public.' || e.tbl, c.col, 'update') then '0' else '42501' end as no_change,
           case when has_table_privilege('authenticated', 'public.' || e.tbl, 'delete') then '0' else '42501' end as no_delete,
           case when e.whose like 't.%' then substr(e.whose, 3) end as owner,
           case e.tbl when 'meals' then 't.assigned_by is null' when 'routines' then 't.assigned_by is null'
                      when 'meal_items' then 'not public.is_assigned_meal(t.meal_id)'
                      when 'routine_exercises' then 'not public.is_assigned_routine(t.routine_id)' else 'true' end as free
      from expected e,
           lateral (select a.attname as col from pg_attribute a
                     where a.attrelid = ('public.' || e.tbl)::regclass and a.attnum > 0 and not a.attisdropped
                     order by has_column_privilege('authenticated', a.attrelid, a.attname, 'update') desc,
                              a.attname ~ '(^id|_id|_by|^token)$', a.attnum limit 1) c
  loop
    perform pg_temp.act_as_owner();
    v_all  := pg_temp.count_of(t.tbl);
    v_each := pg_temp.count_of(format('%I t where %s = %L', t.tbl, t.whose, v_a));
    v_free := pg_temp.count_of(format('%I t where %s = %L and %s', t.tbl, t.whose, v_a, t.free));
    assert v_free > 0 and v_each = pg_temp.count_of(format('%I t where %s = %L', t.tbl, t.whose, v_b)),
      format('2: %s has rows of both clients to try with', t.tbl);
    execute format('select t.%I::text from %s t where %s = %L and %s limit 1', t.col, t.name, t.whose, v_a, t.free) into v_value;
    v_own     := pg_temp.copy_of(t.tbl, format('%s = %L and %s', t.whose, v_a, t.free));
    v_others  := pg_temp.copy_of(t.tbl, format('%s = %L and %s', t.whose, v_b, t.free));
    v_claimed := case when t.tbl in ('meals', 'routines')
                      then pg_temp.copy_of(t.tbl, format('%s = %L and %s', t.whose, v_a, t.free), jsonb_build_object('assigned_by', v_coach)) end;

    -- 3. A client reads their own rows and nobody else's (of all there are, the real ones too).
    perform pg_temp.act_as(v_a);
    v_text := case t.tbl when 'profiles' then 'and t.role <> ''coach''' else '' end; -- clients do read the coach's
    assert pg_temp.count_of(format('%I t where (%s) is distinct from %L %s', t.tbl, t.whose, v_a, v_text)) = 0,
      format('3: a client sees rows of others in %s', t.tbl);
    assert pg_temp.count_of(format('%I t where %s = %L', t.tbl, t.whose, v_a)) = case when t.client like '%r%' then v_each else 0 end,
      format('3: a client sees their own rows in %s', t.tbl);

    -- 4. And writes to those alone. No `where`: with one, the rule for reading would hide what the rule for
    --    changing or deleting lets through.
    v_text := pg_temp.outcome(format('update %s set %I = %L', t.name, t.col, v_value));
    assert v_text = case when t.client like '%c%' then v_free::text else t.no_change end, format('4: what a client changes in %s: %s', t.tbl, v_text);
    v_text := pg_temp.outcome(format('delete from %s', t.name));
    assert v_text = case when t.client like '%d%' then v_free::text else t.no_delete end, format('4: what a client deletes in %s: %s', t.tbl, v_text);
    v_text := pg_temp.outcome(v_own);
    assert case when t.client like '%a%' then v_text in ('1', '23505') else v_text = '42501' end, format('4: a client adds a row of their own to %s: %s', t.tbl, v_text);
    v_text := pg_temp.outcome(v_others);
    assert v_text = '42501', format('4: a client adds a row of somebody else''s to %s: %s', t.tbl, v_text);
    if t.owner is not null then
      v_text := pg_temp.outcome(format('update %s set %I = %L', t.name, t.owner, v_b));
      assert v_text in ('0', '42501'), format('4: a client gives their rows in %s to somebody else: %s', t.tbl, v_text);
    end if;
    if v_claimed is not null then
      v_text := pg_temp.outcome(v_claimed);
      assert v_text = '42501', format('4: a client adds to %s what the coach would have assigned: %s', t.tbl, v_text);
      v_text := pg_temp.outcome(format('update %s set assigned_by = %L', t.name, v_coach));
      assert v_text = '42501', format('4: a client says that the coach assigned their %s: %s', t.tbl, v_text);
    end if;

    -- 5. The coach reads everybody's rows, and writes to a client's where the panel does.
    perform pg_temp.act_as(v_coach);
    if t.coach like '%r%' then
      assert pg_temp.count_of(t.tbl) = v_all, format('5: the coach sees all of %s', t.tbl);
    else
      assert pg_temp.count_of(format('%I t where %s = %L', t.tbl, t.whose, v_a)) = 0, format('5: the coach sees %s', t.tbl);
    end if;
    v_text := pg_temp.outcome(format('update %s t set %I = %I where %s = %L', t.name, t.col, t.col, t.whose, v_a));
    assert v_text = case when t.coach like '%c%' then v_each::text else t.no_change end, format('5: what the coach changes of a client''s in %s: %s', t.tbl, v_text);
    v_text := pg_temp.outcome(format('delete from %s t where %s = %L', t.name, t.whose, v_a));
    assert v_text = case when t.coach like '%d%' then v_each::text else t.no_delete end, format('5: what the coach deletes of a client''s in %s: %s', t.tbl, v_text);
    v_text := pg_temp.outcome(coalesce(v_claimed, v_own));
    assert case when t.coach like '%a%' then v_text in ('1', '23505') else v_text = '42501' end, format('5: the coach adds a row of a client''s to %s: %s', t.tbl, v_text);
  end loop;

  -- 6. Without an account, nothing (but the names of the body parts).
  perform pg_temp.act_as_owner();
  select string_agg(c.relname, ', ') into v_text from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p') and c.relname <> 'bodyparts'
     and (has_table_privilege('anon', c.oid, 'select, insert, update, delete') or has_any_column_privilege('anon', c.oid, 'select, insert, update'));
  assert v_text is null, format('6: these are open to anyone: %s', v_text);

  -- 7. What is the same for everybody: all read it, and only the coach changes it.
  foreach v_text in array array['exercises', 'app_sound_settings', 'bodyparts'] loop
    perform pg_temp.act_as_owner();
    v_all := pg_temp.count_of(v_text);
    perform pg_temp.act_as(v_a);
    assert pg_temp.count_of(v_text) = v_all, format('7: a client reads %s', v_text);
    perform pg_temp.act_as(v_coach);
    assert pg_temp.count_of(v_text) = v_all, format('7: the coach reads %s', v_text);
  end loop;
  foreach v_text in array array['insert into public.exercises (name) values (''smoke 2'')',
                                'update public.exercises set name = ''smoke 2'' where name = ''smoke''',
                                'delete from public.exercises where name = ''smoke''',
                                'update public.app_sound_settings set rest_done = rest_done'] loop
    perform pg_temp.act_as(v_a);
    assert pg_temp.outcome(v_text) = case when v_text like 'insert%' then '42501' else '0' end, format('7: a client does what only the coach may: %s', v_text);
    perform pg_temp.act_as(v_coach);
    assert pg_temp.outcome(v_text) = '1', format('7: the coach cannot do it: %s (%s)', v_text, pg_temp.outcome(v_text));
  end loop;

  perform pg_temp.act_as_owner();
  raise exception 'SMOKE OK: access rules; nothing was saved';
end $$;
