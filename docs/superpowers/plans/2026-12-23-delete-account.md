# Delete Account Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A client deletes their own account from Configuración, photos included, and lands on the login screen.

**Architecture:** A pure handler (`_shared/delete-account.ts`) decides everything and is tested with fakes; `delete-account/index.ts` only wires Supabase to it. In the app a lib makes the one call, a hook adds the sign-out, and a card holds the row and the sheet.

**Tech Stack:** Supabase Edge Functions (Deno, supabase-js 2), Expo / React Native, NativeWind, i18next, node:test.

**Spec:** `docs/superpowers/specs/2026-12-23-delete-account-design.md`

## Global Constraints

- No migration, no new secret, no new dependency.
- The password is never logged or stored, and never trimmed (the login does not trim it).
- Copy in `src/i18n/es.ts` and `en.ts`, «tú», same keys in both.
- Another session has uncommitted work in this checkout (`git status`): commit only this plan's files and hunks, never `git add -A`, never stash.
- Nothing is pushed or deployed before the owner's yes. A push to `main` that touches `supabase/functions/**` deploys, so nothing is committed before it either.

## Review Focus

1. The answer is lost after the server finished, and the client tries again → «deleted», not an error (Task 1).
2. The profile's role cannot be read → refused; the coach must never slip through on an error (Task 1).
3. More than one page of photos, and a photo Storage says it removed but still lists → pages until empty; stops with an error instead of looping (Task 1).
4. A payment problem: the store is still trying to charge → the notice shows, also when the failed charge already reads «expired» (Task 2).
5. The web app's address is not in `ALLOWED_ORIGINS` → the function still answers it (Task 1).
6. The app is opened with the session of an account already deleted (lost answer, another phone) → the login, not onboarding (Task 2).
7. The coach has just reset the password, which ends the client's sessions → the new password is accepted on the sheet that is still open (Task 1).
8. A photo of theirs is still uploading from this phone → none outlives the account, and none is lost if it was not deleted (Task 3).

---

### Task 1: The server function

**Files:**
- Create: `supabase/functions/_shared/delete-account.ts`, `supabase/functions/delete-account/index.ts`
- Modify: `supabase/functions/_shared/cors.ts`, `.github/workflows/deploy-functions.yml` (add `delete-account` to the `for fn in` list)
- Test: `src/utils/delete-account-function.test.ts` (the handler, with fakes), `src/utils/delete-account-wiring.test.ts` (the real `index.ts` and supabase-js over a fake network; `scripts/test-resolve.mjs` maps the jsr address to the installed package), `src/utils/cors.test.ts`

**Interfaces:**
- Produces: `POST /functions/v1/delete-account` with `{ password }` → `200 { deleted: true }`, or `{ error }`: `unauthenticated` 401, `coach_account` 403, `invalid_request` 400, `wrong_password` 403, `too_many_attempts` 429, `delete_failed` 502.
- `handleDeleteAccount(deps: DeleteAccountDeps, body: unknown): Promise<{ status: number; body: Record<string, unknown> }>` with `deps`: `caller(): Promise<{ id: string; email: string } | "gone" | null>`, `role(id): Promise<string | null>`, `checkPassword(caller, password): Promise<"right" | "wrong" | "too_many">`, `listPhotos(id): Promise<string[]>`, `removePhotos(paths): Promise<void>`, `deleteUser(id): Promise<void>`.
- `withCors(handler, { anyOrigin?: boolean })`.

- [x] **Step 1: Failing tests.** One fake account in memory with an ordered `did` list. Cases and what `did` must be: right password → `list, remove, list, delete, list` and 200; wrong and too many → only `password`; no token → nothing; `gone` → 200 and nothing done; coach → 403 and no password check; role throws → 502 and nothing done; password missing, empty or not a string → 400; 230 photos → three removes; a photo that stays listed → 502 and no `delete`; `removePhotos` throws → 502 and no `delete`; `deleteUser` throws → 502; a late photo → removed after `delete`; the last sweep throws → still 200. CORS: listed origin allowed, other refused with 403 before the handler, `anyOrigin` answers both and the preflight, GET is 405. Wiring: which key asks each thing; another client's password is a wrong one; `session_not_found` → the account in the token, by its password; `bad_jwt` → 401 and nothing done.
- [x] **Step 2:** `npm test` → the new files fail (modules missing).
- [x] **Step 3:** Implement both modules and `index.ts`.
- [x] **Step 4:** `npm test` → all pass.

### Task 2: The app's call and rules

**Files:**
- Create: `src/lib/delete-account.ts`, `src/lib/forget-account.ts`
- Modify: `src/utils/subscription.ts` (add `storeMayCharge`), `src/providers/auth-provider.tsx` (a missing profile asks `closeIfDeleted` before onboarding)
- Test: `src/lib/delete-account.test.ts`, `src/utils/subscription.test.ts`

**Interfaces:**
- Consumes: Task 1's answers.
- Produces: `deleteAccount(invoke: (signal: AbortSignal) => Promise<{ data: unknown; error: unknown }>, options?: { ready?: Promise<void>; timeoutMs?: number }): Promise<"deleted" | DeleteAccountFailure>`, `type DeleteAccountFailure = "wrong_password" | "too_many_attempts" | "offline" | "failed"`; `isAccountKey(key: string, userId: string): boolean`; `closeIfDeleted(auth, forget: () => Promise<void>): Promise<boolean>`; `forgetAccount(userId: string): Promise<void>`; `storeMayCharge(access: MyAccess | null, now: Date): boolean`.

- [x] **Step 1: Failing tests** with the SDK's own `FunctionsHttpError` / `FunctionsFetchError`: each error of Task 1 → its failure, anything unknown (a gateway 401, a body that is not JSON, 200 without `deleted: true`) → `failed`, no network → `offline`, never answers → `failed` within the timeout and the call aborted; it asks only once `ready` is over, and never after it said `failed`. `closeIfDeleted`: only Auth's `user_not_found` closes the session and forgets; no session → nothing left to do; no connection, any other error, a live account or a session that could not be closed → still signed in. `storeMayCharge`: active and renewing → yes; billing issue → yes; ended less than 60 days ago → yes; cancelled, ended before that, a RevenueCat grant, no subscription, no access → no.
- [x] **Step 2–4:** fail, implement, pass.

### Task 3: Configuración

**Files:**
- Create: `src/hooks/use-delete-account.ts`, `src/components/delete-account-card.tsx`
- Modify: `src/lib/photo-queue.ts` (`holdPhotoQueue(): Promise<void>`, `releasePhotoQueue(): void`), `src/components/settings-row.tsx` (`danger?: boolean`), `src/components/ui/button.tsx` (the red button keeps its label readable while hovered or pressed), `app/(tabs)/settings.tsx`, `src/i18n/es.ts`, `src/i18n/en.ts`
- Test: `src/lib/photo-queue.test.ts` (the real queue over a fake network, with stand-ins for the native modules in `scripts/test-stubs`), `src/i18n/delete-account.test.ts` (the es copy word for word; the same keys in en, none empty)

**Interfaces:**
- Consumes: Task 2; `useAuth().signOut`, `usePremiumAccess`, `purchases.manage`, `BottomSheet`, `Input`, `Button`.
- Produces: `<DeleteAccountCard />`, `DeleteAccountForm` (presentational, for looking at the states).

- [x] **Step 1–4:** both tests fail; queue, copy, hook and components; they pass. Held: the photo on its way lands first and no other starts; released: it goes on; cleared and released: nothing is left to send.
- [x] **Step 5:** `npx tsc --noEmit` and `npx expo lint` → 0 errors.

### Task 4: End to end on a local copy, and looks

- [x] The real `index.ts` and supabase-js against a stand-in gateway and the local copy of the database (the harness of `local-schema-copy`): a client with rows in every table that has a user column and 230 photos; afterwards no row or file is left except `premium_log` without the name; the other clients are untouched.
- [x] Break each rule of Task 1 one at a time and see a test fail.
- [x] The real web app against the same stand-in, in a headless Chrome: the sheet in dark and light, on a phone, with little height and on a computer, idle, wrong password, will be charged, offline, deleting, in both languages; what is left in the browser afterwards.

### Task 5: Words

- [x] `docs/ADMIN_WEB_DB_CONNECTION.md` §6.9; one bullet in `CLAUDE.md` and `AGENTS.md` (identical).
- [x] The panel's `public/privacidad.html`, section 7: the way in the app first, the email for who cannot sign in.

### Task 6: After the owner's yes

- [x] Commit this plan's files and hunks, check `git log origin/main..HEAD`, push; the function deploys and Vercel publishes. Then the panel.
- [x] A test account of the owner's, end to end on the live project. Ran on 2026-12-28 on the web version, with a client that had a membership, a nutrition plan and one meal with its photo: the account, its 79 rows in 11 tables, its session and the photo are gone; `premium_log` keeps its row, plus `membership_deleted` and `premium_off`, all without the name; every other client's rows and files are the same as before. The same day from the owner's Android phone (release build of `493fb04`), with a second client that had a plan, a meal with its photo and the phone's push token: the same result, and the app went back to the login with no notice left scheduled. Not run on an iPhone (no build yet).
