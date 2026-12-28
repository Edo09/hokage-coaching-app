// delete-account: a client deletes THEIR OWN account from the app
// (Configuración → «Eliminar mi cuenta»), for good: their photos and every row
// that hangs from the account. Apple and Google require it of an app with
// sign-up. The payments history keeps its rows without the name.
//
// Any signed-in client may call it with { password }. The account is the one in
// the token, never anything in the body, and Supabase Auth checks the password
// again here, so a phone left unlocked is not enough. The coach is refused. It
// answers { deleted: true } or { error }; the order, and why, are in
// ../_shared/delete-account.ts. The app also runs on the web, so it answers any
// origin (../_shared/cors.ts).
//
// Needs no secret and no migration.
//   supabase functions deploy delete-account --project-ref rzgwkwxskrovxnnymxqo

import { createClient, isAuthSessionMissingError } from 'jsr:@supabase/supabase-js@2';
import { adminClient, apiKey, callerClient } from '../_shared/coach.ts';
import { json, withCors } from '../_shared/cors.ts';
import { type DeleteAccountDeps, handleDeleteAccount, PAGE } from '../_shared/delete-account.ts';

const PHOTOS = 'meal-photos';

/** The account a token names, or null. It reads the token without checking it:
 *  only for one Auth has just vouched for. */
function subjectOf(req: Request): string | null {
  try {
    const payload = (req.headers.get('Authorization') ?? '').split('.')[1];
    return JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))).sub ?? null;
  } catch {
    return null;
  }
}

function accountDeps(req: Request): DeleteAccountDeps {
  const db = callerClient(req);
  const admin = adminClient();
  return {
    caller: async () => {
      const { data: { user }, error } = await db.auth.getUser();
      if (user?.email) return { id: user.id, email: user.email };
      if (error?.code === 'user_not_found') return 'gone';
      // The token is genuine and its session has ended, as when the coach resets
      // the password of a client who forgot it for this very step: the phone's
      // token goes on for up to an hour. The password they type decides.
      const id = isAuthSessionMissingError(error) ? subjectOf(req) : null;
      if (id) {
        const { data, error: unread } = await admin.auth.admin.getUserById(id);
        if (unread?.code === 'user_not_found') return 'gone';
        if (unread) throw unread;
        return data.user.email ? { id, email: data.user.email } : null;
      }
      // 4xx is Auth's «no»; anything else is not an answer.
      if (error && !(error.status && error.status >= 400 && error.status < 500)) throw error;
      return null;
    },
    // Read with the service role, so no row-level rule can hide that it is the coach.
    role: async (userId) => {
      const { data, error } = await admin.from('profiles').select('role').eq('id', userId).maybeSingle();
      if (error) throw error;
      return data?.role ?? null;
    },
    checkPassword: async ({ id, email }, password) => {
      const auth = createClient(Deno.env.get('SUPABASE_URL')!, apiKey('SUPABASE_PUBLISHABLE_KEYS'), {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth;
      const { data, error } = await auth.signInWithPassword({ email, password });
      if (!error) return data.user?.id === id ? 'right' : 'wrong';
      if (error.code === 'invalid_credentials') return 'wrong';
      if (error.status === 429) return 'too_many';
      throw error;
    },
    listPhotos: async (userId) => {
      const { data, error } = await admin.storage.from(PHOTOS).list(userId, { limit: PAGE });
      if (error) throw error;
      // An entry without an id is a folder; the app never makes one.
      return data.filter((file) => file.id != null).map((file) => `${userId}/${file.name}`);
    },
    removePhotos: async (paths) => {
      const { error } = await admin.storage.from(PHOTOS).remove(paths);
      if (error) throw error;
    },
    deleteUser: async (userId) => {
      const { error } = await admin.auth.admin.deleteUser(userId);
      // Two taps at once: the other request got there first.
      if (error && error.code !== 'user_not_found') throw error;
    },
  };
}

Deno.serve(withCors(async (req) => {
  const body = await req.json().catch(() => null);
  const answer = await handleDeleteAccount(accountDeps(req), body);
  return json(answer.body, answer.status);
}, { anyOrigin: true }));
