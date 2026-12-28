/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The delete-account Edge Function as it is deployed: its index.ts and the real
// supabase-js over a fake network, so what is pinned here is how Supabase's own
// answers are read and with which key each thing is asked. The order and the
// rules are in delete-account-function.test.ts.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";

const ANA = "11111111-1111-4111-8111-111111111111";
const BEA = "22222222-2222-4222-8222-222222222222";
const PROJECT = "https://project.example.test";

/** What Auth thinks of the token: its session goes on, was ended (the coach
 *  reset the password), belongs to a deleted account, or it made no sense. */
type Token = "live" | "ended" | "deleted" | "forged" | "auth is down";
let world: {
  token: Token;
  /** The email Auth gives for Ana's account. */
  email: string;
  role: string | "unreadable";
  tooMany: boolean;
  photosStay: boolean;
  photos: string[];
  accounts: Map<string, string>;
  /** Every request that changes something or proves who asks, and its key. */
  did: string[];
};

const PASSWORDS: Record<string, string> = { "ana@example.test": "clave", "bea@example.test": "otra" };
const token = (sub: string) =>
  `e30.${Buffer.from(JSON.stringify({ sub, user_metadata: { display_name: "Ñandú" } })).toString("base64url")}.sig`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "x-supabase-api-version": "2024-01-01" },
  });
const refuse = (status: number, code: string) => json(status, { code, message: code });

async function network(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const path = url.pathname;
  const method = init?.method ?? "GET";
  const headers = new Headers(init?.headers);
  const bearer = (headers.get("Authorization") ?? "").replace("Bearer ", "");
  const key = bearer === "secret" || bearer === "public" ? bearer : "caller";
  const body = init?.body == null ? null : JSON.parse(String(init.body));

  if (path === "/auth/v1/user") {
    if (world.token === "auth is down") return refuse(500, "unexpected_failure");
    if (world.token === "forged") return refuse(403, "bad_jwt");
    if (world.token === "deleted") return refuse(403, "user_not_found");
    if (world.token === "ended") return refuse(403, "session_not_found");
    return json(200, { id: ANA, email: world.email });
  }
  if (path === "/auth/v1/token") {
    world.did.push(`password of ${body.email} (${key})`);
    if (world.tooMany) return refuse(429, "over_request_rate_limit");
    if (PASSWORDS[body.email] !== body.password) return refuse(400, "invalid_credentials");
    const id = body.email.startsWith("ana") ? ANA : BEA;
    return json(200, { access_token: token(id), refresh_token: "r", token_type: "bearer", expires_in: 3600, user: { id, email: body.email } });
  }
  if (path.startsWith("/auth/v1/admin/users/")) {
    const id = path.split("/").at(-1)!;
    if (method === "GET") {
      world.did.push(`read ${id === ANA ? "ana" : id} (${key})`);
      return world.accounts.has(id) ? json(200, { id, email: world.accounts.get(id) }) : refuse(404, "user_not_found");
    }
    world.did.push(`delete ${id === ANA ? "ana" : id} (${key})`);
    return world.accounts.delete(id) ? json(200, {}) : refuse(404, "user_not_found");
  }
  if (path === "/rest/v1/profiles") {
    if (world.role === "unreadable") return json(403, { code: "42501", message: "permission denied for table profiles" });
    return json(200, [{ role: world.role }]);
  }
  if (path === "/storage/v1/object/list/meal-photos") {
    return json(200, world.photos.filter((p) => p.startsWith(`${body.prefix}/`)).map((p) => ({ id: p, name: p.split("/")[1] })));
  }
  if (path === "/storage/v1/object/meal-photos" && method === "DELETE") {
    world.did.push(`remove ${body.prefixes.length} (${key})`);
    if (world.photosStay) return json(500, { statusCode: "500", error: "Internal", message: "storage is down" });
    world.photos = world.photos.filter((p) => !body.prefixes.includes(p));
    return json(200, []);
  }
  throw new Error(`nobody answers ${method} ${path}`);
}

// Typed here, and imported through a plain string, so that TypeScript does not
// follow it: the function uses Deno's globals, which the app's tsconfig lacks.
let serve: (req: Request) => Promise<Response>;
const MODULE: string = "@/supabase/functions/delete-account/index";
const ENV: Record<string, string> = {
  SUPABASE_URL: PROJECT,
  SUPABASE_PUBLISHABLE_KEYS: '{"default":"public"}',
  SUPABASE_SECRET_KEYS: '{"default":"secret"}',
};
const realFetch = globalThis.fetch;
before(async () => {
  // What the function writes in its log: kept out of the test report.
  mock.method(console, "error", () => {});
  Object.assign(globalThis, {
    fetch: network,
    Deno: { env: { get: (name: string) => ENV[name] }, serve: (handler: typeof serve) => void (serve = handler) },
  });
  await import(MODULE);
});
after(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});
beforeEach(() => {
  world = {
    token: "live",
    email: "ana@example.test",
    role: "user",
    tooMany: false,
    photosStay: false,
    photos: [`${ANA}/a.jpg`, `${ANA}/b.jpg`, `${BEA}/c.jpg`],
    accounts: new Map([[ANA, "ana@example.test"], [BEA, "bea@example.test"]]),
    did: [],
  };
});

/** Ana's phone asks for her account to be deleted. */
async function ask(password: string) {
  const res = await serve(
    new Request(`${PROJECT}/functions/v1/delete-account`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token(ANA)}`, "Content-Type": "application/json", Origin: "https://app.example.test" },
      body: JSON.stringify({ password }),
    }),
  );
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  return { status: res.status, ...(await res.json()) };
}

const DELETED = { status: 200, deleted: true };
const untouched = () => {
  assert.deepEqual([...world.accounts.keys()], [ANA, BEA]);
  assert.equal(world.photos.length, 3);
};
const anaIsGone = () => {
  assert.deepEqual([...world.accounts.keys()], [BEA]);
  assert.deepEqual(world.photos, [`${BEA}/c.jpg`]);
};

describe("the delete-account function, wired to Supabase", () => {
  it("deletes the account of the token, and only that one", async () => {
    assert.deepEqual(await ask("clave"), DELETED);
    anaIsGone();
    assert.deepEqual(world.did, ["password of ana@example.test (public)", "remove 2 (secret)", "delete ana (secret)"]);
  });

  it("takes another client's password for a wrong one", async () => {
    for (const password of ["otra", "clave ", "Clave"]) {
      assert.deepEqual(await ask(password), { status: 403, error: "wrong_password" }, password);
    }
    // Right for the email, which by now opens somebody else's account.
    world.email = "bea@example.test";
    assert.deepEqual(await ask("otra"), { status: 403, error: "wrong_password" });
    untouched();
  });

  // The coach's reset ends every session of the client, and the token on the
  // phone goes on for up to an hour: that is when they come back to the sheet,
  // with the password the coach just gave them.
  it("deletes it too when the password was just reset and the session ended with it", async () => {
    world.token = "ended";
    assert.deepEqual(await ask("la vieja"), { status: 403, error: "wrong_password" });
    untouched();
    assert.deepEqual(await ask("clave"), DELETED);
    anaIsGone();
    assert.ok(world.did.includes("read ana (secret)"));
  });

  it("says deleted for an account that is already gone, and asks for nothing else", async () => {
    world.token = "deleted";
    assert.deepEqual(await ask("clave"), DELETED);
    assert.deepEqual(world.did, []);
    // Gone between the two questions about an ended session.
    world.token = "ended";
    world.accounts.delete(ANA);
    assert.deepEqual(await ask("clave"), DELETED);
  });

  it("refuses a token Auth does not vouch for", async () => {
    world.token = "forged";
    assert.deepEqual(await ask("clave"), { status: 401, error: "unauthenticated" });
    assert.deepEqual(world.did, []);
    untouched();
  });

  it("refuses the coach, and everybody while the role can't be read", async () => {
    world.role = "coach";
    assert.deepEqual(await ask("clave"), { status: 403, error: "coach_account" });
    world.token = "ended";
    assert.deepEqual(await ask("clave"), { status: 403, error: "coach_account" });
    world.role = "unreadable";
    assert.deepEqual(await ask("clave"), { status: 502, error: "delete_failed" });
    untouched();
  });

  it("deletes nothing when Supabase can't answer", async () => {
    world.token = "auth is down";
    assert.deepEqual(await ask("clave"), { status: 502, error: "delete_failed" });
    world.token = "live";
    world.tooMany = true;
    assert.deepEqual(await ask("clave"), { status: 429, error: "too_many_attempts" });
    world.tooMany = false;
    world.photosStay = true;
    assert.deepEqual(await ask("clave"), { status: 502, error: "delete_failed" });
    untouched();
  });

  it("is fine when another request deleted the account first", async () => {
    world.accounts.delete(ANA);
    assert.deepEqual(await ask("clave"), DELETED);
    assert.equal(world.did.at(-1), "delete ana (secret)");
  });
});
