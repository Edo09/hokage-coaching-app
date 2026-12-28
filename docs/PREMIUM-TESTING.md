# Premium: a checklist for a person testing it

For someone who will try Premium by hand: a **client** on a phone and the **coach** in the web panel. Work through it in order and tick the boxes. Every step has an *Expect* line.

**On a device, only one purchase has run so far** (R2.3, 2026-12-23). Most *Expect* lines still come from the design and the code, not from a run, so a mismatch is either a bug or a mistake in this list. Report it either way (see *What to send back*).

Related: the design, `docs/superpowers/specs/2026-11-16-premium-subscriptions-design.md`; the server, the switch and the SQL, `docs/ADMIN_WEB_DB_CONNECTION.md` §6.7.

## Where things stand (2026-12-23)

The switch `premium_settings.enforced` is **false**, so nobody is locked. The RevenueCat project exists (Test Store only), with its webhook and both function secrets. A monthly test purchase made on a phone (Android 14) reached the server as an active sandbox subscription; a test month lasts 5 minutes. Its first two renewals arrived together, about 6 minutes after the first month ended, and the phone and the panel picked them up. The dev client this checklist uses (a debug build made on 2026-11-24) takes its code, and the Test Store key, from the app server on the PC.

| Round | What it checks | What it needs | Possible today |
|---|---|---|---|
| 1 | Asking the coach for a program or a plan, the coach's side of it, and that nothing is locked while the switch is off | the phone build, the panel, the coach's login | yes |
| 2 | Buying with RevenueCat's Test Store | set up; the monthly purchase, the settings card, the panel and a restore passed; the other steps are open | yes |
| 3 | The locked screens, buying to unlock, «Sin acceso» in the panel | Round 2, and the owner turning the switch on | no |
| 4 | The 13 cases of the design, in the Apple and Google sandboxes | store accounts and products, a build on a Play testing track | no |

Not covered at all: iOS (untested, no build), purchases with real money, and the web build (it cannot sell).

## Rehearsed on a local copy (2026-12-28)

Rounds 3 and 4 were rehearsed on the PC: the app (its web build), the panel and the Edge Functions of this repo against a throwaway copy of the database (the live schema, made-up people, the switch on), with a make-believe store in RevenueCat's place. Nothing live was touched.

**It passed there:** all of Round 3; the cases of Round 4 as far as the server, the app's screens and the panel go; a payment notice that is lost, repeated, or arrives while RevenueCat is down; and a client who tries to go round the app (without access the server gives none of the coach's content and takes no log).

**It cannot show**, so the rounds below still have to be run: the stores' own purchase screens, real renewals, notifications, and anything on a phone.

**One defect came out of it:** a client whose renewal the store confirmed late was locked out until it arrived. Fixed in `supabase/migrations/20261228150000_premium_late_renewals.sql` and in the two RevenueCat functions; a real renewal on Google Play is still to confirm it.

**Good to know for Round 3:** an app that is open does not hear of the switch by itself. It notices when the client changes tab or comes back to it, if its last answer is more than 30 seconds old. Until then what the client ticks is refused by the server and the app says «Algunos cambios no se pudieron sincronizar».

## Rules

- It is the live project, with one coach. Every account, request, membership and purchase you make is a real row. Name your accounts «TEST …» and finish with *Cleanup*.
- Only Round 3 touches the switch, and only the owner does that.
- Keep the app in Spanish (the default; Perfil → ⋮ → «Configuración» → «Idioma») so the labels below match.
- The **owner** is whoever holds the Supabase, RevenueCat and store accounts and the coach's login. The **tester** needs the phone, a browser and the PC that serves the app.

## Setup (once)

### 1. The phone (Android; iOS is untested)

- [ ] Remove any other build of Hokage from the phone. A build from EAS is signed differently and blocks the install (removing it deletes its local data).
- [ ] Turn on USB debugging on the phone and plug it into the PC. Accept the PC's key on the phone.
- [ ] Install the dev client (about 101 MB, made 2026-11-24 from the code at that date). In PowerShell, from the app repo (`adb` is not on the PATH):

```powershell
$adb = "C:/Users/Signos/android-toolchain/sdk/platform-tools/adb.exe"
& $adb devices
& $adb install --user 0 -r android/app/build/outputs/apk/debug/app-debug.apk
```

`devices` should list the phone as `device`, not `unauthorized`. If the APK is gone, the owner rebuilds it (about 11 minutes: `npx expo prebuild --platform android`, then `gradlew.bat :app:assembleDebug -PreactNativeArchitectures=arm64-v8a` inside `android/`, with the JDK 17 and Android SDK that live in `C:/Users/Signos/android-toolchain`).

### 2. The app server

A dev client holds no JavaScript: it loads the app from the PC, so the PC stays on with this running.

- [ ] In the app repo: `npm start` (that is `expo start --dev-client --localhost`).
- [ ] In a second PowerShell window: `& $adb reverse tcp:8081 tcp:8081`. The server listens on localhost only, so Wi-Fi alone does not reach it.
- [ ] Open the app on the phone. *Expect:* it finds the server on localhost:8081 (or type `http://localhost:8081`), bundles for about a minute the first time, then shows the login screen.

### 3. The panel

- [ ] Open the panel at its deployed address (ask the owner; whether it has deployed is unconfirmed), or on the owner's PC run `npm run dev` in `hokage-web-panel` and open the address Vite prints (usually `http://localhost:5173`).
- [ ] Sign in as the coach.

If you run the panel locally, «Añadir cliente» (R1.8) may be refused: the `create-client` function answers browsers only from the origins in its `ALLOWED_ORIGINS` secret, and `http://localhost:5173` may not be one of them. Then use the app's sign-up for test clients instead.

### 4. A test client

- [ ] On the phone: «Regístrate» → your name, an email you control, a password of 8 or more characters → «Crear cuenta». *Expect:* it signs in at once (email confirmation was off on 2026-11-07). If it says «Revisa tu correo», confirmation is on: use the link in the email. If it says account creation is not available, create the client from the panel instead (R1.8).
- [ ] Finish the short onboarding. Accept the offer of reminders («Activar») and the system's notification prompt if you want to see a push in R1.5.

### 5. Starting state (owner, read-only)

In the Supabase SQL editor:

```sql
select enforced from public.premium_settings;                                -- false for rounds 1 and 2
select count(*) from public.memberships;                                     -- 1 on 2026-12-09
select count(*) from public.subscriptions;                                   -- 0 on 2026-12-09
select kind, status, count(*) from public.content_requests group by 1, 2;    -- no rows on 2026-12-09
```

## Round 1: asking the coach (possible today)

The switch is off, so every client counts as having access.

- [ ] **R1.1 Nothing is locked.** Phone, signed in as the TEST client: open Inicio, Programa, Nutrición, Progreso and Perfil. *Expect:* no paywall and no lock message anywhere.
- [ ] **R1.2 Ask for a program.** Programa tab. *Expect:* «Aún sin programa», «Pide tu programa y tu coach lo preparará para ti.» and a button «Solicitar programa». Tap it: a sheet offers an optional note («Nota para tu coach (opcional)»). Write one and tap «Enviar solicitud». *Expect:* the tab now says «Solicitud enviada», «Tu coach la verá y te avisará cuando esté lista.» and «Enviada el …», with no button, and Inicio's program card says the same.
- [ ] **R1.3 Ask for a nutrition plan, without a note.** Nutrición tab: «Aún sin plan de nutrición» → «Solicitar Plan de nutrición» → «Enviar solicitud». *Expect:* «Solicitud enviada».
- [ ] **R1.4 The coach sees both.** In the panel:
  - the home page, «Panel»: the card «Hoy necesita tu atención» starts with the TEST client, «Solicitó un programa» (with your note) and «Solicitó un plan de nutrición», with the actions «Crear programa» and «Crear plan»;
  - the bell in the header has a notice for each request (it may arrive without a reload);
  - «Clientes»: the TEST client has a «Solicitud» pill, and the «Solicitud» filter chip shows a count;
  - the client's page: in «Programas» and in «Nutrición», a banner «Solicitó un programa · el …» (or «… un plan de nutrición …») with the note and a «Descartar» button.
- [ ] **R1.5 Answer one by assigning it.** In the client's «Programas» tab build a short program and press «Asignar a <nombre>» (leave the status «Activo»). *Expect:* the program banner goes (after the tab reloads), the program row leaves «Hoy necesita tu atención», and on the phone «Solicitud enviada» is replaced by the program within seconds, with no restart. With notifications allowed, a push «Tienes un nuevo programa» should arrive (never tried on a dev build; it needs the phone's push registration to have worked).
- [ ] **R1.6 Answer the other by dismissing it.** In «Nutrición» press «Descartar». *Expect:* a «Solicitud descartada» message and the banner goes. On the phone «Solicitud enviada» disappears and «Solicitar Plan de nutrición» is back.
- [ ] **R1.7 Ask again: offline, then a double tap.** Put the phone in airplane mode, tap «Solicitar Plan de nutrición» and «Enviar solicitud». *Expect:* a message that it could not be sent or needs a connection (for example «No se pudo enviar la solicitud. Inténtalo de nuevo.») and nothing new in the panel. Turn airplane mode off, open the sheet again and tap «Enviar solicitud» twice quickly. *Expect:* exactly one request (one banner, one row in the attention card).
- [ ] **R1.8 Add a client from the panel.** «Añadir cliente» (name and email), twice with different test names: once with «Dar acceso ahora» on (the default) and once with it off. *Expect:* each shows «Cliente creado» and a temporary password. With the toggle on, that client's «Membresía» tab shows an active membership with no end date and «Clientes activos» on the «Panel» goes up by one; with it off there is no membership and the count does not move. The dialog tells the client to change the password in the app's «Configuración».
- [ ] **R1.9 Still dark.** Panel: «Sin acceso» and «Dar acceso» appear nowhere, and «Clientes activos» equals the number of active memberships (1 on 2026-12-09, plus what R1.8 added). Phone: ⋮ → «Configuración» has no «Suscripción» card (it appears once a subscription exists, or in a dev build that has a RevenueCat key).

## Round 2: buying with RevenueCat's Test Store

Owner first. All four were done on 2026-12-23 (test prices: US$9.99, 26.99 and 89.99; the real ones are the coach's to decide):

- [x] RevenueCat: a project with a Test Store, the products attached to the entitlement `premium_access`, and one offering holding the packages `$rc_monthly`, `$rc_three_month` and `$rc_annual`.
- [x] Supabase function secrets (`npx supabase@3.1.0 secrets set … --remote=rzgwkwxskrovxnnymxqo`): `REVENUECAT_API_KEY` (the project's secret key, `sk_…`, API version V1) and `REVENUECAT_WEBHOOK_SECRET`.
- [x] RevenueCat → Integrations → Webhooks: URL `https://rzgwkwxskrovxnnymxqo.supabase.co/functions/v1/revenuecat-webhook`, the same value as `REVENUECAT_WEBHOOK_SECRET` in Authorization, production and sandbox, all apps. «Send test event». *Expect:* 200 and a `TEST` row in `revenuecat_events` with outcome `ignored`.
- [x] In the app repo's `.env.local`: `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY=test_…` (the Test Store key; development only, a release build ignores it). Restart `npm start` (add `--clear` if the old value sticks) and reopen the app.

Then:

- [ ] **R2.1** ⋮ → «Configuración». *Expect:* a card «Suscripción» with «Sin suscripción», «Ver planes» and «Restaurar compras». A dev build shows «Ver planes» even while the switch is off. (In a dev build a floating gear, the developer menu, can sit over ⋮: drag it aside.)
- [ ] **R2.2** Tap «Ver planes». *Expect:* «Acceso Premium» with three plans, «Mensual», «Trimestral» and «Anual», each with the Test Store's price (the longer ones also a per-month figure and a saving), «Suscribirme», «Restaurar compras», the renewal text and the links «Términos de uso» and «Política de privacidad».
- [x] **R2.3** (passed 2026-12-23) Pick «Mensual», «Suscribirme», confirm in the Test Store's dialog. *Expect:* «Confirmando tu compra…», then «¡Ya eres Premium!» and «Listo». Success shows only once the server confirms, a few seconds later; after a minute without it the screen says «Tu compra se está procesando» and keeps waiting.
- [x] **R2.4** (passed 2026-12-23) Back in «Configuración». *Expect:* «Suscripción», «Activa», «Se renueva el …», the chip «Compra de prueba (sandbox)» and «Gestionar suscripción».
- [x] **R2.5** (passed 2026-12-23) Owner, SQL: the purchase arrived.

```sql
select user_id, status, is_premium, store, environment, access_until, last_synced_at
  from public.subscriptions order by last_synced_at desc limit 10;           -- one row: active, sandbox
select event_type, outcome, count(*) from public.revenuecat_events group by 1, 2 order by 1, 2;
select received_at, event_type, error from public.revenuecat_events
  where outcome = 'failed' order by received_at desc limit 10;               -- none
```

  The panel's «Historial de pagos» shows the same without SQL: «Compró una suscripción» with its price and the mark «Prueba», then «Premium activado».

- [x] **R2.6** (passed 2026-12-23) A test month lasts 5 minutes and its renewal can be a few minutes late: until it arrives the server and the app still count the subscription, and the panel says «Debía renovarse el …» and «La tienda aún no confirma la renovación.» (on the day of the test it read «Vencida»). Panel: the client's «Membresía» tab shows a card «Suscripción de la tienda» («Activa», the chip «Compra de prueba (sandbox)», the note «Solo lectura: la gestiona la tienda.»), and the «Membresías» page has a line «Suscripción · Activa · …» for that client. «Clientes activos» still counts the active memberships (the switch is off).
- [ ] **R2.7** On two more TEST accounts, buy «Trimestral» and «Anual». *Expect:* the same as R2.3 to R2.6, with the right plan.
- [ ] **R2.8** On a TEST account with no subscription, open the paywall and close the Test Store's dialog without buying. *Expect:* nothing happens and no error; you stay on the paywall. Then tap «Suscribirme» twice quickly. *Expect:* one dialog and one purchase.
- [ ] **R2.9** (first half passed 2026-12-23) «Restaurar compras» on an account that has a subscription: «Compras restauradas». On one that has none: «No encontramos compras para restaurar».

## Round 3: the locked screens (not possible yet)

**Warning.** The switch is global. With it on, every client who has neither a membership nor a store subscription loses their program and plan, and those are the coach's real clients. Old app builds and the web version cannot buy, so clients on them keep access only through a membership. Going back is one statement.

Owner first:

- [ ] Round 2 passed. Without it the paywall says «Las suscripciones no están disponibles por ahora.» and a locked client cannot buy.
- [ ] Who would be locked? Give each of them who should keep access a membership (the «Membresías» page, or one SQL `insert`) before the switch goes on:

```sql
select id, display_name from public.profiles where role = 'user' and public.premium_source_for(id) is null;
```

- [ ] Turn it on, with the way back ready:

```sql
update public.premium_settings set enforced = true,  updated_at = now();   -- on
update public.premium_settings set enforced = false, updated_at = now();   -- back
```

Then, with a TEST account that has no membership and no subscription (the one from Round 1 will do):

- [ ] **R3.1** Programa and Nutrición. *Expect:* where something was assigned (the program from R1.5): «Tu acceso terminó», «Renueva tu suscripción para volver a tu programa. Tu historial sigue aquí.» and «Renovar suscripción», which opens the paywall. Where nothing was: «Aún sin plan de nutrición», «Suscríbete y pídele tu plan de nutrición personalizado a tu coach.» and the button «Solicitar Plan de nutrición», which opens the paywall, not the request sheet. Inicio's program card follows the program.
- [ ] **R3.2** Progreso and its history. *Expect:* the charts and the history still draw (they fall back to the exercise names stored with each log) and nothing crashes.
- [ ] **R3.3** Panel. *Expect:* the TEST client shows «Sin acceso» (in the list and in the client page's header) with «Dar acceso» beside it; a client with a membership shows no warning; «Clientes activos» now counts the clients with access.
- [ ] **R3.4** Press «Dar acceso» (it asks first, and gives 30 days). *Expect:* the warning goes, and on the phone the program and plan come back within seconds, with no restart.
- [ ] **R3.5** On another locked TEST account: «Ver planes», buy. *Expect:* access returns once the server confirms, the content shows, and the panel shows the subscription on that client and no «Sin acceso».
- [ ] **R3.6** Owner: switch back (`enforced = false`) unless this is the go-live. *Expect:* the locked screens go and the request buttons return.

## Round 4: the stores' sandboxes (not possible yet)

The owner sets up the stores first (Apple, Google, RevenueCat; the design's «Setup outside the code»). Google's service-account validation takes up to 36 hours, so start there. The app has to be on a Play testing track. Run the 13 cases on both platforms, with sandbox testers; a sandbox month lasts 5 minutes.

| # | Case | What you do | Expect |
|---|---|---|---|
| 1 | New user, nothing | A new TEST account, switch on | Programa and Nutrición say «Aún sin …» and the button opens the paywall; nothing to read; «Configuración» shows «Sin suscripción» and «Ver planes» |
| 2 | Buy monthly | Buy «Mensual» | «¡Ya eres Premium!»; the card says «Activa» with the renewal date and the sandbox chip; the panel shows the subscription; `subscriptions` has an `active`, `sandbox` row |
| 3 | Buy quarterly | Buy «Trimestral» | The same |
| 4 | Buy annual | Buy «Anual» | The same |
| 5 | Subscribed, asks for a program | «Solicitar programa» → send | «Solicitud enviada»; the panel shows «Solicitó un programa» |
| 6 | Subscribed, asks for a plan | «Solicitar Plan de nutrición» → send | The same for the plan |
| 7 | Both assigned | The coach assigns both | The content shows and both requests close by themselves |
| 8 | Cancels, keeps access | Cancel in the store's subscription settings | «Cancelada» and «Termina el …» (the store can take up to about two hours to say so); the content stays readable until that day |
| 9 | Expires | After 8, wait for the period to end | «Vencida» and «Terminó el …»; the tabs say «Tu acceso terminó» with «Renovar suscripción»; Progreso and the history still draw; no crash |
| 10 | Restores | Sign in on a fresh install of a phone with the store account; «Restaurar compras» | «Compras restauradas» and access returns |
| 11 | New device | Sign in with the same account on a second phone | The same subscription and access (they come from the server's row) |
| 12 | Payment problem | Make the sandbox charge fail (the store's tester settings) | «Problema de pago» with «La tienda no pudo cobrar. Actualiza tu método de pago para no perder el acceso.»; access lasts to the end of the grace, then none |
| 13 | Premium action without access | No access, switch on | The request sheet cannot be reached (the button opens the paywall), no program or plan is readable, nothing can be logged |

## Cleanup

- [ ] Panel: dismiss any request still pending from the tests.
- [ ] Delete every TEST account: Supabase dashboard → Authentication → Users → delete. The panel has no delete button for a client. The design says a deleted client's subscriptions, requests and notices go with the account; that has not been tried, so check afterwards (owner, SQL):

```sql
select count(*) from public.memberships;                                     -- back to the starting number
select count(*) from public.subscriptions;                                   -- back to the starting number
select kind, status, count(*) from public.content_requests group by 1, 2;    -- nothing left from the tests
```

- [ ] If Round 3 ran and it was not the go-live: `select enforced from public.premium_settings;` is `false` again.
- [ ] The payments history keeps the rows of a deleted account, as «Cuenta eliminada», and the panel cannot erase them. To leave none from the tests (owner, SQL): `delete from public.premium_log where data ->> 'environment' = 'sandbox';` and, for a TEST client's memberships, `where client_id = '<their id>'`.
- [ ] Test Store purchases and the stores' sandbox subscriptions need no clean-up (the sandbox ones stop renewing by themselves).

## What to send back

- The ticked list. For every step that did not match: its number, what you saw (a screenshot or a screen recording), the TEST account's email and the time.
- With `npm start` running, its window shows the app's warnings and errors. Copy the lines around the time of the failure.
- Never send a password, the coach's login or a key.
