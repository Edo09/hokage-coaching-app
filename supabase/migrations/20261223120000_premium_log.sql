-- ==========================================================================
-- The payments history: one row for everything that happens around Premium.
--
-- Until now revenuecat_events kept the store's messages (server only, nobody
-- could read them), and subscriptions, memberships and premium_settings kept
-- only how things are NOW, so «when did her Premium turn off, and why?» had no
-- answer. premium_log keeps the answer, and the coach reads it in the panel
-- («Historial de pagos», and on each client's Membresía tab).
--
-- What writes it, always from a trigger, never from the app or the panel:
--   revenuecat_events   every purchase, renewal, cancellation, refund, failed
--                       charge… the store reports, whether it could be handled
--                       or not (the row is updated when the webhook finishes)
--   memberships         what the coach does by hand: create, renew, pause,
--                       resume, cancel, change the plan or the price, delete
--   subscriptions and memberships
--                       premium_on / premium_off, when a client's access really
--                       changes. The answer is premium_source_for(), the one
--                       rule, so with two sources it stays on until both end.
--                       It is about the client, whatever the switch says
--   premium_settings    the switch
--   an hourly job       what ends by the calendar, which touches no row
--
-- Three promises:
--   * It never gets in the way. A history row that cannot be written raises a
--     warning in the Postgres log; the purchase, the membership or the deleted
--     account goes through all the same.
--   * Nobody edits it: the coach may read, no role may write.
--   * It outlives the account, without the person: client_id is not a foreign key,
--     so the payments stay, and the name is erased with the account (the privacy
--     page promises that).
--
-- The coach's private notes on a membership are never copied here.
--
-- Idempotent. Run with `supabase db query --remote=<ref> --yes -f <this file>`.
-- supabase/scripts/smoke_premium_log.sql checks it.
-- ==========================================================================

begin;

-- 1) The table ------------------------------------------------------------------------
create table if not exists public.premium_log (
  id          bigint generated always as identity primary key,
  -- When it happened: the store's own time for its events, now for the rest.
  at          timestamptz not null default now(),
  -- Null for the switch, and for a purchase that belongs to no account.
  client_id   uuid,
  client_name text,
  kind        text not null check (kind in (
    -- the store (RevenueCat)
    'purchase', 'renewal', 'one_time_purchase', 'cancellation', 'uncancellation', 'refund', 'refund_reversed',
    'billing_issue', 'expiration', 'product_change', 'paused', 'extended', 'transfer', 'temporary_grant', 'store_other',
    -- the coach's memberships
    'membership_created', 'membership_renewed', 'membership_updated', 'membership_paused', 'membership_resumed',
    'membership_cancelled', 'membership_ended', 'membership_deleted',
    -- the client's access
    'premium_on', 'premium_off',
    -- the switch
    'enforcement_on', 'enforcement_off')),
  data        jsonb not null default '{}'::jsonb,
  -- RevenueCat's id, so a delivery and its retries are one row.
  event_id    text unique
);
create index if not exists idx_premium_log_at     on public.premium_log (at desc, id desc);
create index if not exists idx_premium_log_client on public.premium_log (client_id, at desc, id desc);

alter table public.premium_log enable row level security;
drop policy if exists "coach reads the premium log" on public.premium_log;
create policy "coach reads the premium log" on public.premium_log for select
  using ((select public.is_coach()));

revoke all on public.premium_log from anon, authenticated, service_role;
grant select on public.premium_log to authenticated, service_role;

-- 2) Small helpers ----------------------------------------------------------------------
-- What to call a client; null once the account is gone.
create or replace function public.premium_log_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(btrim(p.display_name), ''), p.email) from public.profiles p where p.id = p_user
$$;

-- RevenueCat's milliseconds as a moment; null when it is not a number.
create or replace function public.revenuecat_ms(p_ms jsonb)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_ms) = 'number' then to_timestamp((p_ms #>> '{}')::numeric / 1000) end
$$;

-- 3) Premium on and off -------------------------------------------------------------------
-- Compares the client's access with what the log last said and writes only a
-- change. p_cause is what ended, for a premium_off.
create or replace function public.log_premium_access(p_user uuid, p_cause text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source  text := public.premium_source_for(p_user);
  v_because text := coalesce(v_source, p_cause);
  v_was_on  boolean;
begin
  if v_source = 'coach' then
    return;
  end if;
  select l.kind = 'premium_on' into v_was_on
    from public.premium_log l
   where l.client_id = p_user and l.kind in ('premium_on', 'premium_off')
   order by l.id desc limit 1;
  if (v_source is not null) = coalesce(v_was_on, false) then
    return;
  end if;
  insert into public.premium_log (client_id, client_name, kind, data)
  values (p_user, public.premium_log_name(p_user),
          case when v_source is not null then 'premium_on' else 'premium_off' end,
          jsonb_strip_nulls(jsonb_build_object(
            'source', v_because,
            -- A tester's purchase turns Premium on like any other; say it was a test.
            'environment', case when v_because = 'subscription' then
              (select s.environment from public.subscriptions s where s.user_id = p_user) end,
            'account_deleted', case when not exists (select 1 from public.profiles p where p.id = p_user) then true end)));
end;
$$;

-- 4) The store's events ----------------------------------------------------------------------
-- One row per event, written when it arrives and brought up to date when the
-- webhook finishes with it. What is not about a payment is left out (the
-- dashboard's test button, experiments, in-app currency); a type RevenueCat
-- adds later is logged as store_other, by its name.
create or replace function public.log_store_event(p_event public.revenuecat_events)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev       jsonb := coalesce(p_event.payload -> 'event', '{}'::jsonb);
  v_reason text  := coalesce(ev ->> 'cancel_reason', ev ->> 'expiration_reason');
  v_local  boolean := jsonb_typeof(ev -> 'price_in_purchased_currency') = 'number' and nullif(ev ->> 'currency', '') is not null;
  v_client uuid;
begin
  if p_event.event_type in ('TEST', 'EXPERIMENT_ENROLLMENT', 'EXPERIMENT_EXPOSURE',
                            'VIRTUAL_CURRENCY_TRANSACTION', 'INVOICE_ISSUANCE') then
    return;
  end if;

  -- Whose it is: any id the event carries that is an account, or was one (a
  -- store keeps charging a client who deleted theirs without cancelling).
  select c.uid into v_client
    from (select ids.pref,
                 case when ids.x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ids.x::uuid end as uid
            from (select 1 as pref, p_event.app_user_id as x
                  union all select 2, ev ->> 'original_app_user_id'
                  union all select 3, t.x from jsonb_array_elements_text(
                    case when jsonb_typeof(ev -> 'transferred_to') = 'array' then ev -> 'transferred_to' else '[]' end) as t(x)
                  union all select 4, a.x from jsonb_array_elements_text(
                    case when jsonb_typeof(ev -> 'aliases') = 'array' then ev -> 'aliases' else '[]' end) as a(x)
                 ) ids) c
    left join public.profiles p on p.id = c.uid
   where p.id is not null or exists (select 1 from public.premium_log l where l.client_id = c.uid)
   order by p.id is null, c.pref
   limit 1;

  insert into public.premium_log (at, client_id, client_name, kind, data, event_id)
  values (
    coalesce(p_event.event_at, p_event.received_at),
    v_client,
    public.premium_log_name(v_client),
    case p_event.event_type
      when 'INITIAL_PURCHASE'            then 'purchase'
      when 'RENEWAL'                     then 'renewal'
      when 'NON_RENEWING_PURCHASE'       then 'one_time_purchase'
      -- RevenueCat has no refund event: it is a cancellation by customer support.
      when 'CANCELLATION'                then case when v_reason = 'CUSTOMER_SUPPORT' then 'refund' else 'cancellation' end
      when 'UNCANCELLATION'              then 'uncancellation'
      when 'REFUND_REVERSED'             then 'refund_reversed'
      when 'BILLING_ISSUE'               then 'billing_issue'
      when 'EXPIRATION'                  then 'expiration'
      when 'PRODUCT_CHANGE'              then 'product_change'
      when 'SUBSCRIPTION_PAUSED'         then 'paused'
      when 'SUBSCRIPTION_EXTENDED'       then 'extended'
      when 'TRANSFER'                    then 'transfer'
      when 'TEMPORARY_ENTITLEMENT_GRANT' then 'temporary_grant'
      else 'store_other'
    end,
    jsonb_strip_nulls(jsonb_build_object(
      'type',           p_event.event_type,
      'product_id',     ev ->> 'product_id',
      'new_product_id', ev ->> 'new_product_id',
      'store',          lower(ev ->> 'store'),
      'environment',    lower(ev ->> 'environment'),
      'period_type',    lower(ev ->> 'period_type'),
      -- What the client paid, in their currency; else RevenueCat's figure in dollars.
      'amount',         case when v_local then ev -> 'price_in_purchased_currency'
                             when jsonb_typeof(ev -> 'price') = 'number' then ev -> 'price' end,
      'currency',       case when v_local then ev ->> 'currency'
                             when jsonb_typeof(ev -> 'price') = 'number' then 'USD' end,
      'reason',         v_reason,
      'ends_at',        public.revenuecat_ms(ev -> 'expiration_at_ms'),
      'grace_ends_at',  public.revenuecat_ms(ev -> 'grace_period_expiration_at_ms'),
      'resumes_at',     public.revenuecat_ms(ev -> 'auto_resume_at_ms'),
      'outcome',        p_event.outcome,
      'error',          p_event.error)),
    p_event.event_id)
  on conflict (event_id) do update
    set client_id = excluded.client_id, client_name = excluded.client_name, data = excluded.data;
end;
$$;

create or replace function public.trg_log_store_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform public.log_store_event(new);
  exception when others then
    raise warning 'premium_log: store event % not logged: %', new.event_id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists trg_log_store_event on public.revenuecat_events;
create trigger trg_log_store_event
  after insert or update of outcome, error on public.revenuecat_events
  for each row execute function public.trg_log_store_event();

-- 5) The store subscription's effect on access ---------------------------------------------------
create or replace function public.trg_log_subscription_access()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
begin
  begin
    perform public.log_premium_access(v_user, 'subscription');
  exception when others then
    raise warning 'premium_log: access of % not logged: %', v_user, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists trg_log_subscription_access on public.subscriptions;
create trigger trg_log_subscription_access
  after insert or update or delete on public.subscriptions
  for each row execute function public.trg_log_subscription_access();

-- 6) The coach's memberships --------------------------------------------------------------------------
-- data holds how the membership is after the change and, under «before», only
-- what changed. Saving the same again, or only the private notes, is nothing.
create or replace function public.trg_log_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m        public.memberships%rowtype;
  v_before jsonb := '{}'::jsonb;
  v_later  boolean;
  v_kind   text;
begin
  if tg_op = 'DELETE' then m := old; else m := new; end if;
  begin
    if tg_op = 'UPDATE' then
      select coalesce(jsonb_object_agg(f.name, f.was), '{}'::jsonb) into v_before
        from (values
          ('plan',       to_jsonb(nullif(old.plan_name, '')), to_jsonb(nullif(new.plan_name, ''))),
          ('status',     to_jsonb(old.status),                to_jsonb(new.status)),
          ('price',      to_jsonb(old.price),                 to_jsonb(new.price)),
          ('started_at', to_jsonb(old.started_at),            to_jsonb(new.started_at)),
          ('expires_at', to_jsonb(old.expires_at),            to_jsonb(new.expires_at))
        ) as f(name, was, is_now)
       where f.was is distinct from f.is_now;
      if v_before = '{}'::jsonb then
        return null;
      end if;
      v_later := old.expires_at is not null and (new.expires_at is null or new.expires_at > old.expires_at);
      v_kind := case
        when new.status <> old.status and new.status = 'paused'    then 'membership_paused'
        when new.status <> old.status and new.status = 'cancelled' then 'membership_cancelled'
        when new.status <> old.status and new.status = 'expired'   then 'membership_ended'
        when new.status = 'active' and v_later                     then 'membership_renewed'
        when new.status <> old.status                              then 'membership_resumed'
        else 'membership_updated'
      end;
    else
      v_kind := case tg_op when 'INSERT' then 'membership_created' else 'membership_deleted' end;
    end if;

    insert into public.premium_log (client_id, client_name, kind, data)
    values (m.client_id, public.premium_log_name(m.client_id), v_kind,
            jsonb_strip_nulls(jsonb_build_object(
              'plan', nullif(m.plan_name, ''), 'price', m.price, 'status', m.status,
              'started_at', m.started_at, 'expires_at', m.expires_at,
              'by', case when public.is_coach() then 'coach' else 'server' end,
              'account_deleted', case when not exists (select 1 from public.profiles p where p.id = m.client_id) then true end))
            || case when v_before = '{}'::jsonb then '{}'::jsonb else jsonb_build_object('before', v_before) end);

    perform public.log_premium_access(m.client_id, 'membership');
  exception when others then
    raise warning 'premium_log: membership of % not logged: %', m.client_id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists trg_log_membership on public.memberships;
create trigger trg_log_membership
  after insert or update or delete on public.memberships
  for each row execute function public.trg_log_membership();

-- 7) The switch ------------------------------------------------------------------------------------------
create or replace function public.trg_log_premium_switch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.premium_log (kind) values (case when new.enforced then 'enforcement_on' else 'enforcement_off' end);
  exception when others then
    raise warning 'premium_log: the switch was not logged: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists trg_log_premium_switch on public.premium_settings;
create trigger trg_log_premium_switch
  after update of enforced on public.premium_settings
  for each row when (old.enforced is distinct from new.enforced)
  execute function public.trg_log_premium_switch();

-- 8) A deleted account takes its name with it ----------------------------------------------------------------
create or replace function public.trg_log_forget_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    update public.premium_log set client_name = null where client_id = old.id;
  exception when others then
    raise warning 'premium_log: the name of % was not erased: %', old.id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists trg_log_forget_name on public.profiles;
create trigger trg_log_forget_name
  after delete on public.profiles
  for each row execute function public.trg_log_forget_name();

-- 9) What ends by the calendar --------------------------------------------------------------------------------
-- A membership that runs out touches no row, so a job looks for it every hour,
-- and for any other access that is not what the log last said. A subscription
-- past its end is left to the store, which says how it ended (or renews it
-- late), unless it has said nothing for 72 hours.
create or replace function public.log_premium_clock()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.coach_local_date();
  r       record;
begin
  -- The last seven days only: what ran out long before the log began is not news.
  for r in
    select m.client_id, m.plan_name, m.price, m.status, m.started_at, m.expires_at
      from public.memberships m
     where m.status = 'active' and m.expires_at < v_today and m.expires_at >= v_today - 7
       and not exists (select 1 from public.premium_log l
                        where l.client_id = m.client_id and l.kind = 'membership_ended'
                          and l.data -> 'expires_at' = to_jsonb(m.expires_at))
     order by m.expires_at, m.client_id
  loop
    insert into public.premium_log (client_id, client_name, kind, data)
    values (r.client_id, public.premium_log_name(r.client_id), 'membership_ended',
            jsonb_strip_nulls(jsonb_build_object(
              'plan', nullif(r.plan_name, ''), 'price', r.price, 'status', r.status,
              'started_at', r.started_at, 'expires_at', r.expires_at, 'by', 'clock')));
    perform public.log_premium_access(r.client_id, 'membership');
  end loop;

  for r in
    select p.id, exists (select 1 from public.subscriptions s where s.user_id = p.id) as subscribed
      from public.profiles p
     where p.role = 'user'
       and not exists (select 1 from public.subscriptions s
                        where s.user_id = p.id and s.is_premium
                          and s.access_until <= now() and s.access_until > now() - interval '72 hours')
  loop
    perform public.log_premium_access(r.id, case when r.subscribed then 'subscription' else 'membership' end);
  end loop;
end;
$$;

-- 10) Who may call what --------------------------------------------------------------------------------------------
revoke all on function public.premium_log_name(uuid)                     from public, anon, authenticated;
revoke all on function public.revenuecat_ms(jsonb)                       from public, anon, authenticated;
revoke all on function public.log_premium_access(uuid, text)             from public, anon, authenticated;
revoke all on function public.log_store_event(public.revenuecat_events)  from public, anon, authenticated;
revoke all on function public.log_premium_clock()                        from public, anon, authenticated;
revoke all on function public.trg_log_store_event()                      from public, anon, authenticated;
revoke all on function public.trg_log_subscription_access()              from public, anon, authenticated;
revoke all on function public.trg_log_membership()                       from public, anon, authenticated;
revoke all on function public.trg_log_premium_switch()                   from public, anon, authenticated;
revoke all on function public.trg_log_forget_name()                      from public, anon, authenticated;

-- 11) What is already known --------------------------------------------------------------------------------------------
-- The store's past events, and who has Premium as the log begins (without it
-- their next renewal would read as «Premium activado»).
do $$
declare
  e public.revenuecat_events%rowtype;
begin
  for e in select * from public.revenuecat_events order by event_at, received_at loop
    perform public.log_store_event(e);
  end loop;
end $$;

insert into public.premium_log (client_id, client_name, kind, data)
select p.id, public.premium_log_name(p.id), 'premium_on',
       jsonb_strip_nulls(jsonb_build_object('source', a.source, 'initial', true, 'environment',
         case when a.source = 'subscription' then (select s.environment from public.subscriptions s where s.user_id = p.id) end))
  from public.profiles p
 cross join lateral (select public.premium_source_for(p.id) as source) a
 where p.role = 'user' and a.source is not null
   and not exists (select 1 from public.premium_log l
                    where l.client_id = p.id and l.kind in ('premium_on', 'premium_off'))
 order by p.created_at, p.id;

-- 12) Every hour, five past: 00:05 in the coach's time zone is the first after a day ends -----------------------------------
-- cron.schedule with a job name replaces that job, so this is safe to re-run.
select cron.schedule('premium-log-clock', '5 * * * *', 'select public.log_premium_clock()');

-- 13) PostgREST: pick up the new table (sent on commit) ------------------------------------------------------------------------
notify pgrst, 'reload schema';

commit;

-- Verify:
--   select kind, count(*) from public.premium_log group by 1 order by 1;
--   select tgname from pg_trigger where tgname like 'trg_log_%' order by 1;                -- 5 rows
--   select jobname, schedule from cron.job where jobname = 'premium-log-clock';             -- 1 row
--   select at, client_name, kind, data from public.premium_log order by at desc, id desc limit 20;
