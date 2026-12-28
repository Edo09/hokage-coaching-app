-- ==========================================================================
-- Smoke test for the payments history:
--   supabase/migrations/20261223120000_premium_log.sql
--
-- Run it after the migration. It makes two clients of its own, acts as the
-- webhook, as the coach and as a client, checks what each step writes to
-- premium_log with assert, and ends with
--
--   ERROR:  SMOKE OK: premium log; nothing was saved
--
-- which rolls everything back, the two clients included. Any other error names
-- the rule that failed.
-- ==========================================================================

-- Session-local helpers; they go away with the rollback.
create function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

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

-- The SQLSTATE a statement raises under the current role, or null if it ran.
create function pg_temp.sqlstate_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate;
end $$;

-- One webhook delivery, start to end, as the Edge Function does it.
create function pg_temp.deliver(p_id text, p_type text, p_user text, p_extra jsonb, p_outcome text default 'synced',
                                p_error text default null) returns void language plpgsql as $$
begin
  perform pg_temp.act_as_server();
  perform public.record_revenuecat_event(p_id, p_type, p_user, now() - interval '1 minute',
    jsonb_build_object('api_version', '1.0', 'event',
      jsonb_build_object('id', p_id, 'type', p_type, 'app_user_id', p_user, 'store', 'APP_STORE',
                         'environment', 'PRODUCTION', 'product_id', 'smoke_monthly') || p_extra));
  if p_outcome is not null then
    perform public.finish_revenuecat_event(p_id, p_outcome, p_error);
  end if;
  perform pg_temp.act_as_owner();
end $$;

-- What the sync stores after a delivery: a live, a cancelled or an ended subscription.
create function pg_temp.sync(p_user uuid, p_status text, p_until timestamptz) returns void language plpgsql as $$
begin
  perform pg_temp.act_as_server();
  assert public.apply_subscription_snapshot(p_user, jsonb_build_object(
      'product_id', 'smoke_monthly', 'store', 'app_store', 'environment', 'production', 'status', p_status,
      'is_premium', p_status <> 'expired', 'will_renew', p_status = 'active',
      'expires_at', p_until, 'access_until', p_until, 'rc_app_user_id', p_user::text),
    clock_timestamp()) = 'applied', 'the snapshot was not applied';
  perform pg_temp.act_as_owner();
end $$;

-- The panel's own write (services/clients.ts): an upsert on client_id.
create function pg_temp.save_membership(p_coach uuid, p_client uuid, p_set text) returns void language plpgsql as $$
begin
  perform pg_temp.act_as(p_coach);
  execute format('insert into public.memberships (client_id, coach_id) values (%L, %L) '
                 || 'on conflict (client_id) do update set coach_id = excluded.coach_id, %s', p_client, p_coach, p_set);
  perform pg_temp.act_as_owner();
end $$;

-- The kinds logged for a client after a given row, oldest first.
create function pg_temp.since(p_user uuid, p_id bigint) returns text language sql as $$
  select coalesce(string_agg(l.kind, ', ' order by l.id), '') from public.premium_log l
   where l.client_id = p_user and l.id > p_id
$$;
create function pg_temp.top() returns bigint language sql as $$
  select coalesce(max(id), 0) from public.premium_log
$$;

do $$
declare
  v_coach  uuid;
  v_ana    uuid := gen_random_uuid();
  v_beto   uuid := gen_random_uuid();
  v_today  date := public.coach_local_date();
  v_end    timestamptz := date_trunc('second', now()) + interval '30 days';
  v_top    bigint;
  v_n      bigint;
  v_t      text[];
  r        public.premium_log%rowtype;
begin
  select id into v_coach from public.profiles where role = 'coach' limit 1;
  assert v_coach is not null, 'there is no coach to act as';
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_ana,  'smoke-ana-'  || v_ana  || '@example.test', '{"display_name":"Smoke Ana"}'),
    (v_beto, 'smoke-beto-' || v_beto || '@example.test', '{"display_name":"Smoke Beto"}');
  assert (select count(*) from public.profiles where id in (v_ana, v_beto) and role = 'user') = 2,
    'the two clients were not created';
  update public.premium_settings set enforced = false;

  -- ---- 1. A purchase, from the store to the log ---------------------------------------

  v_top := pg_temp.top();
  perform pg_temp.deliver('smoke-log-buy', 'INITIAL_PURCHASE', v_ana::text, jsonb_build_object(
    'price', 9.99, 'price_in_purchased_currency', 599.5, 'currency', 'DOP', 'period_type', 'NORMAL',
    'expiration_at_ms', extract(epoch from v_end) * 1000), null);
  assert pg_temp.since(v_ana, v_top) = 'purchase', '1: the delivery is in the log as soon as it arrives';
  select * into r from public.premium_log where event_id = 'smoke-log-buy';
  assert r.data ->> 'outcome' = 'received', '1: not handled yet';
  assert r.client_id = v_ana and r.client_name = 'Smoke Ana', '1: it says who';
  assert r.at = now() - interval '1 minute', '1: and when it happened at the store, not when it was written';
  assert (r.data ->> 'amount')::numeric = 599.5 and r.data ->> 'currency' = 'DOP', '1: what the client paid, in their currency';
  assert r.data ->> 'product_id' = 'smoke_monthly' and r.data ->> 'store' = 'app_store'
     and r.data ->> 'environment' = 'production', '1: what they bought and where';
  assert (r.data ->> 'ends_at')::timestamptz = v_end, '1: and until when it is paid';

  perform pg_temp.sync(v_ana, 'active', v_end);
  perform pg_temp.act_as_server();
  perform public.finish_revenuecat_event('smoke-log-buy', 'synced');
  perform pg_temp.act_as_owner();
  assert pg_temp.since(v_ana, v_top) = 'purchase, premium_on', '1: then Premium turns on, and nothing is written twice';
  assert (select data ->> 'outcome' from public.premium_log where event_id = 'smoke-log-buy') = 'synced',
    '1: the purchase says it was handled';
  select * into r from public.premium_log where client_id = v_ana and kind = 'premium_on';
  assert r.data ->> 'source' = 'subscription' and r.client_name = 'Smoke Ana', '1: on because of the subscription';

  -- ---- 2. Every kind of store event ------------------------------------------------------

  v_top := pg_temp.top();
  perform pg_temp.deliver('smoke-log-renew', 'RENEWAL', v_ana::text, '{"price": 9.99}');
  assert pg_temp.since(v_ana, v_top) = 'renewal', '2: a renewal';
  select * into r from public.premium_log where event_id = 'smoke-log-renew';
  assert (r.data ->> 'amount')::numeric = 9.99 and r.data ->> 'currency' = 'USD',
    '2: with no price in the client''s currency, the one in dollars';
  perform pg_temp.sync(v_ana, 'active', v_end + interval '30 days');
  assert pg_temp.since(v_ana, v_top) = 'renewal', '2: a renewal does not turn Premium on again';

  v_top := pg_temp.top();
  perform pg_temp.deliver('smoke-log-cancel', 'CANCELLATION', v_ana::text, '{"cancel_reason": "UNSUBSCRIBE", "price": 0}');
  perform pg_temp.sync(v_ana, 'cancelled', v_end + interval '30 days');
  assert pg_temp.since(v_ana, v_top) = 'cancellation', '2: a cancellation; Premium stays on until the paid period ends';
  assert (select data ->> 'reason' from public.premium_log where event_id = 'smoke-log-cancel') = 'UNSUBSCRIBE',
    '2: with its reason';

  v_top := pg_temp.top();
  perform pg_temp.deliver('smoke-log-back',    'UNCANCELLATION', v_ana::text, '{}');
  perform pg_temp.deliver('smoke-log-bill',    'BILLING_ISSUE', v_ana::text, jsonb_build_object(
    'grace_period_expiration_at_ms', extract(epoch from v_end) * 1000));
  perform pg_temp.deliver('smoke-log-change',  'PRODUCT_CHANGE', v_ana::text, '{"new_product_id": "smoke_annual"}');
  perform pg_temp.deliver('smoke-log-pause',   'SUBSCRIPTION_PAUSED', v_ana::text, jsonb_build_object(
    'auto_resume_at_ms', extract(epoch from v_end) * 1000));
  perform pg_temp.deliver('smoke-log-extend',  'SUBSCRIPTION_EXTENDED', v_ana::text, '{}');
  perform pg_temp.deliver('smoke-log-once',    'NON_RENEWING_PURCHASE', v_ana::text, '{}');
  perform pg_temp.deliver('smoke-log-temp',    'TEMPORARY_ENTITLEMENT_GRANT', v_ana::text, '{}');
  perform pg_temp.deliver('smoke-log-refund',  'CANCELLATION', v_ana::text,
    '{"cancel_reason": "CUSTOMER_SUPPORT", "price": -9.99, "price_in_purchased_currency": -9.99, "currency": "USD"}');
  perform pg_temp.deliver('smoke-log-unrefund', 'REFUND_REVERSED', v_ana::text, '{}');
  perform pg_temp.deliver('smoke-log-new',     'SOMETHING_NEW', v_ana::text, '{}');
  assert pg_temp.since(v_ana, v_top) = 'uncancellation, billing_issue, product_change, paused, extended, '
    || 'one_time_purchase, temporary_grant, refund, refund_reversed, store_other',
    format('2: one row per event, each with its kind (got: %s)', pg_temp.since(v_ana, v_top));
  assert (select (data ->> 'amount')::numeric from public.premium_log where event_id = 'smoke-log-refund') = -9.99,
    '2: a refund keeps its negative amount';
  assert (select data ->> 'new_product_id' from public.premium_log where event_id = 'smoke-log-change') = 'smoke_annual',
    '2: a plan change says to which';
  assert (select (data ->> 'grace_ends_at')::timestamptz from public.premium_log where event_id = 'smoke-log-bill') = v_end
     and (select (data ->> 'resumes_at')::timestamptz from public.premium_log where event_id = 'smoke-log-pause') = v_end,
    '2: a failed charge says until when it is retried, a pause when it resumes';
  assert (select data ->> 'type' from public.premium_log where event_id = 'smoke-log-new') = 'SOMETHING_NEW',
    '2: a type nobody knows yet is logged by its name';

  -- Not a payment: RevenueCat's own test button and its experiments.
  v_n := (select count(*) from public.premium_log);
  perform pg_temp.deliver('smoke-log-test', 'TEST', v_ana::text, '{}', 'ignored');
  perform pg_temp.deliver('smoke-log-exp', 'EXPERIMENT_ENROLLMENT', v_ana::text, '{}', 'ignored');
  assert (select count(*) from public.premium_log) = v_n, '2: a test event and an experiment are not logged';

  -- Who it was: by any of the ids the event carries, or nobody.
  perform pg_temp.deliver('smoke-log-alias', 'RENEWAL', '$RCAnonymousID:1', jsonb_build_object('aliases',
    jsonb_build_array('$RCAnonymousID:1', upper(v_ana::text))));
  assert (select client_id from public.premium_log where event_id = 'smoke-log-alias') = v_ana,
    '2: a purchase under an anonymous id is the client''s when an alias says so';
  perform pg_temp.deliver('smoke-log-move', 'TRANSFER', null, jsonb_build_object('app_user_id', null,
    'transferred_from', jsonb_build_array(v_beto), 'transferred_to', jsonb_build_array(v_ana)));
  assert (select client_id from public.premium_log where event_id = 'smoke-log-move') = v_ana,
    '2: a transfer belongs to who receives it';
  perform pg_temp.deliver('smoke-log-nobody', 'INITIAL_PURCHASE', '$RCAnonymousID:2', '{"price": 9.99}', 'unknown_user');
  select * into r from public.premium_log where event_id = 'smoke-log-nobody';
  assert r.id is not null and r.client_id is null and r.client_name is null and r.data ->> 'outcome' = 'unknown_user',
    '2: a payment that reached no account is logged too, and says so';

  -- A failure shows its reason, and stops showing it once a retry works.
  perform pg_temp.deliver('smoke-log-fail', 'RENEWAL', v_ana::text, '{}', 'failed', 'RevenueCat 500');
  select * into r from public.premium_log where event_id = 'smoke-log-fail';
  assert r.data ->> 'outcome' = 'failed' and r.data ->> 'error' = 'RevenueCat 500', '2: a failure keeps its reason';
  perform pg_temp.deliver('smoke-log-fail', 'RENEWAL', v_ana::text, '{}');
  select * into r from public.premium_log where event_id = 'smoke-log-fail';
  assert r.data ->> 'outcome' = 'synced' and r.data -> 'error' is null, '2: and drops it when the retry works';
  assert (select count(*) from public.premium_log where event_id = 'smoke-log-fail') = 1, '2: in the same row';

  -- A payload with nothing in it, or with the wrong things, is still an event.
  perform pg_temp.act_as_server();
  assert public.record_revenuecat_event('smoke-log-empty', 'RENEWAL', v_ana::text, null, '{}'::jsonb) = 'new';
  perform pg_temp.act_as_owner();
  assert (select kind from public.premium_log where event_id = 'smoke-log-empty') = 'renewal', '2: an empty payload is logged';
  perform pg_temp.deliver('smoke-log-odd', 'RENEWAL', v_ana::text,
    '{"price": "free", "expiration_at_ms": "soon", "aliases": "none", "store": 7}');
  select * into r from public.premium_log where event_id = 'smoke-log-odd';
  assert r.client_id = v_ana and r.data -> 'amount' is null and r.data -> 'ends_at' is null,
    '2: and a malformed one, without what cannot be read';

  -- ---- 3. The subscription ends --------------------------------------------------------------

  v_top := pg_temp.top();
  perform pg_temp.deliver('smoke-log-end', 'EXPIRATION', v_ana::text, '{"expiration_reason": "UNSUBSCRIBE"}');
  perform pg_temp.sync(v_ana, 'expired', now());
  assert pg_temp.since(v_ana, v_top) = 'expiration, premium_off', '3: the end of the subscription turns Premium off';
  select * into r from public.premium_log where client_id = v_ana and kind = 'premium_off';
  assert r.data ->> 'source' = 'subscription', '3: because of the subscription';
  assert (select data ->> 'reason' from public.premium_log where event_id = 'smoke-log-end') = 'UNSUBSCRIBE', '3: with its reason';

  -- A restore finds it again with no event from the store.
  v_top := pg_temp.top();
  perform pg_temp.sync(v_ana, 'active', v_end);
  assert pg_temp.since(v_ana, v_top) = 'premium_on', '3: a restore that brings Premium back is logged';
  assert (select data ->> 'environment' from public.premium_log where client_id = v_ana order by id desc limit 1) = 'production',
    '3: and says it is a real one';
  perform pg_temp.sync(v_ana, 'expired', now());
  -- A tester's purchase turns Premium on too: the row says it was a test.
  update public.subscriptions set environment = 'sandbox', is_premium = true, access_until = v_end where user_id = v_ana;
  assert (select kind || ' ' || (data ->> 'environment') from public.premium_log where client_id = v_ana order by id desc limit 1)
    = 'premium_on sandbox', '3: a test purchase is marked as one';
  perform pg_temp.sync(v_ana, 'expired', now());

  -- ---- 4. The coach's memberships ----------------------------------------------------------------

  v_top := pg_temp.top();
  perform pg_temp.act_as(v_coach);
  insert into public.memberships (client_id, coach_id, plan_name, status, price, expires_at)
  values (v_beto, v_coach, 'Mensual', 'active', 2000, v_today + 30);
  perform pg_temp.act_as_owner();
  assert pg_temp.since(v_beto, v_top) = 'membership_created, premium_on', '4: a new membership, and Premium on';
  select * into r from public.premium_log where client_id = v_beto and kind = 'membership_created';
  assert r.data ->> 'plan' = 'Mensual' and (r.data ->> 'price')::numeric = 2000 and r.data ->> 'status' = 'active'
     and (r.data ->> 'expires_at')::date = v_today + 30 and r.data ->> 'by' = 'coach', '4: with its terms and who did it';
  assert (select data ->> 'source' from public.premium_log where client_id = v_beto and kind = 'premium_on') = 'membership',
    '4: on because of the membership';

  v_top := pg_temp.top();
  perform pg_temp.save_membership(v_coach, v_beto, format('status = ''active'', expires_at = %L', v_today + 60));
  assert pg_temp.since(v_beto, v_top) = 'membership_renewed', '4: a later end is a renewal, and Premium was already on';
  select * into r from public.premium_log where client_id = v_beto order by id desc limit 1;
  assert (r.data ->> 'expires_at')::date = v_today + 60 and (r.data -> 'before' ->> 'expires_at')::date = v_today + 30,
    '4: from when to when';
  assert r.data -> 'before' -> 'price' is null and r.data -> 'before' -> 'plan' is null, '4: and only what changed';

  v_top := pg_temp.top();
  perform pg_temp.save_membership(v_coach, v_beto, format('status = ''active'', expires_at = %L', v_today + 60));
  perform pg_temp.save_membership(v_coach, v_beto, 'notes = ''algo privado''');
  assert pg_temp.since(v_beto, v_top) = '', '4: saving the same again, or only the private notes, is not logged';

  perform pg_temp.save_membership(v_coach, v_beto, 'price = 2500, plan_name = ''Trimestral''');
  assert pg_temp.since(v_beto, v_top) = 'membership_updated', '4: a change of plan or price';
  select * into r from public.premium_log where client_id = v_beto order by id desc limit 1;
  assert (r.data ->> 'price')::numeric = 2500 and (r.data -> 'before' ->> 'price')::numeric = 2000
     and r.data ->> 'plan' = 'Trimestral' and r.data -> 'before' ->> 'plan' = 'Mensual', '4: before and after';
  assert r.data::text not like '%privado%', '4: the private notes are never copied';

  v_top := pg_temp.top();
  perform pg_temp.save_membership(v_coach, v_beto, 'status = ''paused''');
  perform pg_temp.save_membership(v_coach, v_beto, 'status = ''active''');
  perform pg_temp.save_membership(v_coach, v_beto, 'status = ''cancelled''');
  perform pg_temp.save_membership(v_coach, v_beto, format('status = ''active'', expires_at = %L', v_today + 90));
  perform pg_temp.save_membership(v_coach, v_beto, 'status = ''expired''');
  assert pg_temp.since(v_beto, v_top) = 'membership_paused, premium_off, membership_resumed, premium_on, '
    || 'membership_cancelled, premium_off, membership_renewed, premium_on, membership_ended, premium_off',
    format('4: pause, resume, cancel, renew, end: each with what it did to Premium (got: %s)', pg_temp.since(v_beto, v_top));
  assert (select data ->> 'source' from public.premium_log where client_id = v_beto and kind = 'premium_off' order by id desc limit 1)
    = 'membership', '4: off because of the membership';

  -- Both at once: Premium is on while either one grants it.
  perform pg_temp.save_membership(v_coach, v_ana, 'status = ''active''');
  perform pg_temp.sync(v_ana, 'active', v_end);
  v_top := pg_temp.top();
  perform pg_temp.sync(v_ana, 'expired', now());
  assert pg_temp.since(v_ana, v_top) = '', '4: the subscription ends but the membership goes on: Premium stays on';
  update public.memberships set status = 'paused' where client_id = v_ana;
  assert pg_temp.since(v_ana, v_top) = 'membership_paused, premium_off', '4: and then it does turn off';
  select * into r from public.premium_log where client_id = v_ana and kind = 'membership_paused';
  assert r.data ->> 'by' = 'server', '4: a change made outside the panel says so';

  v_top := pg_temp.top();
  delete from public.memberships where client_id = v_ana;
  assert pg_temp.since(v_ana, v_top) = 'membership_deleted', '4: a deleted membership is logged';

  -- ---- 5. The switch ----------------------------------------------------------------------------------

  v_top := pg_temp.top();
  update public.premium_settings set enforced = true,  updated_at = now();
  update public.premium_settings set enforced = true,  updated_at = now();
  update public.premium_settings set enforced = false, updated_at = now();
  select array_agg(kind order by id) into v_t from public.premium_log where id > v_top;
  assert v_t = array['enforcement_on', 'enforcement_off'], '5: turning the switch on and off is logged, and nothing else';
  assert not exists (select 1 from public.premium_log where id > v_top and client_id is not null), '5: it is about everyone';

  -- ---- 6. What ends by the calendar -------------------------------------------------------------------------
  -- Nobody touches a membership the day it runs out, so the hourly job notes it.
  -- The row is made already past its date, and the log told it was on until then.

  delete from public.memberships where client_id = v_beto;
  insert into public.memberships (client_id, plan_name, status, expires_at) values (v_beto, 'Mensual', 'active', v_today - 1);
  insert into public.premium_log (client_id, client_name, kind, data)
  values (v_beto, 'Smoke Beto', 'premium_on', '{"source": "membership"}');
  v_top := pg_temp.top();
  perform public.log_premium_clock();
  assert pg_temp.since(v_beto, v_top) = 'membership_ended, premium_off', '6: a membership that ran out, and Premium off';
  select * into r from public.premium_log where client_id = v_beto and id > v_top and kind = 'membership_ended';
  assert (r.data ->> 'expires_at')::date = v_today - 1 and r.data ->> 'by' = 'clock', '6: on its date, by itself';
  v_top := pg_temp.top();
  perform public.log_premium_clock();
  assert pg_temp.since(v_beto, v_top) = '', '6: once, not every hour';

  -- A renewal the store sends late is not an end: 72 hours are waited for its word,
  -- by the job and by whatever touches the row meanwhile.
  perform pg_temp.sync(v_ana, 'active', v_end);
  v_top := pg_temp.top();
  update public.subscriptions set access_until = now() - interval '71 hours' where user_id = v_ana;
  assert pg_temp.since(v_ana, v_top) = '', '6: a renewal that is late does not turn Premium off';
  perform public.log_premium_clock();
  assert pg_temp.since(v_ana, v_top) = '', '6: 71 hours after the end the job still waits for the store';
  -- One that was cancelled ends on its date; the job gives its last event the same time to arrive.
  update public.subscriptions set status = 'cancelled', will_renew = false where user_id = v_ana;
  delete from public.premium_log where client_id = v_ana and kind = 'premium_off';
  v_top := pg_temp.top();
  perform public.log_premium_clock();
  assert pg_temp.since(v_ana, v_top) = '', '6: 71 hours after a cancelled one ended the job still waits for the store';
  update public.subscriptions set access_until = now() - interval '73 hours' where user_id = v_ana;
  delete from public.premium_log where client_id = v_ana and kind = 'premium_off';
  v_top := pg_temp.top();
  perform public.log_premium_clock();
  assert pg_temp.since(v_ana, v_top) = 'premium_off', '6: after 72 hours of silence it notes the end';

  -- The coach is nobody's client.
  assert not exists (select 1 from public.premium_log where client_id = v_coach), '6: the coach is never in the log';

  -- ---- 7. Who reads it, and that nobody writes it ---------------------------------------------------------------

  perform pg_temp.act_as(v_coach);
  assert (select count(*) from public.premium_log where client_id = v_ana) > 10, '7: the coach reads the log';
  assert pg_temp.sqlstate_of('insert into public.premium_log (kind) values (''purchase'')') = '42501', '7: but cannot add to it';
  assert pg_temp.sqlstate_of('update public.premium_log set kind = ''purchase''') = '42501', '7: change it';
  assert pg_temp.sqlstate_of('delete from public.premium_log') = '42501', '7: or erase it';
  perform pg_temp.act_as(v_ana);
  assert (select count(*) from public.premium_log) = 0, '7: a client reads nothing, not even their own rows';
  assert pg_temp.sqlstate_of(format('select public.log_premium_access(%L, ''membership'')', v_ana)) = '42501'
     and pg_temp.sqlstate_of('select public.log_premium_clock()') = '42501', '7: nor calls what writes it';
  perform pg_temp.act_as_server();
  assert (select count(*) from public.premium_log) > 0, '7: the server reads it';
  assert pg_temp.sqlstate_of('delete from public.premium_log') = '42501', '7: and does not erase it either';
  perform pg_temp.act_as_owner();
  assert not has_table_privilege('anon', 'public.premium_log', 'select'), '7: signed out: nothing';
  assert (select relrowsecurity from pg_class where oid = 'public.premium_log'::regclass), '7: row security is on';

  -- ---- 8. The account goes, its history stays without the name --------------------------------------------------------------------------

  perform pg_temp.save_membership(v_coach, v_ana, 'status = ''active''');
  v_top := pg_temp.top();
  delete from auth.users where id = v_ana;
  assert not exists (select 1 from public.profiles where id = v_ana), '8: the log does not stop an account from being deleted';
  assert pg_temp.since(v_ana, v_top) = 'membership_deleted, premium_off', format('8: and notes it (got: %s)', pg_temp.since(v_ana, v_top));
  assert (select count(*) from public.premium_log where client_id = v_ana) > 10
     and not exists (select 1 from public.premium_log where client_id = v_ana and client_name is not null),
    '8: every row is still there, and none says who it was';
  assert (select bool_and(client_name = 'Smoke Beto') from public.premium_log where client_id = v_beto),
    '8: nobody else loses their name';
  assert (select bool_and((data ->> 'account_deleted')::boolean) from public.premium_log where client_id = v_ana and id > v_top),
    '8: and these two that the account was deleted, not that a payment ended';
  -- Deleting the app does not cancel the store's subscription: it goes on charging.
  perform pg_temp.deliver('smoke-log-ghost', 'RENEWAL', v_ana::text, '{"price": 9.99}', 'unknown_user');
  select * into r from public.premium_log where event_id = 'smoke-log-ghost';
  assert r.client_id = v_ana and r.client_name is null, '8: a charge to a deleted account is known for one, without the name';

  -- ---- 9. The log never gets in the way of a payment ----------------------------------------------------------------------

  alter table public.premium_log add constraint smoke_broken check (false) not valid;
  perform pg_temp.save_membership(v_coach, v_beto, 'status = ''paused''');
  assert (select status from public.memberships where client_id = v_beto) = 'paused',
    '9: with the log broken the coach''s change is still saved';
  perform pg_temp.deliver('smoke-log-broken', 'INITIAL_PURCHASE', v_beto::text, '{}');
  assert (select outcome from public.revenuecat_events where event_id = 'smoke-log-broken') = 'synced',
    '9: the store''s event is still handled';
  perform pg_temp.sync(v_beto, 'active', v_end);
  assert (select is_premium from public.subscriptions where user_id = v_beto), '9: and the subscription still turns on';
  update public.premium_settings set enforced = true;
  assert (select enforced from public.premium_settings), '9: and so does the switch';

  assert (select count(*) from cron.job where jobname = 'premium-log-clock') = 1, '10: the hourly job is scheduled';

  raise exception 'SMOKE OK: premium log; nothing was saved';
end $$;
