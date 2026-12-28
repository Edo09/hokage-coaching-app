// Helpers shared by the coach-only Edge Functions (create-client,
// reset-client-password, generate-program, generate-nutrition-plan): verify
// the caller is the coach, get a caller-scoped or service-role client, and
// generate the one-time temporary passwords the coach hands out. ai-complete,
// which any signed-in client may call, uses callerClient, and adminClient only
// to refund a failed call; estimate-meal and delete-orphan-photos, which only
// the database calls, use adminClient.

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';

/** The key the functions take from each of the JSON dictionaries (key by name)
 *  that Supabase hands them. To replace one: docs/ADMIN_WEB_DB_CONNECTION.md §6.10. */
const KEY_NAMES = { SUPABASE_PUBLISHABLE_KEYS: 'default', SUPABASE_SECRET_KEYS: 'default' };

/** One of the project's API keys. SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY
 *  come too, but Supabase documents them as the legacy keys, which it retires in
 *  early 2027. */
export function apiKey(variable: keyof typeof KEY_NAMES): string {
  const name = KEY_NAMES[variable];
  try {
    const key = JSON.parse(Deno.env.get(variable) ?? '')[name];
    if (typeof key === 'string') return key;
  } catch {
    // The parser's error quotes the text it could not read, and some functions
    // answer with the error they got.
  }
  throw new Error(`${variable} holds no key named "${name}"`);
}

/** A client acting as the caller: their own token + the public key, so RLS
 *  applies to everything it reads. */
export function callerClient(req: Request): SupabaseClient {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    apiKey('SUPABASE_PUBLISHABLE_KEYS'),
    { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
  );
}

/** Whether the request's JWT belongs to the coach. Checked with the
 *  caller's own token + the public key, so RLS applies to the lookup. */
export async function verifyCoach(req: Request): Promise<'coach' | 'unauthenticated' | 'forbidden'> {
  const caller = callerClient(req);
  const { data: { user } } = await caller.auth.getUser();
  if (!user) return 'unauthenticated';

  const { data: me } = await caller.from('profiles').select('role').eq('id', user.id).single();
  return me?.role === 'coach' ? 'coach' : 'forbidden';
}

/** Service-role client for the privileged work: the secret key acts as that
 *  role. It is provided to functions automatically and never leaves the server. */
export function adminClient(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, apiKey('SUPABASE_SECRET_KEYS'));
}

/** Temporary password, returned ONCE to the coach who shares it with the
 *  client out-of-band (WhatsApp). The client signs in with it and changes it
 *  in the app's Ajustes screen. No lookalike characters (0/O, 1/l/I). */
export function tempPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return 'Hkg-' + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}
