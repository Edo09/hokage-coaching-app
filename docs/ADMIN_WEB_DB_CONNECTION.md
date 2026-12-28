# Admin Web Panel — Database Connection Guide

**Project:** Hokage Coaching — Admin Web Panel
**Stack:** React SPA (Vite) + `@supabase/supabase-js`
**Backend:** the **same** Supabase project the mobile app already uses
**Status:** the coaching database migration is applied and live (`supabase/migrations/20260707120000_coaching_platform.sql`)

This document explains exactly how the web admin panel connects to the database and operates safely under the existing Row-Level Security (RLS) model. It is the source of truth for the panel's data layer.

---

## 1. Overview & Security Model

The panel is a **browser-only React SPA**. It talks to Supabase directly with `@supabase/supabase-js`. There is **no custom backend server** — with one exception (creating client accounts, see §6).

The security model rests on three facts already enforced in the database:

1. **RLS is the boundary, not the client.** Every table has Row-Level Security enabled. What a request can read/write is decided by Postgres based on the caller's JWT — never by trusting the browser.
2. **The coach's power comes from their role, via `is_coach()`.** There is exactly one coach (the gym owner). Their `profiles.role = 'coach'`. A security-definer function `public.is_coach()` returns true for that account, and additive RLS policies grant the coach **full CRUD across every client's data**. Clients (`role = 'user'`) stay scoped to their own rows.
3. **The public key (`sb_publishable_…`) is safe to ship in the browser.** It grants *nothing* on its own — every request is still filtered by RLS against the signed-in user's JWT. The **secret key (`sb_secret_…`), which acts as the `service_role`, is never shipped to the browser**; only the server-side Edge Functions have it (§6.10).

```
┌─────────────────────────┐         public key + coach JWT
│  Admin Web Panel (SPA)  │  ───────────────────────────────►  ┌──────────────────┐
│  @supabase/supabase-js  │        RLS: is_coach() = true       │  Supabase (Postgres) │
└─────────────────────────┘  ◄───────────────────────────────  │  RLS-enforced        │
            │                                                    └──────────────────┘
            │  functions.invoke('create-client')  (coach JWT)            ▲
            ▼                                                             │ service role
┌─────────────────────────┐   SUPABASE_SECRET_KEYS (secret)              │ (server only)
│  Edge Function          │  ──────────────────────────────────────────►┘
│  create-client          │   auth.admin.createUser(...)
└─────────────────────────┘
```

---

## 2. Environment & Setup

The web panel reuses the **same project URL** and **same public key** as the mobile app (mobile reads them as `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_KEY`). For Vite, expose them with the `VITE_` prefix.

`.env` (Vite):

```dotenv
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<publishable key, sb_publishable_…>
```

Both values are found in the Supabase dashboard (the key in **Settings → API Keys**). It is the **publishable** key, although the variable keeps its old name: do **not** use a secret key here, nor the legacy `anon` key, which is going away (§6.10).

Install and create a single shared client:

```bash
npm install @supabase/supabase-js
```

`src/lib/supabaseClient.ts`:

```ts
import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
  {
    auth: {
      persistSession: true,      // keep the coach logged in across reloads
      autoRefreshToken: true,
      detectSessionInUrl: true,  // needed if you use magic-link / OAuth later
    },
  },
);
```

> **Never** create a browser client with a secret key. That key bypasses RLS entirely; in a public SPA it would hand every visitor full database access.

---

## 3. Coach Authentication

The coach signs in with their normal Supabase account (the one whose `profiles.role` you set to `'coach'`). The JWT it returns is what makes `is_coach()` true on the server.

```ts
// Sign in
const { data, error } = await supabase.auth.signInWithPassword({
  email,
  password,
});
if (error) throw error;
```

**Verify the role after login** — the panel must refuse anyone who is not the coach. RLS already prevents a non-coach from *reading/writing* other users' data, but the UI should also gate access explicitly:

```ts
export async function assertCoach(): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data, error } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (error) return false;
  return data?.role === "coach";
}
```

Use this in a route guard: if `assertCoach()` is false, sign out and show a "not authorized" screen.

Session & sign-out:

```ts
supabase.auth.onAuthStateChange((_event, session) => {
  // update app auth state
});

await supabase.auth.signOut();
```

> The role-escalation trigger (`guard_role_change`) blocks any attempt to change `role` through the API, so a compromised client account cannot promote itself to `coach`. Roles are managed only via the Supabase dashboard / service role.

---

## 4. What RLS Grants the Coach

Once signed in as the coach, `is_coach()` is true and these additive **permissive** policies apply. Clients (`role = 'user'`) continue to see only their own rows.

| Table | Coach (via `is_coach()`) | Client (`role = 'user'`) |
|---|---|---|
| `profiles` | read + update **all** profiles | read/update **own**; read the coach profile |
| `routines` | full CRUD on **all** | CRUD **own** — but rows with `assigned_by` set are **read-only** |
| `routine_exercises` | full CRUD on **all** | CRUD **own** — read-only if the parent routine is assigned |
| `meals` | full CRUD on **all** | CRUD **own** — assigned meals read-only |
| `meal_items` | full CRUD on **all** | CRUD **own** — read-only if parent meal is assigned |
| `workout_logs` | read (+ CRUD) on **all** | CRUD **own** |
| `memberships` | full CRUD on **all** | read **own** only |
| `premium_log` | read **all**; nobody writes it (§6.7, the payments history) | nothing |

The client read-only rule is enforced by **restrictive** policies that AND onto the client's self-policies; the coach is explicitly exempt (`(select public.is_coach()) OR ...`). So the coach can always edit an assigned plan; the client cannot.

**Writing a policy:** write `(select public.is_coach())` and `(select auth.uid())`, never the bare call. Bare, PostgreSQL runs the function again for every row it looks at; inside a `select` it runs once per query, and the answer is the same. In a copy with a year of made-up data for 10 clients, the panel's home page took 4.2 s with the bare calls and 0.8 s without them. A function that takes something from the row, such as `is_assigned_meal(meal_id)`, stays as it is.

Migration `20261228210000_policies_ask_once.sql` rewrites the 84 policies that had bare calls. It is not applied to the live database yet (2026-12-28). After touching a policy or adding a table, run `supabase/scripts/smoke_access_rules.sql`: it tries who reads and writes what in every table, and fails if a policy asks once per row.

**Provenance:** a plan is "assigned by the coach" when its `assigned_by` column holds the coach's `profiles.id`. `assigned_by = null` means the client made it themselves. The mobile app uses this to split each list into **"From your coach"** vs **"My own"**.

---

## 5. Core Operations (with `supabase-js` snippets)

All of these run in the browser with the coach's session; RLS authorizes them because `is_coach()` is true. Replace `clientId` / `coachId` with real UUIDs (`coachId` = the signed-in coach's `user.id`).

### List all clients

```ts
const { data: clients } = await supabase
  .from("profiles")
  .select("id, display_name, avatar_url, age, weight_kg, calorie_goal, onboarding_completed")
  .eq("role", "user")
  .order("display_name");
```

### Read one client's plans & progress

```ts
const { data: routines } = await supabase
  .from("routines")
  .select("*, routine_exercises(*, exercise:exercises(*, body_part:bodyparts(name)))")
  .eq("user_id", clientId)
  .order("created_at", { ascending: false });

const { data: meals } = await supabase
  .from("meals")
  .select("*, meal_items(*)")
  .eq("user_id", clientId);

const { data: logs } = await supabase
  .from("workout_logs")
  .select("*")
  .eq("user_id", clientId)
  .order("date", { ascending: false });
```

### Manage the exercise catalog

Exercises are a **shared library** (`public.exercises`), not per-routine free text — assigning "Bench Press" to five clients means picking the same catalog row five times, not retyping it. Only the coach can write to it; every signed-in user (coach + clients) can read it.

```ts
// List (e.g. for a picker in the routine-builder UI)
const { data: catalog } = await supabase
  .from("exercises")
  .select("*, body_part:bodyparts(name)")
  .order("name");

// Create — name is case-insensitively unique (unique index on lower(name)).
// Search the list above before creating to avoid a duplicate-key error.
const { data: exercise, error } = await supabase
  .from("exercises")
  .insert({ name: "Bench Press", video_url: "https://.../bench-press.mp4", body_part_id: chestId })
  .select()
  .single();

// Update — instantly updates every client this exercise is assigned to
// (routine_exercises stores only exercise_id, name/video are read live via join).
await supabase.from("exercises").update({ video_url: newUrl }).eq("id", exercise.id);

// Delete — fails with Postgres error 23503 (foreign key violation) if any
// routine_exercises row still references it. Catch this and tell the coach
// to reassign/remove those first rather than showing a raw DB error.
const { error: delErr } = await supabase.from("exercises").delete().eq("id", exercise.id);
if (delErr?.code === "23503") {
  // "Still assigned to one or more clients — remove it from their routines first."
}
```

### Assign a workout plan (this is what the mobile app shows under "From your coach")

Insert routine rows **into the client's account** (`user_id = client`) stamped with `assigned_by = coach`, then their exercises — referencing the catalog by `exercise_id`, not a free-text name.

```ts
const { data: routine, error } = await supabase
  .from("routines")
  .insert({
    user_id: clientId,
    assigned_by: coachId,          // <-- marks it coach-assigned + read-only for the client
    name: "Push Day",
    description: "Chest / shoulders / triceps",
    day_of_week: "monday",
  })
  .select()
  .single();
if (error) throw error;

// benchPressId / overheadPressId come from the exercises catalog (see above) —
// pick them from the list, don't type a name here.
await supabase.from("routine_exercises").insert([
  { routine_id: routine.id, user_id: clientId, exercise_id: benchPressId, sets: 4, reps: 8, sort_order: 0 },
  { routine_id: routine.id, user_id: clientId, exercise_id: overheadPressId, sets: 3, reps: 10, sort_order: 1 },
]);
```

> Set `user_id` to the **client's** id (not the coach's) and always include `assigned_by: coachId`. The insert guard rejects a client trying to fake `assigned_by`, but the coach is allowed.

### Assign nutrition

The coach assigns a nutrition plan (§6.5) and sets the client's daily calorie target:

```ts
await supabase.from("profiles").update({ calorie_goal: 2200 }).eq("id", clientId);
```

The app has no diary since meal registration (2026-11): the client registers each of today's plan meals, and those registrations are the `meals` / `meal_items` rows (§6.6). Don't seed meals: a coach-written row shows nowhere in the app, only in the client's calorie totals.

### Manage a membership

```ts
// Create or update a client's membership (coach-managed status; no in-app payment)
await supabase.from("memberships").upsert({
  client_id: clientId,
  coach_id: coachId,
  plan_name: "Monthly",
  status: "active",              // 'active' | 'expired' | 'paused' | 'cancelled'
  price: 50,
  currency: "USD",
  started_at: "2026-07-01",
  expires_at: "2026-08-01",
});
```

The client's mobile app reads this and shows status + a renewal reminder when it nears/passes `expires_at`.

### Set the coach's own WhatsApp (shown to clients on mobile)

```ts
await supabase
  .from("profiles")
  .update({ whatsapp: "5215512345678" }) // international digits only, no + or spaces
  .eq("id", coachId);
```

---

## 6. Client Accounts (the one server-side piece)

Creating a login and resetting a forgotten password are the **only** operations that cannot run in the browser: they need the Supabase Admin API (`auth.admin.*`), which requires a **secret key**. That key must never touch the SPA, so both live in Supabase **Edge Functions** in this repo:

| Function | Body | Returns | Does |
|---|---|---|---|
| `create-client` | `{ email, display_name }` | `{ user_id, temp_password }` | Creates the auth user (confirmed, no email sent); `handle_new_user` creates the profile with `role = 'user'`. |
| `reset-client-password` | `{ user_id }` | `{ temp_password }` | Sets a new password on an existing **client** (`role = 'user'` only — a coach account is refused). |

Both verify the caller's JWT belongs to the coach before using the service role (`supabase/functions/_shared/coach.ts`), and both answer browsers only from the origins in the `ALLOWED_ORIGINS` secret (`supabase/functions/_shared/cors.ts`).

There is no email delivery anywhere: the function returns a one-time temporary password (`Hkg-…`) that the panel shows once, the coach shares it over WhatsApp, and the client changes it in the app's **Configuración → Cambiar contraseña**. The app's login screen tells a client who forgot their password to ask their coach.

### 6.1 Deploy

```bash
supabase functions deploy create-client         --project-ref rzgwkwxskrovxnnymxqo
supabase functions deploy reset-client-password --project-ref rzgwkwxskrovxnnymxqo
# The panel's real origin(s), comma-separated, exact scheme + host, no trailing slash.
# Add http://localhost:5173 only if you run the panel locally against this project.
supabase secrets set ALLOWED_ORIGINS=https://<panel-domain> --project-ref rzgwkwxskrovxnnymxqo
```

`SUPABASE_URL` and the API keys (§6.10) are provided to functions automatically (the CLI refuses to set `SUPABASE_*` secrets). Until `ALLOWED_ORIGINS` is set, every browser call is refused with `origin not allowed`.

`reset-client-password` reads the target's `profiles.role` with the service role, which `profiles` was never granted: apply `supabase/migrations/20261107120000_profiles_service_role_read.sql`, or every reset fails with `permission denied for table profiles`.

### 6.2 Calling them from the SPA

```ts
const { data, error } = await supabase.functions.invoke("create-client", {
  body: { email: "client@example.com", display_name: "Jane Doe" },
});
const { data: reset } = await supabase.functions.invoke("reset-client-password", {
  body: { user_id: clientId },
});
// supabase.functions.invoke automatically attaches the coach's JWT as the
// Authorization header, which the functions use to verify role === 'coach'.
```

The new account is created with `role = 'user'` (the default), so the coach immediately sees it in the clients list (§5) and can start assigning plans.

---

### 6.3 AI program drafts (`generate-program`)

The panel's program builder has a **Generar / Editar con IA** assistant. The coach describes a program (or a change to the current draft) and `generate-program` returns it as JSON, which the panel loads into the builder. The function **writes nothing**: the coach reviews the draft and saves it through the normal `save_coach_program` RPC, so every check still applies. It runs with the caller's JWT (RLS applies) and never uses the service role; it is server-side only to keep the model keys out of the browser.

| Body | Returns |
|---|---|
| `{ prompt, current?, client_id?, include_notes? }` | `{ program, unresolved, provider }` |

- `current` = the builder's draft (edit mode); omitted = a new program. Days and exercises carry a `ref` so the panel maps kept rows back to their DB ids (logged sets stay attached).
- `client_id` adds the client's profile fields (goal, age, sex, weight, days, session length; never name or email). `include_notes: true` also sends the coach's private `client_notes` body.
- Exercise names are forced onto the catalog (exact, then accent/case-insensitive, then one follow-up call for the closest catalog movement); the panel drops anything still unresolved.
- Models (shared with `ai-complete`, in `supabase/functions/_shared/llm.ts`): Gemini with a response schema — `gemini-3.8-flash` (optional `GEMINI_MODEL` secret overrides), then `gemini-3.5-flash-lite`, then `gemini-2.5-flash`; a model that's overloaded (503, after one retry), out of quota (429) or not available to the key (404) hands over to the next. Groq is the fallback: `openai/gpt-oss-120b`, then `openai/gpt-oss-20b` (Llama 3.3 70B is enterprise-only now), moving on the same way on 404, 429 or 5xx. A failed call returns `{ error, detail }` with a 502: `error` in Spanish for the coach, `detail` the providers' own error text (shown in the panel toast).

```bash
supabase functions deploy generate-program --project-ref rzgwkwxskrovxnnymxqo
# Either key alone works; with both, Groq is only the fallback.
supabase secrets set GEMINI_API_KEY=<key> GROQ_API_KEY=<key> --project-ref rzgwkwxskrovxnnymxqo
```

### 6.4 App AI (`ai-complete`)

The **mobile app's** weekly analysis card on the progress dashboard calls `ai-complete` instead of Groq/Gemini directly, so the model keys are function secrets and never ship in the app bundle. The app's `src/services/llm.ts` is a thin `supabase.functions.invoke("ai-complete")` wrapper; the prompts are still built in the app. Registered meals are estimated by `estimate-meal` instead (§6.6); app builds from before meal registration still send their own meal estimates here, photo included.

| Body | Returns |
|---|---|
| `{ system, user, image?: { base64, mimeType } }` | `{ result, provider }` (`result` = the model's JSON, parsed) |

- Callers are **clients**, so any signed-in user may call it (it checks `auth.getUser()`, not the coach role). The app also runs on the **web** (`vercel.json`), so this function answers any browser origin, as `sync-subscription` (§6.7) and `delete-account` (§6.9) do; another site gains nothing from that, because it has no client's token to send. Don't add the web app's address to `ALLOWED_ORIGINS` (§6.1): that list opens the coach's functions. `src/utils/function-origins.test.ts` pins which function answers whom.
- **Quota:** 30 requests per hour and 100 per day per user, shared with `estimate-meal`, enforced by `take_ai_quota()` from migration `20260926140000_ai_request_quota.sql` before any model call; over the limit the function answers `429`. The migration must be applied first: until it is, the function answers `503` to every request. A request whose model call fails (`502`) is given back through the service role by `refund_ai_quota_for()` from `20261105120000_meal_registrations.sql`, so a provider outage doesn't use up users' quota; without that migration the refund is skipped (logged) and the failure still counts. Clients can no longer call `refund_ai_quota()` themselves: that migration revokes it, because a client could otherwise refund every request and never run out.
- **Limits:** `system` and `user` at most 6,000 characters each; `image.base64` at most 7,000,000 characters (~5 MB; the app's photos at quality 0.5 are typically 1–3 MB of base64). `mimeType`: `image/jpeg`, `png`, `webp`, `heic` or `heif`. Supabase doesn't document a request-body limit for Edge Functions; Gemini accepts up to 20 MB per request.
- Models (same lists and retries as §6.3, `_shared/llm.ts`): text goes to Groq (`openai/gpt-oss-120b`, then `-20b`) first with Gemini as the fallback, as the app did before; photos go to Gemini first with Groq (`qwen/qwen3.8-27b`) as the fallback. The app's old Groq vision model, `llama-4-scout`, was shut down on 2026-07-17.

```bash
# 1. SQL editor: run supabase/migrations/20260926140000_ai_request_quota.sql,
#    then 20260928120000_ai_quota_refund.sql
# 2. Deploy. The keys are the same secrets as generate-program (§6.3); set them once.
supabase functions deploy ai-complete --project-ref rzgwkwxskrovxnnymxqo
supabase secrets set GEMINI_API_KEY=<key> GROQ_API_KEY=<key> --project-ref rzgwkwxskrovxnnymxqo
```

App builds need no AI env at all: `EXPO_PUBLIC_GROQ_API_KEY` / `EXPO_PUBLIC_GEMINI_API_KEY` are gone, and should not be set in EAS (an `EXPO_PUBLIC_*` value is readable by anyone who downloads the app).

### 6.5 AI nutrition drafts (`generate-nutrition-plan`)

The panel's nutrition builder has the same **Generar / Editar con IA** assistant as the program builder (§6.3). The coach describes a nutrition plan (or a change to the current draft) and `generate-nutrition-plan` returns it as JSON — header, macro targets per day type, meal slots, rotation options and foods — which the panel loads into the builder. The function **writes nothing**: the coach reviews the draft and saves it through the normal `save_nutrition_plan` RPC, so every check still applies. It runs with the caller's JWT (RLS applies) and never uses the service role; it is server-side only to keep the model keys out of the browser.

| Body | Returns |
|---|---|
| `{ prompt, current?, client_id?, include_notes? }` | `{ plan, provider }` |

- `current` = the builder's draft (edit mode); omitted = a new plan. Slots and options carry a `ref` so the panel maps kept rows back to their DB ids (an option keeps the registrations made from it).
- `client_id` adds the client's profile fields (goal, age, sex, height, weight, activity level, job, calorie goal, training days per week; never name or email). `include_notes: true` also sends the coach's private `client_notes` body (allergies, intolerances, dislikes, limits).
- Foods are free text (there is no food catalog), so nothing is resolved or dropped: a portion, when useful, is part of the name ("Arroz 110 g"). The panel clamps every number to the ranges the DB CHECKs enforce before anything reaches the builder.
- Models, fallback order and the `{ error, detail }` 502 shape are the same as §6.3 (`supabase/functions/_shared/complete-json.ts`, on top of `_shared/llm.ts`). It reads the same `GEMINI_API_KEY` / `GROQ_API_KEY` and `ALLOWED_ORIGINS` secrets, so nothing new has to be set.

```bash
supabase functions deploy generate-nutrition-plan --project-ref rzgwkwxskrovxnnymxqo
# Same keys and origins as generate-program (§6.3) — already set if that one is deployed.
```

### 6.6 Meal estimates (`estimate-meal`)

The client registers each of today's plan meals in the app: the plan option, «otra cosa» (typed) or «No la comí». The **server** estimates the calories and macros of every meal eaten, and fixes only the spelling of «otra cosa». Neither a browser nor the app calls this function: the **database** does, through `pg_net`, from the triggers and `pg_cron` jobs in `supabase/migrations/20261105120000_meal_registrations.sql`.

| Body | Returns |
|---|---|
| `{ id, version }`, header `x-estimate-secret` | `202 { accepted: true }` at once; the estimate is written back later |

- **Auth:** deployed with `--no-verify-jwt`, because the database carries no user JWT. The only way in is the shared secret, set in two places (below); `delete-orphan-photos` (§6.8) uses the same one, from the same two places. A call without it gets `401`; with the secret unset, every call gets `503`.
- **Flow:** the function reads the row, takes the client's quota (`take_ai_quota_for`, the same 30/hour and 100/day allowance as `ai-complete`), calls the model with the option's foods or the typed text plus the photo when there is one, and writes back through `finish_meal_estimate` only while the row is still the version it was sent for. A quota wait (`defer_meal_estimate`) looks again in 15 minutes and isn't an attempt. A failure (`fail_meal_estimate`) is refunded and retried, and its reason goes to `meal_estimate_errors` (`log_meal_estimate_error`, migration `20261106120000_meal_estimate_errors.sql`): server-only, kept 30 days, read with SQL (Checks below).
- **Retries:** each send moves the row's next try one 3-minute lease ahead and counts an attempt. Failures back off 1, 5, 15, then 60 minutes; after 5 attempts the row is `failed`, which the app and the panel show as «Sin estimar». The `meal-estimates-resend` job (every 2 minutes) re-sends lost calls, and `meal-estimates-daily-retry` (11:00 UTC) gives each failure from the last 7 days one more try. A client can also retry from the app.
- **Test switch:** with the optional function secret `ESTIMATE_FAIL_USER_ID` set to a client's uuid, that client's estimates fail as a provider failure would, without calling the model. Remove it after testing.

Setup, in this order (the owner):

```bash
# 1. Deploy: a push to main runs .github/workflows/deploy-functions.yml, which
#    deploys estimate-meal with --no-verify-jwt.
# 2. A fresh secret (or: select encode(extensions.gen_random_bytes(32), 'hex'); in the SQL editor):
supabase secrets set ESTIMATE_MEAL_SECRET=<secret> --project-ref rzgwkwxskrovxnnymxqo
```

```sql
-- 3. SQL editor: the URL and the same secret in Vault (vault.update_secret changes them later).
select vault.create_secret('https://rzgwkwxskrovxnnymxqo.supabase.co/functions/v1/estimate-meal', 'estimate_meal_url');
select vault.create_secret('<secret>', 'estimate_meal_secret');
-- 4. Run supabase/migrations/20261105120000_meal_registrations.sql,
--    20261106120000_meal_estimate_errors.sql and
--    20261106130000_meal_items_service_role_read.sql with their Verify blocks, then
--    supabase/scripts/smoke_meal_registrations.sql (expects «SMOKE OK») and
--    supabase/scripts/e2e_meal_estimate.sql with a test client.
-- 5. Only then let an app build with meal registration talk to the project.
```

Checks:

```sql
select estimate_status, count(*) from public.meal_items where kind is not null group by 1;  -- pending / done / failed
select id, status_code, content from net._http_response order by id desc limit 5;         -- recent posts
select created_at, meal_item_id, attempt, error
  from public.meal_estimate_errors order by id desc limit 10;                              -- why estimates failed
select j.jobname, d.status, d.return_message
  from cron.job_run_details d join cron.job j using (jobid)
 where j.jobname like 'meal-estimates-%' order by d.start_time desc limit 5;
```

### 6.7 Premium subscriptions (`revenuecat-webhook`, `sync-subscription`)

Clients pay in the app (Apple and Google, through RevenueCat) for the right to ask the coach for a program or a nutrition plan and to use what the coach assigns. Design: `docs/superpowers/specs/2026-11-16-premium-subscriptions-design.md`. The server stage ships **dark**: everything below can be deployed and tested while `premium_settings.enforced` is `false`, and then nobody is locked and nothing changes for any user.

**Access** is one rule in SQL (`premium_source_for`): the coach role, or an active store subscription (`subscriptions`), or an active coach-set membership (`memberships`). All of them end on their date, except a subscription that is set to renew: it counts for 72 hours more, because its renewal can reach us late (*Renewals*, below). With the switch on, a client without access cannot read the coach's content or log against it (restrictive RLS policies, after a 72-hour grace), cannot send a request, and the coach's daily notices and block-ending pushes skip them. History, profile and weight stay readable and writable.

| Function | Called by | Auth |
|---|---|---|
| `revenuecat-webhook` | RevenueCat | the `Authorization` header set in RevenueCat (and, if configured, a signature); deployed `--no-verify-jwt` |
| `sync-subscription` | the app, after a purchase, a restore, or from Settings | the client's JWT; the user is the token's, never the body; a call within 10 s of the user's last attempt answers from what is stored (a per-user slot, so it also holds for a user with no subscription row) |

- **Flow:** an event is only a signal. The webhook records it once (`revenuecat_events`, by event id), re-reads the customer from RevenueCat's REST API (`GET /v1/subscribers/{id}`, only for ids that are real profiles) and stores what that says (`apply_subscription_snapshot`), so nothing in a payload ever decides access: a leaked secret or a replayed event can only cause a re-read. RevenueCat counts only HTTP 200 as delivered and retries five times (about 2.5 to 40 minutes): the function answers 200 for handled, ignored, repeated and unknown-user events, and 5xx only when the database or RevenueCat's API failed.
- **Secrets** (`supabase secrets set … --project-ref rzgwkwxskrovxnnymxqo`): `REVENUECAT_WEBHOOK_SECRET` is the value of the Authorization header configured in RevenueCat; `REVENUECAT_API_KEY` is the project's **secret** API key (`sk_…`, never in the app); `REVENUECAT_WEBHOOK_SIGNING_SECRET` is optional, and when set the signature (`X-RevenueCat-Webhook-Signature`) is required too. Set it only after one real delivery passes with it (the dashboard's «Send test event»): RevenueCat's documentation says the signature is recomputed on every attempt, so a retry carries a fresh timestamp inside the 300-second tolerance, but that has not been confirmed against a live delivery, and the unit tests build the header with the same algorithm they check. Without the first the webhook answers 503; without the second every sync fails and is retried.
- **RevenueCat side:** Integrations → Webhooks (needs its Pro plan, free below $2,500 of monthly revenue): URL `https://rzgwkwxskrovxnnymxqo.supabase.co/functions/v1/revenuecat-webhook`, the Authorization value above, production and sandbox, all apps. Store and product setup: the design's «Setup outside the code».

Setup, in this order (the owner):

```bash
# 1. The panel first: its bell must tolerate the new notice kind (a push of the
#    hokage-web-panel commit «don't break the bell on a notice kind it doesn't know yet»).
# 2. Apply the migrations (the access one, then requests and locks), each with:
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/migrations/20261123120000_premium_access.sql
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/migrations/20261123130000_premium_requests_and_locks.sql
#    and the payments history, before the panel version that shows it:
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/migrations/20261223120000_premium_log.sql
#    and the rule for a renewal that is late:
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/migrations/20261228150000_premium_late_renewals.sql
# 3. Deploy: a push to main runs .github/workflows/deploy-functions.yml (both functions
#    answer 503 until their secrets exist; the webhook never touches the database before that).
# 4. The secrets:
supabase secrets set REVENUECAT_WEBHOOK_SECRET=<secret> REVENUECAT_API_KEY=<sk_…> --project-ref rzgwkwxskrovxnnymxqo
# 5. RevenueCat → Webhooks, then «Send test event»: expect 200 and, in revenuecat_events,
#    a TEST row with outcome ignored.
```

Probes after the deploy (no secret needed for the first two):

```bash
curl -i -X POST https://rzgwkwxskrovxnnymxqo.supabase.co/functions/v1/revenuecat-webhook                          # 503 until the secret is set, then 401
curl -i -X POST -H 'Authorization: wrong' https://rzgwkwxskrovxnnymxqo.supabase.co/functions/v1/revenuecat-webhook  # 401
```

The switch (SQL editor or `db query`):

```sql
select enforced, updated_at from public.premium_settings;                  -- false until go-live
update public.premium_settings set enforced = true,  updated_at = now();  -- go live
update public.premium_settings set enforced = false, updated_at = now();  -- and back
-- Before going live: who would be locked? (give them a membership first, or they lose access)
select id, display_name from public.profiles where role = 'user' and public.premium_source_for(id) is null;
```

Checks:

```sql
select event_type, outcome, count(*) from public.revenuecat_events group by 1, 2 order by 1, 2;
select received_at, event_type, error from public.revenuecat_events where outcome = 'failed' order by received_at desc limit 10;
select user_id, status, is_premium, store, environment, access_until, last_synced_at
  from public.subscriptions order by last_synced_at desc limit 10;
select kind, status, count(*) from public.content_requests group by 1, 2;
select at, client_name, kind, data from public.premium_log order by at desc, id desc limit 20;
```

Tests: `npm test` covers the pure modules and the handlers (`src/utils/revenuecat*.test.ts`, `secret.test.ts`, `subscription-sync.test.ts`). `supabase/scripts/smoke_premium.sql` covers the SQL (expects «SMOKE OK: premium; nothing was saved»); it runs after the migrations (the access one, the requests and locks, the late renewals), or before them as a rehearsal: put the migrations and the script, in that order, between `begin;` and `rollback;` (dropping each migration's own `begin;` and `commit;`) and run the file with `supabase db query --remote=<ref> --yes -f`; the script's final error rolls everything back. `smoke_plan_pushes.sql` and `smoke_meal_registrations.sql` must still pass with the migrations in place. `smoke_premium_log.sql` covers the payments history the same way («SMOKE OK: premium log; nothing was saved»).

Known limits: the web build and old app builds cannot sell anything (clients there keep access only through a membership); `sync-subscription` is limited to one call per user every 10 seconds (`subscription_sync_slots`); many throwaway accounts could still add up, since sign-up is open, and Supabase Auth's own sign-up limits are the bound.

**The app** (plan 2: `docs/superpowers/plans/2026-11-23-premium-subscriptions-2-app.md`). The mobile app reads access only from `rpc('get_my_access')` (`usePremiumAccess`); the RevenueCat SDK (`react-native-purchases`, native only, behind `src/lib/purchases.ts`; the web build gets an inert stub and never loads it) buys, restores, prices and opens the store's manage page, and its updates only make the app read that answer again. While the switch is off every client counts as active (no lock, no paywall in the tabs, the reminders keep the membership rule), and so is a client the app cannot read (offline, nothing cached). It needs a new **development build** (native code; it does not run in Expo Go), and **no purchase has run on a device yet**: the rules around it are unit-tested and every screen state was checked on Expo web, nothing more.

- **Variables** (EAS, per environment, like the Supabase ones; public keys only): `EXPO_PUBLIC_REVENUECAT_IOS_KEY` (`appl_…`), `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` (`goog_…`), `EXPO_PUBLIC_TERMS_OF_USE_URL` (optional: unset means Apple's standard EULA on iOS and no link on Android) and the existing `EXPO_PUBLIC_PRIVACY_POLICY_URL`. RevenueCat's **Test Store key (`test_…`) goes only in the `development` environment**: a release build (preview, TestFlight, Play test tracks) crashes with it, so the app ignores a `test_…` key outside a dev client. With both keys unset the app shows no purchase UI at all.
- **Where the paywall is:** the route `/paywall` (also the link `hokagecoaching://paywall`), opened by the buttons of the training tab, the nutrition tab and Home's program card (they only exist for a client without access, so never while the switch is off) and by Settings' «Ver planes» / «Renovar suscripción» (when the switch is on, or in a dev client). The offer is the RevenueCat offering's `$rc_monthly`, `$rc_three_month` and `$rc_annual` packages, found by package type, never by product id.
- **A purchase is confirmed by the server, never by the SDK:** when the store says it is done the app calls `sync-subscription` (and again every 12 s) and watches `get_my_access()` over Realtime; the paywall shows success only when the answer holds a subscription that grants access, and after a minute says «Tu compra se está procesando» and keeps listening. So the secrets above matter for testing: without `REVENUECAT_API_KEY` the sync answers 503 and only the webhook can confirm.
- **Testing before go-live** (the owner): the RevenueCat project, the six products on the entitlement `premium_access`, one offering with the three packages, the Test Store; its key in the `development` environment; a development client (`eas build --profile development`); sign in as a test client; Settings → «Ver planes»; buy with the Test Store's dialog; watch `subscriptions` and `revenuecat_events`. Then the stores' sandboxes, over the design's 13 cases. A checklist for a person doing all of this by hand (the phone build, the panel, what to expect at each step, clean-up): `docs/PREMIUM-TESTING.md`.
- **Renewals:** a subscription that is active and set to renew does not lock the client at its period end, because the news can be late: Google Play can confirm a renewal minutes or hours after its date, and until then RevenueCat shows the old period ([its page about this](https://www.revenuecat.com/docs/customers/google-play-renewal-extensions)). The database (`premium_source_for`, `supabase/migrations/20261228150000_premium_late_renewals.sql`, applied 2026-12-28) and the app count it for 72 h past that date; the end they report meanwhile is that date, already past. A fresh answer that says no still wins, and a cancelled subscription, a billing problem, a membership and a coach-set end are hard ends. While RevenueCat still shows the old period the Edge Functions store nothing (`awaitsRenewal` in `_shared/revenuecat.ts`; `sync-subscription` answers `waiting`), unless the event is an `EXPIRATION`: that one ends it at once. The panel says «La tienda aún no confirma la renovación.». Five minutes after the period end, if the answer in hand still holds the old period, the app waits 3 s for Realtime or the refetch on returning to deliver the renewal and then calls `sync-subscription` (at most once every five minutes), which repairs a renewal webhook that was lost. Reminders are planned across a renewal. None of this runs while the switch is off.
- **What a new build shows while the switch is off:** a client without a program or a nutrition plan is offered «Solicitar programa» / «Solicitar Plan de nutrición» (`requestsEnabledWhileOpen: true` in `src/hooks/use-content-gate.ts`), and Home's program card shows the request state too. This needs the panel's part, the coach seeing who asked for what (plan 3, below), to be live first: the builds of plan 2 hid the button in release builds (a dev client showed it) until that part existed. Nothing is locked and no paywall shows in the tabs; Settings shows no subscription card until there is a subscription row (or a dev client).

**The panel** (plan 3: `docs/superpowers/plans/2026-11-24-premium-subscriptions-3-panel.md`, in the repo `hokage-web-panel`). It needs no migration and no function deploy. It reads access from `rpc('coach_client_access')` and whether the switch is on from `rpc('get_my_access').enforced` (the coach may call it), the subscription from `subscriptions`, requests from `content_requests`, and the bell's `content_requested` notices; if either RPC fails it falls back to the old rules. A client's request is the first row of «Hoy necesita tu atención» («Solicitó un programa» / «Solicitó un plan de nutrición», «Crear programa» / «Crear plan»), a bell notice, a «Solicitud» pill and filter in the clients list, and a banner with «Descartar» (an update of `content_requests`) in the client's Programas or Nutrición tab; assigning the content closes it on its own. The store subscription shows read-only beside the manual membership (the Membresía tab and the Membresías list). «Sin acceso» with «Dar acceso» (the 30-day renewal, asked first) appears only when the switch is on and the client has no access; «Dar acceso ahora» in Add client (on by default, even while dark) writes an active membership with no end date after `create-client`, with the coach's own rights.

- **While the switch is off the panel looks and counts as before.** `coach_client_access()` then says `has_access = true` for every client and `being_coached` is the old membership rule, so «Sin acceso» never shows (a client with no membership and no subscription is not locked: `source` is null, not `has_access`), «Clientes activos» stays the active memberships (using `being_coached` would also count the clients with no membership: 3 instead of 1 on 2026-11-24), and the attention rules, which do use `being_coached`, are the old ones. A request or a subscription row shows when it exists. Once the switch is on, «Clientes activos» counts the clients with access.
- **Order:** deploy the panel before the app build that offers «Solicitar …» while the switch is off, or the coach would be asked for something the Dashboard does not show (the bell already shows any new notice kind, since stage 0).
- **Tests and looks:** `npm test` in the panel covers the rules (`src/lib`); the screens were checked in a browser against a fake Supabase (switch off and on, phone and desktop, dark and light), not against a real coach session.

**The payments history** (`public.premium_log`, `supabase/migrations/20261223120000_premium_log.sql`; applied 2026-12-23, and the panel part deployed the same day). One row for everything that happens around Premium: when, who, what, and why. Triggers write it, never the app or the panel; the coach reads it in the panel, on «Historial de pagos» (`/payments`) and in a card on each client's Membresía tab. It needs no function deploy and no app build.

| Written when | Kinds |
|---|---|
| RevenueCat's webhook stores an event, and again when it finishes with it (same row, by event id) | `purchase`, `renewal`, `one_time_purchase`, `cancellation`, `uncancellation`, `refund`, `refund_reversed`, `billing_issue`, `expiration`, `product_change`, `paused`, `extended`, `transfer`, `temporary_grant`, `store_other` (a type nobody knew yet, by its name) |
| a membership is created, changed or deleted | `membership_created`, `_renewed`, `_updated`, `_paused`, `_resumed`, `_cancelled`, `_ended`, `_deleted` |
| a client's access really changes, by `premium_source_for()`: with two sources it stays on until both end | `premium_on`, `premium_off` |
| the switch changes | `enforcement_on`, `enforcement_off` |
| every hour, for what ends by the calendar and touches no row (`log_premium_clock()`, cron job `premium-log-clock`) | `membership_ended` with `by = clock`, and the `premium_off` that goes with it |

- **It never gets in the way.** A row that cannot be written raises a warning (search the Postgres logs for `premium_log:`) and the purchase, the membership or the deleted account goes through all the same.
- **Nobody edits it** through the API, the coach and the service role included. Only SQL as the owner can.
- **A deleted account** keeps its rows and loses its name (`client_name` becomes null, the panel says «Cuenta eliminada»), because the privacy page promises the client's data goes with the account. A store that keeps charging someone who deleted their account shows as exactly that.
- **`data`** holds the details of each kind: for the store, `amount` and `currency` as the client paid them, `product_id`, `store`, `reason`, `ends_at` and `outcome` (`failed` comes with `error`); for a membership, its terms, `by` (coach, server, clock) and `before` with only what changed, never the coach's private notes. `environment = sandbox` is a test purchase: the panel marks it «Prueba».
- **`premium_on` / `premium_off` are about the client, whatever the switch says.** While it is off nobody loses access, and the panel says so above the list.
- **The first run** copies the store events already in `revenuecat_events` and notes who has Premium at that moment (`initial: true`). Running the migration again adds nothing.
- **Not in it:** a purchase the client abandons or whose payment is refused in the store's own sheet (nobody tells the server), and what the stores pay out (RevenueCat's and the stores' reports).
- **Wording** is the panel's (`src/lib/payment-log.ts`, tested). It shows a kind it does not know as «Movimiento», so a migration with a new kind can go first; the panel's own list of kinds must then follow, or the filters miss it.

### 6.8 Leftover meal photos (`delete-orphan-photos`)

Once a day the **database** looks in `meal-photos` for photos that belong to nobody any more, and has this function remove them for good, of two kinds:

- **Of a deleted account,** at the next run. A client who deletes their account in the app takes their photos with it (§6.9). An account deleted by hand, in the Supabase dashboard (Authentication → Users), loses its rows by cascade, but not its files, and the privacy page promises that the meal photos go too, all within 30 days of the client's request. It does not matter who deleted the account or from where, as long as it is gone (a soft delete, `deleteUser(id, true)`, keeps it). When the client asks somebody to do it, deleting the account in time still depends on a person.
- **That a client took off a meal,** a week later: removed, changed, or its registration undone or deleted. A trigger on `meal_items` notes the photo in `removed_meal_photos` when the change reaches the server, so it works with every version of the app, and a phone without a connection only delays it. The week is there because a deleted file cannot be recovered and the app saves whole registrations: a second device that was offline can put the old photo back on the meal days later, and then it stays.

Both live since 2026-12-28 (`supabase/migrations/20261223180000_delete_orphan_photos.sql` and `20261228190000_delete_removed_meal_photos.sql`). Two runs started by hand that day removed the 5 photos there were of 2 deleted accounts, and the 4 that 3 clients had taken off their meals until then; the 12 that meals show stayed.

| Body | Returns |
|---|---|
| `{ run }`, header `x-database-secret` | `202 { accepted: true }` at once; the result goes to `orphan_photo_runs` |

- **Flow:** the `pg_cron` job `delete-orphan-photos` (08:30 UTC) runs `delete_orphan_meal_photos()`. First it drops the notes of photos that are gone. With nothing to delete that is all. Otherwise it notes a run and calls the function through `pg_net`; the function reads the list (`orphan_meal_photos()`), removes the files through the Storage API, 100 at a time, asks for the list again until it is empty, and closes the run (`finish_orphan_photo_run()`). Whatever fails is tried again the next day.
- **Which photos:** only those in an account's folder (`<account id>/…`) whose account is no longer in `auth.users`, or that were noted in `removed_meal_photos` more than 7 days ago. One that a meal shows is never deleted, whatever the accounts and the notes say. One that is on no meal and in no note stays: it may be new, with its registration still waiting in a phone. Never keep anything else in this bucket in a folder named with another uuid (a plan's, a meal's): it would be deleted as a leftover. If no account can be seen at all, that is a fault, and nothing is deleted.
- **What can still stay:** a photo that went up but never got to a meal, mostly because its registration was changed or undone just then. Only the phone knows about it and deletes it itself, once (`src/lib/photo-queue.ts`); if it cannot (the app or the tab was closed just then, or the client signed out), the file stays while the account does. For that, a client may see, and so delete, their own photos that no meal shows (policy «meal photos: users see own unused»): Storage deletes only what the caller may also see, and says nothing when it deletes nothing. The last check below lists them.
- **Moving `meal_items.photo_path` somewhere else?** The triggers `trg_meal_items_40_photo_upd` and `trg_meal_items_40_photo_del`, `orphan_meal_photos()` and that policy all read it: stop the job and change them together. Emptying the column with the triggers in place notes every photo as removed.
- **Auth:** deployed with `--no-verify-jwt`, like `estimate-meal`, and with the same secret (`ESTIMATE_MEAL_SECRET`, and `estimate_meal_secret` in Vault); its URL comes from `estimate_meal_url`. So there is nothing new to set once §6.6 is. A request names no photo and no account: whoever had the secret could only start a cleanup that was due anyway.
- **Nobody is told when it fails.** The day after deleting the account of a client who had photos, look at the last row of `orphan_photo_runs`: it must be from that morning, with `left_over` 0 and no error.
- **There is no undo.** Storage keeps no copy, and database backups do not contain files. Before anything that takes accounts or meals out and puts them back (a restore, a move to another project), stop the job with `select cron.unschedule('delete-orphan-photos');`; applying both migrations again, in their order, starts it. A photo's link can go on answering from a cache for about an hour.
- **Leave object versions off** in this bucket (they are). With them on, Storage would keep every deleted photo as an old version, and each run would end with «N photos are still there».

Setup, in this order:

```bash
# 1. Deploy: a push to main runs .github/workflows/deploy-functions.yml.
# 2. Apply the migrations, but not shortly before 08:30 UTC: the first one starts the daily job, whose first run deletes every orphan there is by then, for good.
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/migrations/20261223180000_delete_orphan_photos.sql
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/migrations/20261228190000_delete_removed_meal_photos.sql
# 3. Check them right away (expects «SMOKE OK: …; nothing was saved» twice).
#    Anything else: stop the job at once with  select cron.unschedule('delete-orphan-photos');
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/scripts/smoke_delete_orphan_photos.sql
supabase db query --remote=rzgwkwxskrovxnnymxqo --yes -f supabase/scripts/smoke_removed_meal_photos.sql
# 4. Look at what the first run will delete (the first check below).
```

Checks:

```sql
select * from public.orphan_meal_photos();                                 -- the photos the next run will delete
select * from public.removed_meal_photos order by removed_at;               -- the notes: each photo goes 7 days after removed_at, and its note the day after
select * from public.orphan_photo_runs order by id desc limit 5;           -- left_over = 0 and no error: all gone; no finished_at: the function never answered
select id, status_code, content from net._http_response order by id desc limit 5;  -- the calls' answers, kept for 6 hours
select public.delete_orphan_meal_photos();                                 -- run it now instead of waiting for the job
-- Photos on no meal and in no note. Look before deleting: one may still wait for its registration in a phone.
-- To delete one: insert into public.removed_meal_photos (path, user_id) values ('<name>', '<the account id in it>');
select o.name, o.created_at from storage.objects o
 where o.bucket_id = 'meal-photos' and o.created_at < now() - interval '60 days'
   and not exists (select 1 from public.meal_items m where m.photo_path = o.name)
   and not exists (select 1 from public.removed_meal_photos r where r.path = o.name);
```

Tests: `npm test` covers the function's logic (`src/utils/orphan-photos.test.ts`) and the phone's part (`src/lib/photo-queue.test.ts`, `src/lib/outbox.test.ts`); the two smoke scripts cover the SQL: which photos, what is sent, what is noted, who may call it, and what a client may delete.

### 6.9 Clients deleting their own account (`delete-account`)

«Eliminar mi cuenta», the last row of the app's Configuración. Apple and Google require it of any app with sign-up; the link they ask for is the privacy page's `#eliminar-cuenta`.

| Body | Returns |
|---|---|
| `{ password }` | `200 { deleted: true }`, or `{ error }`: `unauthenticated` 401, `coach_account` 403, `invalid_request` 400, `wrong_password` 403, `too_many_attempts` 429, `delete_failed` 502 |

- **Auth:** any signed-in client, and only for the account in their own token: nothing in the body names one. Supabase Auth checks the password again. A genuine token whose session has just ended still counts, because a password reset ends every session of the client while the token on their phone goes on for up to an hour. The coach's account is refused, and so is everyone while the role can't be read. Unlike the coach's functions it answers any browser origin, because the app also runs on the web, at an address `ALLOWED_ORIGINS` doesn't list.
- **Order:** the client's photos (`meal-photos/<account id>/`), then the account, then the photos once more for one that was still uploading from another phone (the app that asks waits for its own and holds the rest). If a photo can't be removed the account stays and the client can try again. A client whose first answer got lost tries again and gets `deleted: true`.
- **What goes:** the account and, by cascade, every row of the client. The client leaves the panel too, and nobody is told.
- **What stays:** `premium_log` without the name (§6.7), `revenuecat_events`, and up to 30 days of `meal_estimate_errors`; the last two with an account id that no longer leads to anybody.
- **A store subscription is not cancelled** by this: only its owner can, in the store. The app says so before deleting, also for 60 days after a subscription ended: a failed charge reads the same, and the stores go on trying it for that long. Whatever RevenueCat reports about it afterwards is recorded as `unknown_user`.
- **A phone still signed in to an account that is gone** (another phone of theirs, or one deleted by hand) goes to the login the next time the app opens there, or within the hour.
- **There is no undo.** Storage keeps no copy of the photos, and a photo's link can go on answering from a cache for about an hour.
- **When adding something for clients:** a new table must reference `auth.users` or `profiles` with `on delete cascade`, and a new bucket needs its own step in this function.

There is nothing to set up: no secret and no migration, and a push to `main` deploys it. Tests: `npm test` covers the function's logic and its wiring to Supabase (`src/utils/delete-account-function.test.ts`, `src/utils/delete-account-wiring.test.ts`) and the app's side (`src/lib/delete-account.test.ts`, `src/lib/photo-queue.test.ts`). Design: `docs/superpowers/specs/2026-12-23-delete-account-design.md`.

### 6.10 The functions' API keys

Supabase hands every function the project's keys in two JSON dictionaries, key by name. `apiKey()` in `supabase/functions/_shared/coach.ts` is the only code that reads them; it takes the key that `KEY_NAMES` says, `default` in both.

| Variable | Key | Acts as |
|---|---|---|
| `SUPABASE_PUBLISHABLE_KEYS` | the public one (`sb_publishable_…`), the same the app and the panel carry | whoever the caller's token says, so RLS applies |
| `SUPABASE_SECRET_KEYS` | the secret one (`sb_secret_…`) | the `service_role`, which RLS does not stop |

- **The two variables with the old names are not read.** Supabase documents `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` as the legacy keys (`anon`, `service_role`), which it will retire in early 2027. Here they too held the new keys when measured on 2026-12-28, so nothing of Hokage's depended on the legacy ones. That fits the project's age (it is from April 2026, and projects created since November 2025 come without usable legacy keys), but Supabase's documentation does not say so, nor whether the two variables will stay.
- **Which key a request came with** is in the gateway's log (`edge_logs`, about one day): `request.sb.apikey.apikey.prefix` is the start of the new key. On 2026-12-28 every request had one, except those that need none and Realtime, whose key travels in the address.
- **The platform's own token check** (every function deployed without `--no-verify-jwt`) does not depend on these keys: it looks at the signature of the user's token. A call with only the public key gets through it, so each function still has to ask who is calling.
- **To check both keys at once,** after a deploy for example: reset a test client's password from the panel, which uses the two.
- **`@supabase/server`,** the package Supabase's guide recommends for this, is not used. It takes a token as good without asking Auth, so a client whose session ended or whose account is gone would get in until the token runs out. These functions ask (`auth.getUser()`), and `delete-account` needs the difference (§6.9).

**To replace the secret key** (a leak, for example), in this order:

1. Create another one, with a new name, in the dashboard (Settings → API Keys).
2. Put that name in `KEY_NAMES.SUPABASE_SECRET_KEYS`, and in the three tests that hand the functions that dictionary (`function-keys`, `function-origins` and `delete-account-wiring`, in `src/utils`).
3. Push, and wait until «Deploy Edge Functions» is green: the functions change one by one.
4. Check, as above. Only then delete the old key, which cannot be undone.

Deleted first, the old key stops every function that acts as the server until step 3 is done. If somebody is already using the leaked key, delete it first all the same.

Tests: `src/utils/function-keys.test.ts` runs every function in a project that hands them only the two dictionaries, and pins as whom each one asks. A new function fails there until it is added to that list by hand.

## 7. Security Checklist

- [ ] **The secret key is never in the SPA** — only inside the Edge Functions (§6.10).
- [ ] **No model keys in the SPA or the app** — `GEMINI_API_KEY` / `GROQ_API_KEY` are function secrets only (§6.3, §6.4); no `EXPO_PUBLIC_*` / `VITE_*` AI keys in `.env` files or EAS.
- [ ] The SPA uses the **public** key; all access is mediated by RLS.
- [ ] Post-login **`role === 'coach'` guard** on every admin route (`assertCoach`).
- [ ] The Edge Functions **verify the caller is a coach** before using the service role.
- [ ] Rely on RLS for data isolation — do **not** re-implement authorization in the browser (belt-and-suspenders UI checks are fine, but the DB is the boundary).
- [ ] The **role-escalation trigger** and **restrictive read-only guards** are already in the DB; do not weaken them.
- [ ] Validate inputs on write: emails (create-client), and **WhatsApp as international digits only** (`^\d{8,15}$`, no `+`/spaces) so `https://wa.me/<digits>` works on mobile.
- [ ] `ALLOWED_ORIGINS` lists only the panel's real domain (§6.1).

---

## 8. Schema Reference

Source of truth: **`supabase/migrations/20260707120000_coaching_platform.sql`** and **`supabase/migrations/20260708120000_exercise_catalog.sql`** (plus the base `supabase-schema.sql`, which is not fully in sync with either migration). Columns and objects the panel depends on:

**Columns added for coaching**

| Column | Table | Meaning |
|---|---|---|
| `role` | `profiles` | `'user'` (client) or `'coach'`. Drives `is_coach()`. Default `'user'`. |
| `whatsapp` | `profiles` | Coach's contact number (international digits). Shown to clients on mobile. |
| `assigned_by` | `routines`, `meals` | `null` = self-made; coach's `profiles.id` = coach-assigned (read-only for the client). |

**Membership table** — `public.memberships`: `client_id`, `coach_id`, `plan_name`, `status` (`active`/`expired`/`paused`/`cancelled`), `price`, `currency`, `started_at`, `expires_at`, `notes`.

**Premium** (§6.7) — `public.premium_settings` (the switch: `enforced`, default false), `public.subscriptions` (one row per user: `product_id`, `store`, `environment`, `status` active/cancelled/billing_issue/expired, `is_premium`, `will_renew`, `access_until`, `last_synced_at`; written only by the Edge Functions, read by its owner and the coach), `public.revenuecat_events` (every webhook delivery once; server-only), `public.subscription_sync_slots` (the `sync-subscription` cooldown, one row per user; server-only) `public.content_requests` («Solicitar programa» / «Solicitar Plan de nutrición»: `kind` program/nutrition_plan, `status` pending/fulfilled/dismissed, `note`; made through `request_content()` and closed when the content is assigned) and `public.premium_log` (the payments history: `at`, `client_id` with no foreign key, `client_name`, `kind`, `data`, `event_id`; written by triggers, read by the coach).

**Leftover meal photos** (§6.8) — `public.orphan_photo_runs`: one row for each day that had photos to delete (`found`, `left_over`, `error`, `started_at`, `finished_at`). `public.removed_meal_photos`: the photos that a client took off a meal, until a day after they are deleted, a week later (`path`, `user_id`, `removed_at`). Both server-only.

**Exercise catalog** — `public.exercises`: `id`, `name` (case-insensitively unique), `video_url`, `body_part_id` (→ `bodyparts.id`), `created_at`, `updated_at`. Coach-writable only (`is_coach()`), readable by everyone. `routine_exercises.exercise_id` (→ `exercises.id`, `not null`, `on delete restrict`) replaced the old per-row `name`/`video_url` text columns — those are gone after the cleanup migration ran.

**Helper functions (security definer)**

| Function | Purpose |
|---|---|
| `is_coach()` | True when the caller's profile role is `coach`. Gates all coach RLS policies, written there as `(select public.is_coach())` (§4). |
| `is_assigned_routine(uuid)` / `is_assigned_meal(uuid)` | Used by restrictive policies to keep assigned plans read-only for clients. |
| `guard_role_change()` (trigger `trg_guard_role_change`) | Blocks role changes made through the API (clients cannot self-promote). |
| `has_premium_access()` / `premium_content_access()` | Premium access for the caller: strict (what the app and `request_content()` ask) / with a 72-hour grace (what the lock policies call). True for everyone while `premium_settings.enforced` is false. |
| `get_my_access()` / `coach_client_access()` | What the app is told (one row: access, source, when access ends, subscription, membership, whether content is assigned) / what the panel is told (one row per client; coach only). |
| `request_content(kind, note)` | The only way a client creates a request; checks access, refuses duplicates and already-assigned content. |

**Auth trigger** — `handle_new_user` (base schema): auto-inserts a `profiles` row on signup, so `create-client` does not insert the profile manually.

---

## 9. Optional Enhancements

- **Realtime dashboard.** Subscribe to changes for a live view of client activity:

  ```ts
  supabase
    .channel("workout_logs")
    .on("postgres_changes",
      { event: "INSERT", schema: "public", table: "workout_logs" },
      (payload) => { /* refresh UI */ })
    .subscribe();
  ```

- **Pagination** for large client lists — use `.range(from, to)` on the `profiles` query.
- **Coach-only content later** (announcements): add tables with `(select public.is_coach())` write policies (§4) + public/`user` read policies, following the same pattern as this migration. (The exercise library described here is already built — see §5 "Manage the exercise catalog" and §8.)

---

## 10. Quick Verification

Against a scratch Vite app wired to the same project:

1. Sign in as the coach → `assertCoach()` returns true; a `user` account is rejected.
2. List clients → returns all `role='user'` profiles.
3. Assign a routine to a client (`assigned_by = coachId`) → open the **mobile** app as that client → it appears under **"From your coach"**, badged and non-deletable.
4. Upsert a membership with `expires_at` a few days out → the client's mobile Profile shows the status + renewal reminder.
5. Call `create-client` → a new `role='user'` account is created and appears in the clients list and the panel shows its temporary password once.

Every SQL object referenced here exists in the applied migration `20260707120000_coaching_platform.sql`.
