/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// Which websites each Edge Function answers, asked to every index.ts as it is
// deployed. The ones clients call answer any site, because their app also runs
// on the web, at an address ALLOWED_ORIGINS does not hold; the coach's answer
// only the panel, and the rest no site at all. The rule itself is in
// cors.test.ts.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, before, describe, it } from "node:test";

const PANEL = "https://panel.example.test";
const APP = "https://app.example.test";
const PROJECT = "https://project.example.test";

/** Before adding one, read in cors.ts what `anyOrigin` asks of it. */
const CLIENTS = ["ai-complete", "delete-account", "sync-subscription"];
const COACH = ["create-client", "generate-nutrition-plan", "generate-program", "reset-client-password"];

const ENV: Record<string, string> = {
  ALLOWED_ORIGINS: PANEL,
  SUPABASE_URL: PROJECT,
  SUPABASE_PUBLISHABLE_KEYS: '{"default":"public"}',
  SUPABASE_SECRET_KEYS: '{"default":"secret"}',
};

type Serve = (req: Request) => Promise<Response>;
const functions = new Map<string, Serve>();
/** What the functions asked Supabase for. */
let asked: string[] = [];
const realFetch = globalThis.fetch;

before(async () => {
  const served: Serve[] = [];
  Object.assign(globalThis, {
    // Supabase, which vouches for nobody's token here.
    fetch: async (input: string | URL | Request) => {
      asked.push(new URL(String(input instanceof Request ? input.url : input)).pathname);
      return Response.json({ message: "invalid JWT" }, { status: 403 });
    },
    Deno: { env: { get: (name: string) => ENV[name] }, serve: (handler: Serve) => void served.push(handler) },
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
});

const call = (name: string, init: RequestInit) =>
  functions.get(name)!(new Request(`${PROJECT}/functions/v1/${name}`, init));

/** The functions a page of `origin` can call: the browser asks each one first. */
async function openTo(origin: string): Promise<string[]> {
  const open: string[] = [];
  for (const name of functions.keys()) {
    const res = await call(name, { method: "OPTIONS", headers: { Origin: origin } });
    const allowed = res.headers.get("Access-Control-Allow-Origin");
    if (res.ok && (allowed === "*" || allowed === origin)) open.push(name);
  }
  return open.sort();
}

describe("the websites the Edge Functions answer", () => {
  it("any site, the clients' app on the web among them: only the functions clients call", async () => {
    assert.deepEqual(await openTo(APP), CLIENTS);
  });

  it("the coach's panel: the coach's functions too", async () => {
    assert.deepEqual(await openTo(PANEL), [...CLIENTS, ...COACH].sort());
  });

  // Why they can answer any site: whose account it is comes from the token, and
  // another site has none to send.
  it("those open to any site do nothing for a token Auth does not vouch for", async () => {
    for (const name of CLIENTS) {
      asked = [];
      const res = await call(name, {
        method: "POST",
        headers: { Origin: APP, Authorization: "Bearer forged", "Content-Type": "application/json" },
        body: JSON.stringify({ system: "s", user: "u", password: "p" }),
      });
      assert.deepEqual([res.status, await res.json()], [401, { error: "unauthenticated" }], name);
      assert.deepEqual(asked, ["/auth/v1/user"], name);
    }
  });
});
