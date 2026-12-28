/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// Covers the logic behind the delete-orphan-photos Edge Function, with the
// database and Storage faked: who may start a cleanup, which files go, and what
// is noted when something fails. Which photos are left over is the database's
// rule: supabase/scripts/smoke_delete_orphan_photos.sql and
// smoke_removed_meal_photos.sql cover it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteOrphanPhotos, PAGE, readRequest } from "@/supabase/functions/_shared/orphan-photos";

const GONE = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";

const photosOf = (owner: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${owner}/${String(i).padStart(4, "0")}.jpg`);

/** A bucket where only CLIENT still has an account, and what was asked of it. */
function world(files: string[], opts: { storage?: "down" | "keeps the file"; database?: "down" } = {}) {
  const bucket = new Set(files);
  const requests: string[][] = [];
  const ended: { run: number; error: string | null }[] = [];
  const deps = {
    list: async (limit: number) => {
      if (opts.database === "down") throw { code: "57014", message: "statement timeout" };
      return [...bucket].filter((path) => !path.startsWith(`${CLIENT}/`)).sort().slice(0, limit);
    },
    remove: async (paths: string[]) => {
      requests.push(paths);
      if (opts.storage === "down") throw new Error("Storage is down");
      if (opts.storage !== "keeps the file") for (const path of paths) bucket.delete(path);
    },
    finish: async (run: number, error: string | null) => {
      ended.push({ run, error });
    },
  };
  return { bucket, requests, ended, deps };
}

describe("deleteOrphanPhotos", () => {
  it("removes every photo of a deleted account and none of a client's", async () => {
    const w = world([...photosOf(GONE, 3), ...photosOf(CLIENT, 2)]);
    await deleteOrphanPhotos(w.deps, 7);
    assert.deepEqual([...w.bucket], photosOf(CLIENT, 2));
    assert.deepEqual(w.ended, [{ run: 7, error: null }]);
  });

  it("goes page by page until none is left", async () => {
    const w = world([...photosOf(GONE, 2 * PAGE + 1), ...photosOf(CLIENT, 2)]);
    await deleteOrphanPhotos(w.deps, 7);
    assert.deepEqual([...w.bucket], photosOf(CLIENT, 2));
    assert.deepEqual(w.requests.map((paths) => paths.length), [PAGE, PAGE, 1]);
  });

  it("asks nothing of Storage when there is nothing to remove", async () => {
    const w = world(photosOf(CLIENT, 2));
    await deleteOrphanPhotos(w.deps, 7);
    assert.deepEqual(w.requests, []);
    assert.deepEqual(w.ended, [{ run: 7, error: null }]);
  });

  it("stops at a failure of Storage and notes why", async () => {
    const w = world(photosOf(GONE, PAGE + 1), { storage: "down" });
    await deleteOrphanPhotos(w.deps, 7);
    assert.equal(w.requests.length, 1);
    assert.deepEqual(w.ended, [{ run: 7, error: "Storage is down" }]);
  });

  it("asks once for a photo that Storage says is gone and is not", async () => {
    const w = world(photosOf(GONE, 3), { storage: "keeps the file" });
    await deleteOrphanPhotos(w.deps, 7);
    assert.equal(w.requests.length, 1);
    assert.equal(w.ended.length, 1);
  });

  it("removes nothing when the database can't say which photos", async () => {
    const w = world(photosOf(GONE, 3), { database: "down" });
    await deleteOrphanPhotos(w.deps, 7);
    assert.deepEqual(w.requests, []);
    assert.deepEqual(w.ended, [{ run: 7, error: "57014: statement timeout" }]);
  });
});

describe("readRequest", () => {
  const SECRET = "s3cret-value";
  const call = ({ secret = SECRET, body = '{"run":7}' }: { secret?: string | null; body?: string } = {}) =>
    new Request("http://localhost/", {
      method: "POST",
      headers: secret == null ? {} : { "x-database-secret": secret },
      body,
    });

  it("takes the run from the database's call", async () => {
    assert.deepEqual(await readRequest(call(), SECRET), { run: 7 });
  });

  it("refuses a call without the secret, and does not read what it sent", async () => {
    for (const secret of [null, "", "s3cret", "s3cret-valuf"]) {
      const req = call({ secret });
      assert.deepEqual(await readRequest(req, SECRET), { status: 401, error: "unauthorized" });
      assert.equal(req.bodyUsed, false);
    }
  });

  it("refuses every call until the secret is set", async () => {
    for (const secret of [null, "", SECRET]) {
      assert.deepEqual(await readRequest(call({ secret }), undefined), { status: 503, error: "not configured" });
      assert.deepEqual(await readRequest(call({ secret }), ""), { status: 503, error: "not configured" });
    }
  });

  it("refuses anything but a POST", async () => {
    const req = new Request("http://localhost/", { headers: { "x-database-secret": SECRET } });
    assert.deepEqual(await readRequest(req, SECRET), { status: 405, error: "method not allowed" });
  });

  it("refuses a body that names no run", async () => {
    for (const body of ["", "nope", "null", "7", "[]", "{}", '{"run":"7"}', '{"run":1.5}']) {
      assert.deepEqual(await readRequest(call({ body }), SECRET), { status: 400, error: "invalid request" }, body);
    }
  });
});
