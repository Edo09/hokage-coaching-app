-- ==========================================================================
-- The policies ask who is there once per query, not once per row.
--
-- They called is_coach() and auth.uid() bare, and PostgreSQL ran those again
-- for every row it looked at. In a copy with a year of made-up data for 10
-- clients, the panel's home page took 4.2 s; with this it takes 0.8 s.
--
-- Inside a select, (select public.is_coach()), it sees that the answer does not
-- depend on the row, asks once and keeps it for the whole query. The meaning is
-- the same: both functions are STABLE, so within one query they cannot answer
-- two different things.
--
-- Only that changes: same policies, names, commands and roles. The migration
-- checks it itself: it compares every policy of `public` before and after,
-- leaving the select aside, and if any of them says something else it stops with
-- everything as it was. Left alone on purpose: premium_lock_*, which were always
-- written this way, and those of storage.objects, which look at one file at a
-- time (nothing to gain, and every photo would wait behind the lock).
--
-- Idempotent. Run with `supabase db query --remote=<ref> --yes -f <this file>`.
-- If it ends with «lock timeout», something was using one of these tables and
-- nothing changed: run it again. Then run supabase/scripts/smoke_access_rules.sql.
-- ==========================================================================

begin;

-- So that every name below, and in the comparison, is written in full.
set local search_path = '';

-- Each change locks its table until the end, with clients reading and saving. All are
-- taken at once and in the order in which the app's queries take them: contents before
-- what they belong to, and last profiles, which is_coach() reads in every query. Taken
-- one by one below, a query that holds one of them and waits for another would stop
-- this. If something holds one for longer, it gives up before clients notice, and before
-- PostgreSQL calls it a deadlock (1 s) and cancels one of the two.
set local lock_timeout = '500ms';
lock table
  public.meal_items, public.meals,
  public.program_exercise_completions, public.workout_set_logs, public.program_exercises, public.program_weeks, public.program_days, public.programs,
  public.nutrition_plan_option_items, public.nutrition_plan_options, public.nutrition_plan_meals, public.nutrition_plan_targets, public.nutrition_plans,
  public.supplement_intake_logs, public.supplement_plan_items, public.supplement_plans,
  public.routine_exercises, public.workout_logs, public.routines, public.exercises,
  public.body_measurements, public.push_tokens, public.app_sound_settings,
  public.client_notes, public.coach_notifications, public.content_requests, public.subscriptions, public.memberships,
  public.profiles
  in access exclusive mode;

-- What each policy says, with the select left aside.
create function pg_temp.what_policies_say()
returns table (tbl name, policy name, kind text, who name[], cmd text, using_ text, check_ text)
language sql stable set search_path = '' as $$
  select tablename, policyname, permissive, roles, cmd,
         replace(replace(qual,       '( SELECT public.is_coach() AS is_coach)', 'public.is_coach()'), '( SELECT auth.uid() AS uid)', 'auth.uid()'),
         replace(replace(with_check, '( SELECT public.is_coach() AS is_coach)', 'public.is_coach()'), '( SELECT auth.uid() AS uid)', 'auth.uid()')
    from pg_catalog.pg_policies
   where schemaname = 'public'
$$;
create temp table policies_before on commit drop as select * from pg_temp.what_policies_say();

-- 1) People ------------------------------------------------------------------------------
alter policy "coach reads all profiles" on public.profiles
  using ((select public.is_coach()));
alter policy "coach updates all profiles" on public.profiles
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "Users can view own profile" on public.profiles
  using ((select auth.uid()) = id);
alter policy "Users can insert own profile" on public.profiles
  with check ((select auth.uid()) = id);
alter policy "Users can update own profile" on public.profiles
  using ((select auth.uid()) = id);

alter policy "coach manages client notes" on public.client_notes
  using ((select public.is_coach())) with check ((select public.is_coach()));

alter policy "coach reads notifications" on public.coach_notifications
  using ((select public.is_coach()));
alter policy "coach marks notifications read" on public.coach_notifications
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "coach deletes notifications" on public.coach_notifications
  using ((select public.is_coach()));

alter policy "coach manages requests" on public.content_requests
  using ((select public.is_coach())) with check ((select public.is_coach()));

alter policy "coach manages memberships" on public.memberships
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client views own membership" on public.memberships
  using (client_id = (select auth.uid()));

alter policy "coach reads subscriptions" on public.subscriptions
  using ((select public.is_coach()));

alter policy "user manages own push tokens" on public.push_tokens
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- 2) The same for everybody: only the coach changes them ------------------------------------
alter policy "coach manages exercises" on public.exercises
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "the coach changes the app sounds" on public.app_sound_settings
  using ((select public.is_coach())) with check ((select public.is_coach()));

-- 3) Programs: the coach's, and each client reads their own ------------------------------------
alter policy "coach all programs" on public.programs
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own programs" on public.programs
  using (user_id = (select auth.uid()));

alter policy "coach all program_weeks" on public.program_weeks
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own program_weeks" on public.program_weeks
  using (exists (select 1 from public.programs p
                  where p.id = program_id and p.user_id = (select auth.uid())));

alter policy "coach all program_days" on public.program_days
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own program_days" on public.program_days
  using (exists (select 1 from public.programs p
                  where p.id = program_id and p.user_id = (select auth.uid())));

alter policy "coach all program_exercises" on public.program_exercises
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own program_exercises" on public.program_exercises
  using (exists (select 1 from public.program_days d
                   join public.programs p on p.id = d.program_id
                  where d.id = program_day_id and p.user_id = (select auth.uid())));

-- 4) Nutrition and supplement plans: the same ---------------------------------------------------
alter policy "coach all nutrition_plans" on public.nutrition_plans
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own nutrition_plans" on public.nutrition_plans
  using (user_id = (select auth.uid()));

alter policy "coach all nutrition_plan_targets" on public.nutrition_plan_targets
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own nutrition_plan_targets" on public.nutrition_plan_targets
  using (exists (select 1 from public.nutrition_plans p
                  where p.id = plan_id and p.user_id = (select auth.uid())));

alter policy "coach all nutrition_plan_meals" on public.nutrition_plan_meals
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own nutrition_plan_meals" on public.nutrition_plan_meals
  using (exists (select 1 from public.nutrition_plans p
                  where p.id = plan_id and p.user_id = (select auth.uid())));

alter policy "coach all nutrition_plan_options" on public.nutrition_plan_options
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own nutrition_plan_options" on public.nutrition_plan_options
  using (exists (select 1 from public.nutrition_plan_meals m
                   join public.nutrition_plans p on p.id = m.plan_id
                  where m.id = plan_meal_id and p.user_id = (select auth.uid())));

alter policy "coach all nutrition_plan_option_items" on public.nutrition_plan_option_items
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own nutrition_plan_option_items" on public.nutrition_plan_option_items
  using (exists (select 1 from public.nutrition_plan_options o
                   join public.nutrition_plan_meals m on m.id = o.plan_meal_id
                   join public.nutrition_plans p on p.id = m.plan_id
                  where o.id = option_id and p.user_id = (select auth.uid())));

alter policy "coach all supplement_plans" on public.supplement_plans
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own supplement_plans" on public.supplement_plans
  using (user_id = (select auth.uid()));

alter policy "coach all supplement_plan_items" on public.supplement_plan_items
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "client reads own supplement_plan_items" on public.supplement_plan_items
  using (exists (select 1 from public.supplement_plans p
                  where p.id = plan_id and p.user_id = (select auth.uid())));

-- 5) What clients record: theirs, and the coach reads it ---------------------------------------------
alter policy "coach reads all completions" on public.program_exercise_completions
  using ((select public.is_coach()));
alter policy "client manages own completions" on public.program_exercise_completions
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy "coach reads all set logs" on public.workout_set_logs
  using ((select public.is_coach()));
alter policy "client manages own set logs" on public.workout_set_logs
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy "coach reads all supplement intake" on public.supplement_intake_logs
  using ((select public.is_coach()));
alter policy "client manages own supplement intake" on public.supplement_intake_logs
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy "coach reads all measurements" on public.body_measurements
  using ((select public.is_coach()));
alter policy "Users can view own measurements" on public.body_measurements
  using ((select auth.uid()) = user_id);
alter policy "Users can create own measurements" on public.body_measurements
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own measurements" on public.body_measurements
  using ((select auth.uid()) = user_id);
alter policy "Users can delete own measurements" on public.body_measurements
  using ((select auth.uid()) = user_id);

alter policy "coach all workout_logs" on public.workout_logs
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "Users can view own workout logs" on public.workout_logs
  using ((select auth.uid()) = user_id);
alter policy "Users can create own workout logs" on public.workout_logs
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own workout logs" on public.workout_logs
  using ((select auth.uid()) = user_id);
alter policy "Users can delete own workout logs" on public.workout_logs
  using ((select auth.uid()) = user_id);

-- 6) Meals and routines: theirs, but what the coach assigned is read-only (the restrictive ones) ---------
alter policy "coach all meals" on public.meals
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "Users can view own meals" on public.meals
  using ((select auth.uid()) = user_id);
alter policy "Users can create own meals" on public.meals
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own meals" on public.meals
  using ((select auth.uid()) = user_id);
alter policy "Users can delete own meals" on public.meals
  using ((select auth.uid()) = user_id);
alter policy "meals no self-fake assign (ins)" on public.meals
  with check ((select public.is_coach()) or assigned_by is null);
alter policy "meals assigned read-only (upd)" on public.meals
  using ((select public.is_coach()) or assigned_by is null) with check ((select public.is_coach()) or assigned_by is null);
alter policy "meals assigned read-only (del)" on public.meals
  using ((select public.is_coach()) or assigned_by is null);

alter policy "coach all meal_items" on public.meal_items
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "Users can view own meal items" on public.meal_items
  using ((select auth.uid()) = user_id);
alter policy "Users can create own meal items" on public.meal_items
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own meal items" on public.meal_items
  using ((select auth.uid()) = user_id);
alter policy "Users can delete own meal items" on public.meal_items
  using ((select auth.uid()) = user_id);
alter policy "items of assigned read-only (upd)" on public.meal_items
  using ((select public.is_coach()) or not public.is_assigned_meal(meal_id));
alter policy "items of assigned read-only (del)" on public.meal_items
  using ((select public.is_coach()) or not public.is_assigned_meal(meal_id));

alter policy "coach all routines" on public.routines
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "Users can view own routines" on public.routines
  using ((select auth.uid()) = user_id);
alter policy "Users can create own routines" on public.routines
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own routines" on public.routines
  using ((select auth.uid()) = user_id);
alter policy "Users can delete own routines" on public.routines
  using ((select auth.uid()) = user_id);
alter policy "routines no self-fake assign (ins)" on public.routines
  with check ((select public.is_coach()) or assigned_by is null);
alter policy "routines assigned read-only (upd)" on public.routines
  using ((select public.is_coach()) or assigned_by is null) with check ((select public.is_coach()) or assigned_by is null);
alter policy "routines assigned read-only (del)" on public.routines
  using ((select public.is_coach()) or assigned_by is null);

alter policy "coach all routine_exercises" on public.routine_exercises
  using ((select public.is_coach())) with check ((select public.is_coach()));
alter policy "Users can view own exercises" on public.routine_exercises
  using ((select auth.uid()) = user_id);
alter policy "Users can create own exercises" on public.routine_exercises
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own exercises" on public.routine_exercises
  using ((select auth.uid()) = user_id);
alter policy "Users can delete own exercises" on public.routine_exercises
  using ((select auth.uid()) = user_id);
alter policy "exercises of assigned read-only (upd)" on public.routine_exercises
  using ((select public.is_coach()) or not public.is_assigned_routine(routine_id));
alter policy "exercises of assigned read-only (del)" on public.routine_exercises
  using ((select public.is_coach()) or not public.is_assigned_routine(routine_id));

-- 7) Nothing else changed, or nothing changes at all ----------------------------------------------------------
do $$
declare
  v_changed text;
begin
  select string_agg(distinct format('«%s» on %s', d.policy, d.tbl), ', ') into v_changed
    from ((select * from pg_temp.policies_before except select * from pg_temp.what_policies_say())
          union all
          (select * from pg_temp.what_policies_say() except select * from pg_temp.policies_before)) d;
  if v_changed is not null then
    raise exception 'these policies would say something else, so nothing was changed: %', v_changed;
  end if;
end $$;
drop function pg_temp.what_policies_say();

commit;
