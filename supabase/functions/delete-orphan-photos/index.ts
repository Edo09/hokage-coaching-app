// delete-orphan-photos: removes from Storage the meal photos that belong to
// nobody any more. Those of accounts that no longer exist: deleting one takes
// its rows with it but not its files, and the privacy page promises both are
// gone within 30 days. And those that a client took off a meal.
//
// Only the database calls it (pg_net), once a day and only while such photos
// exist: the pg_cron job in migration 20261223180000_delete_orphan_photos.sql.
// Which ones: 20261228190000_delete_removed_meal_photos.sql.
// The body is { run }, the row of orphan_photo_runs where the result is noted.
// It answers 202 at once and works in the background, as estimate-meal does:
// pg_net stops waiting after a few seconds.
//
// Deployed with --no-verify-jwt, since the database carries no user JWT. The
// way in is the secret the database already shares with estimate-meal (the
// function secret ESTIMATE_MEAL_SECRET, estimate_meal_secret in Vault), so
// there is nothing new to set (docs/ADMIN_WEB_DB_CONNECTION.md §6.8).

import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { adminClient } from '../_shared/coach.ts';
import { json } from '../_shared/cors.ts';
import { deleteOrphanPhotos, type OrphanPhotoDeps, readRequest } from '../_shared/orphan-photos.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

function photoDeps(admin: SupabaseClient): OrphanPhotoDeps {
  return {
    list: async (limit) => {
      const { data, error } = await admin.rpc('orphan_meal_photos', { p_limit: limit });
      if (error) throw error;
      return data as string[];
    },
    remove: async (paths) => {
      const { error } = await admin.storage.from('meal-photos').remove(paths);
      if (error) throw error;
    },
    finish: async (run, reason) => {
      const { error } = await admin.rpc('finish_orphan_photo_run', { p_run: run, p_error: reason });
      if (error) throw error;
    },
  };
}

Deno.serve(async (req) => {
  const asked = await readRequest(req, Deno.env.get('ESTIMATE_MEAL_SECRET'));
  if ('error' in asked) return json({ error: asked.error }, asked.status);

  EdgeRuntime.waitUntil(
    deleteOrphanPhotos(photoDeps(adminClient()), asked.run).catch((e) => console.error('delete-orphan-photos failed:', e)),
  );
  return json({ accepted: true }, 202);
});
