# «Eliminar mi cuenta»: a client deletes their own account in the app

Date: 2026-12-23 · Status: approved by the owner in chat the same day ·
Repos: `hokage-coaching-app` (Edge Function, app) and `hokage-web-panel` (one
section of the privacy page). No migration, no new secret, no new dependency.

## Why

Apple and Google refuse an app where people can sign up but cannot delete their
account from inside it, and without the stores nobody can pay. Today an account
is deleted by hand in the Supabase dashboard, which leaves its photos behind.

- Google wants a way in the app **and** a web link (the privacy page's
  `#eliminar-cuenta`): https://support.google.com/googleplay/android-developer/answer/13327111
- Apple wants it started in the app, not by email, and wants a subscriber told
  that the store keeps charging: https://developer.apple.com/support/offering-account-deletion-in-your-app/

## What the client sees

- The last row of Configuración: «Eliminar mi cuenta». The coach never sees it.
- It opens a sheet that says what is deleted, that it cannot be undone and that
  the payments history stays without their name; asks for their password; and
  has the red button and «Cancelar».
- If the store may charge them again, a notice above the password: deleting
  the account does not cancel the subscription, so cancel it first in App Store
  or Google Play. With «Gestionar suscripción» where this device can open the
  store. It warns; it does not block (Apple's rule). It also shows for 60 days
  after a subscription ended: a charge that failed looks just like that here,
  and both stores go on trying it for that long.
- A wrong password is said under the field, with who to ask for a new one.
- When it is done: the login screen, with «Tu cuenta fue eliminada».

## What happens on the server

The Edge Function `delete-account` takes `{ password }` and the client's token,
and in this order:

1. The account is the token's, never anything in the body. A genuine token of
   an account that no longer exists answers «deleted»: the answer to the first
   try was lost, and the client tries again. A genuine token whose session has
   ended still counts: the coach's password reset ends every session of the
   client, who is then on this very screen with the new password and a token
   that goes on for up to an hour. The password decides.
2. The coach's account is refused. So is everyone when the role cannot be read.
3. Supabase Auth checks the password (its own limit on tries applies).
4. Every photo in `meal-photos/<account>/` is removed. If one cannot be, it
   stops there: «deleted» always means the photos too.
5. The account is deleted; every table with the client's data cascades from
   `auth.users`.
6. The photos once more, for one that finished uploading meanwhile. A failure
   here is only logged: the account is gone.

What stays: `premium_log` without the name (the privacy page says so),
`revenuecat_events`, and up to 30 days of `meal_estimate_errors` (why an
estimate failed), both with a number that no longer leads to anybody.

It answers any browser origin, unlike the coach's functions: the app also runs
on the web, at an address that `ALLOWED_ORIGINS` does not list, and what it
trusts is the token and the password, which no other site has.

## On the phone

Before asking, the app waits for the photo it is sending, if any, and starts no
other: one that landed after the server had looked for the photos would outlive
the account. That wait counts in the same minute the sheet gives the server, and
once the sheet has said «no pudimos» nothing is sent any more. If the account was
not deleted, the photos go on.

Afterwards, the normal sign-out (push token, session, caches, queued writes and
photos, reminders), then what sign-out leaves on purpose for the next time: the
onboarding mark, the shopping-list ticks, the training day they picked, the
exercise they had half done and the cached images. On a shared phone another
client's stay, except the ticks, which do not say whose they are.

A phone can keep the session of an account that is already gone: the answer got
lost, the connection dropped before the sign-out, or it was deleted from
another phone. The next time the app opens there it finds no profile, asks Auth,
and if the account no longer exists it closes the session and forgets the same
things, instead of starting onboarding. An app left open signs out by itself
within the hour, when its session can't be renewed, like any session that ended;
there those small things stay on the phone.

## Approaches

- **An Edge Function (picked).** The usual way with Supabase. Photos, password
  and account in one place that finishes even if the phone goes away.
- **A database function, with the app removing the photos first.** No deploy,
  but it reads Auth's private password column, and photos depend on the phone.
- **A request the coach attends to.** Apple does not accept it by email, and the
  panel has no way to delete an account.

## Not in it

Freezing an account, exporting data, deleting the customer in RevenueCat (the
privacy page says the stores and RevenueCat keep their own records), and a
delete button in the panel.

## Relation to «photos of deleted accounts» (`delete-orphan-photos`)

That daily job, written the same day by another session and waiting for the
owner's yes, stays useful for accounts deleted by hand and for a photo sent from
a second phone after the deletion. Neither needs the other.
