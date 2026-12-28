// The logic behind the delete-account Edge Function: a client deletes their own
// account, for good. Supabase is passed in, so
// src/utils/delete-account-function.test.ts runs it with fakes; the function's
// index.ts only wires the real one. No imports, so Deno and `npm test` both
// load it. Design: docs/superpowers/specs/2026-12-23-delete-account-design.md
//
// The rule the order comes from: «deleted» is only said when nothing of the
// client's is left. The photos go first because they are files, which the
// account does not take with it; if one stays, so does the account, and the
// client can try again.

/** Photos listed, and removed, per request to Storage. */
export const PAGE = 100;

export type Caller = { id: string; email: string };

export type DeleteAccountDeps = {
  /** Whose token this is. «gone»: a genuine one, of an account that no longer
   *  exists. null: nobody's. Throws when Auth can't say. */
  caller(): Promise<Caller | 'gone' | null>;
  /** The role in their profile, null without one. Throws when it can't be read. */
  role(userId: string): Promise<string | null>;
  /** Auth's word on the password. Throws when it can't say. */
  checkPassword(caller: Caller, password: string): Promise<'right' | 'wrong' | 'too_many'>;
  /** The photos in this account's folder, at most PAGE. */
  listPhotos(userId: string): Promise<string[]>;
  /** Removes these files. Throws when Storage refuses. */
  removePhotos(paths: string[]): Promise<void>;
  /** Deletes the account. Every table with the client's data cascades from it. */
  deleteUser(userId: string): Promise<void>;
};

export type DeleteAccountAnswer = { status: number; body: Record<string, unknown> };

const DELETED: DeleteAccountAnswer = { status: 200, body: { deleted: true } };
const refuse = (status: number, error: string): DeleteAccountAnswer => ({ status, body: { error } });

/** Removes every photo in the account's folder, page after page. One that is
 *  still listed after it was asked to go is a failure, not another page. */
async function removeAllPhotos(deps: DeleteAccountDeps, userId: string): Promise<void> {
  const asked = new Set<string>();
  for (;;) {
    const photos = await deps.listPhotos(userId);
    if (photos.length === 0) return;
    if (photos.some((path) => asked.has(path))) throw new Error('a photo is still there after it was removed');
    for (const path of photos) asked.add(path);
    await deps.removePhotos(photos);
  }
}

/** One request. The account is always the token's; the body only holds the password. */
export async function handleDeleteAccount(deps: DeleteAccountDeps, body: unknown): Promise<DeleteAccountAnswer> {
  try {
    const caller = await deps.caller();
    // The first try did it and its answer never reached the phone.
    if (caller === 'gone') return DELETED;
    if (caller === null) return refuse(401, 'unauthenticated');

    // The coach is the whole app. A role that can't be read throws, so an
    // error never lets them through.
    if ((await deps.role(caller.id)) === 'coach') return refuse(403, 'coach_account');

    const password = (body as { password?: unknown } | null)?.password;
    if (typeof password !== 'string' || password === '') return refuse(400, 'invalid_request');
    const checked = await deps.checkPassword(caller, password);
    if (checked === 'too_many') return refuse(429, 'too_many_attempts');
    if (checked !== 'right') return refuse(403, 'wrong_password');

    await removeAllPhotos(deps, caller.id);
    await deps.deleteUser(caller.id);
    // A photo that was on its way up while this ran. The account is gone by
    // now, so a failure here must not read as «not deleted».
    await removeAllPhotos(deps, caller.id).catch((e) => {
      console.error('delete-account: a late photo may be left:', e);
    });
    return DELETED;
  } catch (e) {
    console.error('delete-account failed:', e);
    return refuse(502, 'delete_failed');
  }
}
