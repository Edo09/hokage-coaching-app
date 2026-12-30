# Google Play listing

What Google Play Console asks for, taken from the app's code on 2026-12-28.
Everything here is meant to be public; never add the reviewer's password or
real clients' data (this repository is public).

`es-419/` follows the folder layout of fastlane's `supply`:

| File | Console field | Limit |
| --- | --- | --- |
| `title.txt` | Nombre de la app | 30 characters |
| `short_description.txt` | Descripción breve | 80 |
| `full_description.txt` | Descripción completa | 4000 |
| `changelogs/default.txt` | Notas de la versión | 500 |
| `images/icon.png` | Ícono | 512 × 512, 32-bit |
| `images/featureGraphic.png` | Gráfico de funciones | 1024 × 500, no alpha |
| `images/phoneScreenshots/*.png` | Capturas de pantalla | 1080 × 1920, no alpha |

The client in the screenshots («Laura») is made up, and they show no exercise
animation. The full description says that a subscription is needed: that is true
only while `premium_settings.enforced` is on, so publish with it on.

## Store settings

- Package `com.edo09.hokagecoaching` (permanent once uploaded), default language
  Español (Latinoamérica), app, free, category Salud y bienestar.
- Website: https://hokagecoaching.com.do (`docs/WEBSITE.md`)
- Contact email: contacto@hokagecoaching.com.do
- Privacy policy: https://hokage-web-panel.vercel.app/privacidad.html

## Forms («Contenido de la app»)

Change the answer here and in the console when the code it comes from changes.

| Form | Answer | Where it comes from |
| --- | --- | --- |
| Ads, advertising ID | No | No ads SDK, no `AD_ID` permission |
| Target audience | 18 and over | The privacy policy, `MIN_AGE` in `src/utils/age.ts` |
| Health apps | Actividad y ejercicio; Nutrición y control de peso | Program and nutrition tabs. The notice is `health.notice`: first step of the onboarding and Configuración |
| Financial features, government, news | No | |
| Content rating | Everything no, except digital purchases | No chat and no public profiles; a client's data is read only by the coach (RLS) |
| Sign-in details | An account with a program, a plan and an active membership | Credentials go only in the console |
| Account deletion | Yes, `privacidad.html#eliminar-cuenta` | `delete-account`, Configuración |

### What the app does because of the stores' rules

- The phones' apps never say how to pay the coach: «Contacta a tu coach para
  renovar» shows only on the web (`showsRenewHint`). Neither store lets an app
  that sells subscriptions send people to pay elsewhere.
- `SYSTEM_ALERT_WINDOW`, which Expo's template adds and the app does not use, is
  blocked in `app.json`.

### Data safety

Encrypted in transit; users can ask for deletion; no independent review. All
collected, none processed only ephemerally, none shared. «None shared» relies on
the AI providers working as service providers, which for Gemini means the paid
plan: its terms for unpaid use are different.

| Data type | Required | Purposes | In the app |
| --- | --- | --- | --- |
| Nombre; Correo electrónico; ID de usuario | Yes | App functionality, account management | `profiles`, Supabase Auth |
| Otra información (personal) | No | App functionality, personalization | Age, sex, job type, available days (onboarding can be skipped) |
| Información de salud | No | App functionality, personalization | Weight, height, meals, supplements |
| Información de estado físico | No | App functionality | Logged sets, exercises, completed days |
| Fotos | No | App functionality | `meal-photos` |
| Otro contenido generado por usuarios | No | App functionality | Note to the coach, meal texts |
| Historial de compras | Yes | App functionality, analytics | RevenueCat |
| Ubicación aproximada | Yes | App functionality, analytics | RevenueCat reads the country from the IP address; the app never uses GPS |
| Dispositivo u otros ID | Yes | App functionality | Push token, Firebase installation ID |

## Subscription

One product, `hokage_premium_v1`, with three auto-renewing base plans. The coach
decides the prices. Google does not allow an ID to be changed or used again.

| Base plan | Period | RevenueCat package (`src/config/purchases.ts`) |
| --- | --- | --- |
| `monthly-autorenewing` | 1 month | `$rc_monthly` |
| `quarterly-autorenewing` | 3 months | `$rc_three_month` |
| `annual-autorenewing` | 1 year | `$rc_annual` |

The console lets a subscription be created only after a build has been uploaded.
