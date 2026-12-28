-- ==========================================================================
-- Premium: a renewal that is late does not lock the client who pays.
--
-- A subscription renews on the store's clock, and the news reaches us after
-- the date: on Google Play, minutes or hours after it
-- (https://www.revenuecat.com/docs/customers/google-play-renewal-extensions).
-- Until now access ended on that very second, so a client whose plan was
-- renewing could open the app to «Tu acceso terminó» and a button to pay
-- again. The 72 hours of premium_content_access_for() did not help: they keep
-- the coach's content readable, but the app hides it as soon as
-- get_my_access() says there is no access.
--
-- A subscription the store is set to renew (status active, will_renew) now
-- goes on counting for those same 72 hours. Everything else ends on its date,
-- as before: a cancelled one, one whose charge failed, a membership. And what
-- says it is over ends it at once: an expiration, a refund. An expiration we
-- never hear of can only delay the end, not keep access open.
--
-- The rule is read from these two functions by all that asks for it: the app
-- (get_my_access), the locks, request_content, the coach's notices and pushes,
-- the panel (coach_client_access) and the payments history. While the switch
-- is off (premium_settings.enforced) nobody notices anything.
--
-- Its other half is in the Edge Functions (_shared/subscription-sync.ts): in
-- those hours RevenueCat still answers with the old period, and storing that
-- would end what this keeps open.
--
-- Idempotent. Run with `supabase db query --remote=<ref> --yes -f <this file>`.
-- supabase/scripts/smoke_premium.sql checks it (sections 2, 3 and 13) and
-- smoke_premium_log.sql what it means for the history (section 6).
-- ==========================================================================

begin;

-- Who grants access to this user, the switch ignored. The one place the rule
-- is written. A subscription counts until its access_until, and one set to
-- renew for 72 hours more. A membership counts while its status is active and
-- its date (the coach's calendar day) has not passed.
create or replace function public.premium_source_for(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (select 1 from public.profiles p
                  where p.id = p_user and p.role = 'coach') then 'coach'
    when exists (select 1 from public.subscriptions s
                  where s.user_id = p_user and s.is_premium
                    and (s.access_until > now()
                         or (s.status = 'active' and s.will_renew
                             and s.access_until > now() - interval '72 hours'))) then 'subscription'
    when exists (select 1 from public.memberships m
                  where m.client_id = p_user and m.status = 'active'
                    and (m.expires_at is null or m.expires_at >= public.coach_local_date())) then 'membership'
  end
$$;

-- When the access that exists now ends: the later end among the sources that
-- grant it. Null when it never ends (the coach, an open-ended membership or
-- grant) and when there is no access at all, so read it beside has_access. For
-- a subscription whose renewal is late it is the date it was to renew on, which
-- is past: the app counts from there (hasAccessNow and msUntilAccessEnds,
-- src/utils/subscription.ts). The sources are those of premium_source_for.
create or replace function public.premium_ends_at_for(p_user uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (select 1 from public.profiles p where p.id = p_user and p.role = 'coach') then null
    else nullif(
      (select max(g.ends_at) from (
         select s.access_until as ends_at
           from public.subscriptions s
          where s.user_id = p_user and s.is_premium
            and (s.access_until > now()
                 or (s.status = 'active' and s.will_renew
                     and s.access_until > now() - interval '72 hours'))
         union all
         select case when m.expires_at is null then 'infinity'::timestamptz
                     else public.coach_day_end(m.expires_at) end
           from public.memberships m
          where m.client_id = p_user and m.status = 'active'
            and (m.expires_at is null or m.expires_at >= public.coach_local_date())
       ) g),
      'infinity'::timestamptz)
  end
$$;

commit;
