/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The API key behind everything the Edge Functions ask Supabase for: every
// index.ts as it is deployed, and the real supabase-js over a fake network. The
// project here hands them only the two dictionaries of the new keys, without
// SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY, the legacy keys' variables.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, before, beforeEach, describe, it, mock } from "node:test";

const PROJECT = "https://project.example.test";
const PUBLIC = "sb_publishable_default";
const SECRET = "sb_secret_default";
const TOKEN = "header.payload.signature";
const SOMEONE = "11111111-1111-4111-8111-111111111111";

/** As whom each function asks. Only «server» goes past the row-level rules, so
 *  a function that gains it here can read and write everybody's data. */
const ASKS_AS: Record<string, Who[]> = {
  "ai-complete": ["caller", "server"],
  "create-client": ["caller", "server"],
  "delete-account": ["anybody", "caller", "server"],
  "delete-orphan-photos": ["server"],
  "estimate-meal": ["server"],
  "generate-nutrition-plan": ["caller"],
  "generate-program": ["caller"],
  "reset-client-password": ["caller", "server"],
  "revenuecat-webhook": ["server"],
  "sync-subscription": ["caller", "server"],
};

/** The public key alone, with the caller's token, or the secret key alone. */
type Who = "anybody" | "caller" | "server";

/** Supabase's own rule: the key opens the door, and Authorization may repeat it
 *  (supabase-js does) or carry a user's token. The secret key next to a token
 *  is ours to refuse: without the token it would act as the server. */
function whoAsks(headers: Headers): Who | null {
  const key = headers.get("apikey");
  const bearer = headers.get("Authorization")?.replace("Bearer ", "") || key;
  if (key === PUBLIC && bearer === TOKEN) return "caller";
  if (key === PUBLIC && bearer === key) return "anybody";
  return key === SECRET && bearer === key ? "server" : null;
}

/** These two answer about the caller, by their token; every other rpc is the server's. */
const CALLER_ONLY = /\/rpc\/(take_ai_quota|get_my_access)$/;
const SERVER_ONLY = /^\/auth\/v1\/admin\/|^\/storage\/|\/rpc\//;
function allowed(who: Who | null, path: string): boolean {
  if (path === "/auth/v1/token") return who === "anybody";
  if (CALLER_ONLY.test(path)) return who === "caller";
  if (SERVER_ONLY.test(path)) return who === "server";
  return who === "caller" || who === "server";
}

const USER = { id: SOMEONE, email: "ana@example.test" };
/** Enough for every function to get to its last question. */
const ANSWERS: Record<string, unknown> = {
  "/auth/v1/user": USER,
  "/auth/v1/token": { access_token: TOKEN, refresh_token: "r", token_type: "bearer", expires_in: 3600, user: USER },
  "/auth/v1/admin/users": USER,
  [`/auth/v1/admin/users/${SOMEONE}`]: USER,
  "/rest/v1/exercises": [{ name: "Sentadilla", body_part: null }],
  "/rest/v1/meal_items": [],
  "/rest/v1/rpc/take_ai_quota": true,
  "/rest/v1/rpc/take_subscription_sync": true,
  "/rest/v1/rpc/apply_subscription_snapshot": "applied",
  "/rest/v1/rpc/record_revenuecat_event": "new",
  "/rest/v1/rpc/orphan_meal_photos": [],
  "/storage/v1/object/list/meal-photos": [],
};

let askedAs: Set<Who>;
let refused: string[];

async function network(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.host === "api.revenuecat.com") return Response.json({ subscriber: {} });
  assert.equal(url.origin, PROJECT);

  const headers = new Headers(init?.headers);
  const who = whoAsks(headers);
  if (who === null || !allowed(who, url.pathname)) {
    refused.push(`${url.pathname} (${headers.get("apikey")}, ${headers.get("Authorization")})`);
    return Response.json({ message: "Invalid API key" }, { status: 401 });
  }
  askedAs.add(who);
  if (url.pathname !== "/rest/v1/profiles") return Response.json(ANSWERS[url.pathname] ?? null);
  // The caller is the coach, and the account the server looks up, a client.
  const row = { id: SOMEONE, role: who === "caller" ? "coach" : "user" };
  return Response.json(headers.get("Accept")?.includes("pgrst.object") ? row : [row]);
}

const ENV: Record<string, string | undefined> = {
  SUPABASE_URL: PROJECT,
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ other: "sb_publishable_other", default: PUBLIC }),
  ESTIMATE_MEAL_SECRET: "the database's",
  // The header that carries a user's token everywhere else.
  REVENUECAT_WEBHOOK_SECRET: `Bearer ${TOKEN}`,
  REVENUECAT_API_KEY: "sk_test",
};
const SECRET_KEYS = JSON.stringify({ other: "sb_secret_other", default: SECRET });

type Serve = (req: Request) => Promise<Response>;
const functions = new Map<string, Serve>();
/** What a function goes on doing after it has answered. */
let background: Promise<unknown>[] = [];
const realFetch = globalThis.fetch;

before(async () => {
  // What the functions write in their logs: kept out of the test report.
  mock.method(console, "error", () => {});
  mock.method(console, "warn", () => {});
  const served: Serve[] = [];
  Object.assign(globalThis, {
    fetch: network,
    Deno: { env: { get: (name: string) => ENV[name] }, serve: (handler: Serve) => void served.push(handler) },
    EdgeRuntime: { waitUntil: (work: Promise<unknown>) => void background.push(work) },
  });
  for (const entry of readdirSync("supabase/functions", { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "_shared") continue;
    // A path TypeScript can't follow: the functions use Deno's globals, which
    // the app's tsconfig lacks.
    await import(`@/supabase/functions/${entry.name}/index`);
    functions.set(entry.name, served.pop()!);
  }
});
after(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});
beforeEach(() => {
  ENV.SUPABASE_SECRET_KEYS = SECRET_KEYS;
});

/** One request that every function takes for a good one of its own. */
async function call(name: string): Promise<Response> {
  askedAs = new Set();
  refused = [];
  background = [];
  const res = await functions.get(name)!(
    new Request(`${PROJECT}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "x-estimate-secret": "the database's",
        "x-database-secret": "the database's",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...{ email: "nuevo@example.test", display_name: "Nuevo" },
        ...{ user_id: SOMEONE, client_id: SOMEONE, prompt: "p", password: "clave" },
        ...{ system: "s", user: "u" },
        ...{ id: SOMEONE, version: 1 },
        ...{ run: 1 },
        ...{ event: { id: "e", type: "TEST" } },
      }),
    }),
  );
  await Promise.all(background);
  return res;
}

describe("the API keys of the Edge Functions", () => {
  it("the new ones are enough, and each thing is asked with the right one", async () => {
    for (const name of functions.keys()) {
      await call(name);
      assert.deepEqual({ askedAs: [...askedAs].sort(), refused }, { askedAs: ASKS_AS[name], refused: [] }, name);
    }
  });

  // create-client tells the panel why it failed, and the parser's own error
  // quotes the text it could not read.
  it("without a key the function says which one is missing, never what it was handed", async () => {
    for (const handed of [undefined, "", "sb_secret_bare", "{}", '{"other":"sb_secret_other"}', "null"]) {
      ENV.SUPABASE_SECRET_KEYS = handed;
      const res = await call("create-client");
      assert.deepEqual(
        [res.status, await res.json()],
        [500, { error: 'Error: SUPABASE_SECRET_KEYS holds no key named "default"' }],
        String(handed),
      );
    }
  });
});
