// The logic behind the delete-orphan-photos Edge Function: who may start a
// cleanup, and the loop that removes from Storage the meal photos that belong
// to nobody any more. The database and Storage are passed in, so
// src/utils/orphan-photos.test.ts runs it with fakes; the function's index.ts
// only wires the real ones. It imports only its sibling modules, so Deno and
// `npm test` both load it.
//
// Which photos go is the database's decision alone (orphan_meal_photos(),
// migration 20261228190000_delete_removed_meal_photos.sql). A request never names a
// photo or an account, so a leaked secret can only start a cleanup that was
// due anyway.

import { failureText } from './meal-estimate.ts';
import { sameSecret } from './secret.ts';

/** Photos removed per request to Storage, which takes at most 1000. */
export const PAGE = 100;

export type OrphanPhotoDeps = {
  /** orphan_meal_photos: the photos that belong to nobody any more, at most `limit`. */
  list(limit: number): Promise<string[]>;
  /** Removes these files from the bucket. Throws when Storage refuses. */
  remove(paths: string[]): Promise<void>;
  /** finish_orphan_photo_run, which also counts what is left. */
  finish(run: number, error: string | null): Promise<void>;
};

/**
 * One cleanup: asks the database which photos are left over, removes them,
 * and asks again until it names none that was not already asked for. Storage's
 * word is never enough: a photo it says is gone but the database still lists
 * is not asked for twice, and finish() counts it. A failure ends the run; the
 * next day's starts over with what is left.
 */
export async function deleteOrphanPhotos(deps: OrphanPhotoDeps, run: number): Promise<void> {
  let error: string | null = null;
  try {
    const asked = new Set<string>();
    for (;;) {
      const photos = (await deps.list(PAGE)).filter((path) => !asked.has(path));
      if (photos.length === 0) break;
      for (const path of photos) asked.add(path);
      await deps.remove(photos);
    }
  } catch (e) {
    error = failureText(e);
  }
  await deps.finish(run, error);
}

/** The run the database is asking for, or the answer to anyone else. */
export async function readRequest(
  req: Request,
  secret: string | undefined,
): Promise<{ run: number } | { status: number; error: string }> {
  if (req.method !== 'POST') return { status: 405, error: 'method not allowed' };
  if (!secret) return { status: 503, error: 'not configured' };
  if (!sameSecret(req.headers.get('x-database-secret') ?? '', secret)) return { status: 401, error: 'unauthorized' };

  const body: { run?: unknown } | null = await req.json().catch(() => null);
  const run = body?.run;
  if (typeof run !== 'number' || !Number.isSafeInteger(run)) return { status: 400, error: 'invalid request' };
  return { run };
}
