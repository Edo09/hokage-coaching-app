/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// Covers the logic behind the delete-account Edge Function with Supabase faked:
// who may delete what, in which order, and that «deleted» is never said while a
// photo is left. The module imports nothing, so Deno and this runner both load it.
import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";

import {
  handleDeleteAccount,
  PAGE,
  type DeleteAccountDeps,
} from "@/supabase/functions/_shared/delete-account";

const ANA = "11111111-1111-4111-8111-111111111111";
const PASSWORD = "clave-de-ana";

// What the function writes in its log when something fails: kept here, out of
// the test report, and read at the end.
const log: string[] = [];
before(() => {
  mock.method(console, "error", (...args: unknown[]) => {
    log.push(args.map(String).join(" "));
  });
});
after(() => mock.restoreAll());

type World = {
  caller?: Awaited<ReturnType<DeleteAccountDeps["caller"]>>;
  role?: string | null | Error;
  password?: "right" | "wrong" | "too_many" | Error;
  photos?: number;
  /** A photo Storage says it removed, and still lists. */
  stuck?: boolean;
  /** Ends uploading just after the first look found the folder empty. */
  late?: boolean;
  removeFails?: "always" | "after_delete";
  deleteFails?: boolean;
};

/** One client's account in memory. `did` is what the function did, in order. */
function world(w: World = {}) {
  const did: string[] = [];
  const checked: string[] = [];
  let photos = Array.from({ length: w.photos ?? 2 }, (_, i) => `${ANA}/${String(i).padStart(4, "0")}.jpg`);
  let account = true;
  const deps: DeleteAccountDeps = {
    caller: async () => (w.caller === undefined ? { id: ANA, email: "ana@example.test" } : w.caller),
    role: async (id) => {
      assert.equal(id, ANA);
      if (w.role instanceof Error) throw w.role;
      return w.role === undefined ? "user" : w.role;
    },
    checkPassword: async (caller, password) => {
      did.push("password");
      checked.push(`${caller.id} ${caller.email} ${password}`);
      if (w.password instanceof Error) throw w.password;
      return w.password ?? (password === PASSWORD ? "right" : "wrong");
    },
    listPhotos: async (id) => {
      assert.equal(id, ANA);
      did.push("list");
      return photos.slice(0, PAGE);
    },
    removePhotos: async (paths) => {
      did.push(`remove ${paths.length}`);
      if (w.removeFails === "always" || (w.removeFails === "after_delete" && !account)) {
        throw new Error("storage is having a bad day");
      }
      photos = photos.filter((p) => !paths.includes(p) || (w.stuck && p.endsWith("/0000.jpg")));
    },
    deleteUser: async (id) => {
      assert.equal(id, ANA);
      did.push("delete");
      if (w.deleteFails) throw new Error("auth is having a bad day");
      account = false;
      if (w.late || w.removeFails === "after_delete") photos.push(`${ANA}/late.jpg`);
    },
  };
  return {
    did,
    checked,
    photos: () => photos,
    account: () => account,
    ask: (body: unknown = { password: PASSWORD }) => handleDeleteAccount(deps, body),
  };
}

const FAILED = { status: 502, body: { error: "delete_failed" } };

describe("delete-account: a client deletes their own account", () => {
  it("checks the password, removes the photos, deletes the account and looks once more", async () => {
    const w = world({ photos: 2 });
    assert.deepEqual(await w.ask(), { status: 200, body: { deleted: true } });
    assert.deepEqual(w.did, ["password", "list", "remove 2", "list", "delete", "list"]);
    assert.deepEqual(w.checked, [`${ANA} ana@example.test ${PASSWORD}`]);
    assert.deepEqual(w.photos(), []);
    assert.equal(w.account(), false);
  });

  it("works for a client without photos, or without a profile", async () => {
    for (const w of [world({ photos: 0 }), world({ photos: 0, role: null })]) {
      assert.equal((await w.ask()).status, 200);
      assert.deepEqual(w.did, ["password", "list", "delete", "list"]);
    }
  });

  it("removes page after page until none is left", async () => {
    const w = world({ photos: 2 * PAGE + 30 });
    assert.equal((await w.ask()).status, 200);
    assert.deepEqual(
      w.did.filter((d) => d.startsWith("remove")),
      [`remove ${PAGE}`, `remove ${PAGE}`, "remove 30"],
    );
    assert.deepEqual(w.photos(), []);
  });

  it("removes a photo that finished uploading in the meantime", async () => {
    const w = world({ photos: 1, late: true });
    assert.equal((await w.ask()).status, 200);
    assert.deepEqual(w.did, ["password", "list", "remove 1", "list", "delete", "list", "remove 1", "list"]);
    assert.deepEqual(w.photos(), []);
  });

  it("says deleted when only that last look fails: the account is gone", async () => {
    const w = world({ photos: 0, removeFails: "after_delete" });
    assert.deepEqual(await w.ask(), { status: 200, body: { deleted: true } });
    assert.equal(w.account(), false);
  });

  it("says deleted to a second try whose first answer was lost", async () => {
    const w = world({ caller: "gone" });
    assert.deepEqual(await w.ask(), { status: 200, body: { deleted: true } });
    assert.deepEqual(w.did, []);
  });
});

describe("delete-account: who and what it refuses, touching nothing", () => {
  it("nobody signed in", async () => {
    const w = world({ caller: null });
    assert.deepEqual(await w.ask(), { status: 401, body: { error: "unauthenticated" } });
    assert.deepEqual(w.did, []);
  });

  it("the coach, before looking at the password", async () => {
    const w = world({ role: "coach" });
    assert.deepEqual(await w.ask(), { status: 403, body: { error: "coach_account" } });
    assert.deepEqual(w.did, []);
  });

  it("everyone while the role cannot be read: it might be the coach", async () => {
    const w = world({ role: new Error("the database is away") });
    assert.deepEqual(await w.ask(), FAILED);
    assert.deepEqual(w.did, []);
  });

  it("a request without a password", async () => {
    for (const body of [null, undefined, "x", {}, { password: "" }, { password: 12345678 }, { password: null }]) {
      const w = world();
      assert.deepEqual(await w.ask(body === undefined ? null : body), { status: 400, body: { error: "invalid_request" } });
      assert.deepEqual(w.did, []);
    }
  });

  it("a wrong password, or too many of them", async () => {
    const wrong = world();
    assert.deepEqual(await wrong.ask({ password: "otra" }), { status: 403, body: { error: "wrong_password" } });
    assert.deepEqual(wrong.did, ["password"]);
    const many = world({ password: "too_many" });
    assert.deepEqual(await many.ask(), { status: 429, body: { error: "too_many_attempts" } });
    assert.deepEqual(many.did, ["password"]);
    assert.equal(wrong.account() && many.account(), true);
  });

  it("the password goes as it was typed, spaces and all", async () => {
    const w = world();
    await w.ask({ password: "  con espacios " });
    assert.deepEqual(w.checked, [`${ANA} ana@example.test   con espacios `]);
  });

  it("when Auth cannot say whether the password is right", async () => {
    const w = world({ password: new Error("auth is away") });
    assert.deepEqual(await w.ask(), FAILED);
    assert.deepEqual(w.did, ["password"]);
  });
});

describe("delete-account: it never says deleted while something is left", () => {
  it("stops before the account when Storage refuses", async () => {
    const w = world({ removeFails: "always" });
    assert.deepEqual(await w.ask(), FAILED);
    assert.deepEqual(w.did, ["password", "list", "remove 2"]);
    assert.equal(w.account(), true);
  });

  it("stops, instead of asking for ever, when a photo stays", async () => {
    const w = world({ photos: 2, stuck: true });
    assert.deepEqual(await w.ask(), FAILED);
    assert.deepEqual(w.did, ["password", "list", "remove 2", "list"]);
    assert.equal(w.account(), true);
  });

  it("says so when the account itself could not be deleted", async () => {
    const w = world({ deleteFails: true });
    assert.deepEqual(await w.ask(), FAILED);
    assert.equal(w.account(), true);
  });

  it("writes why in the log, and never the password", async () => {
    log.length = 0;
    await world({ deleteFails: true }).ask();
    await world({ password: new Error("auth is away") }).ask();
    await world({ photos: 0, removeFails: "after_delete" }).ask();
    assert.equal(log.length, 3);
    assert.match(log[0], /auth is having a bad day/);
    assert.match(log[1], /auth is away/);
    assert.match(log[2], /storage is having a bad day/);
    assert.ok(log.every((line) => !line.includes(PASSWORD)));
  });
});
