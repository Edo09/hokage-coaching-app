/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The browser rules of the Edge Functions (supabase/functions/_shared/cors.ts):
// the coach's answer only the listed origins, the client's own (anyOrigin)
// answer every one, because the app also runs on the web. The module reads its
// list from Deno.env when it loads, so Deno is supplied first.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

const PANEL = "https://panel.example.test";
const APP = "https://app.example.test";
const URL = "https://project.example.test/functions/v1/x";

// Typed here, and imported through a plain string, so that TypeScript does not
// follow it: the module uses Deno's globals, which the app's tsconfig lacks.
type Handler = (req: Request) => Promise<Response>;
type Cors = {
  json(body: unknown, status?: number): Response;
  withCors(handler: Handler, options?: { anyOrigin?: boolean }): Handler;
};
const MODULE: string = "@/supabase/functions/_shared/cors";
let cors: Cors;
before(async () => {
  Object.assign(globalThis, {
    Deno: { env: { get: (name: string) => (name === "ALLOWED_ORIGINS" ? `${PANEL}/, http://localhost:5173` : undefined) } },
  });
  cors = await import(MODULE);
});

/** Calls a function wrapped with these rules; `ran` says whether it got the request. */
async function call(options: { anyOrigin?: boolean } | undefined, method: string, origin?: string) {
  let ran = false;
  const handler = async () => {
    ran = true;
    return cors.json({ ok: true });
  };
  const wrapped = options ? cors.withCors(handler, options) : cors.withCors(handler);
  const res = await wrapped(new Request(URL, { method, headers: origin ? { Origin: origin } : {} }));
  return {
    ran,
    status: res.status,
    allowed: res.headers.get("Access-Control-Allow-Origin"),
    headers: res.headers.get("Access-Control-Allow-Headers"),
  };
}

describe("withCors: the coach's functions", () => {
  it("answer the listed origins, and calls that are not from a browser", async () => {
    assert.deepEqual(pick(await call(undefined, "POST", PANEL)), { ran: true, status: 200, allowed: PANEL });
    assert.deepEqual(pick(await call(undefined, "POST")), { ran: true, status: 200, allowed: null });
  });

  it("refuse any other origin before the function runs", async () => {
    for (const method of ["POST", "OPTIONS"]) {
      assert.deepEqual(pick(await call(undefined, method, APP)), { ran: false, status: 403, allowed: null });
      assert.deepEqual(pick(await call({}, method, APP)), { ran: false, status: 403, allowed: null });
    }
  });
});

describe("withCors: the client's own functions (anyOrigin)", () => {
  it("answer every origin, the browser's question first", async () => {
    for (const origin of [APP, PANEL]) {
      const asked = await call({ anyOrigin: true }, "OPTIONS", origin);
      assert.deepEqual(pick(asked), { ran: false, status: 200, allowed: "*" });
      // What supabase-js sends: one missing name and the browser blocks the call.
      for (const name of ["authorization", "x-client-info", "apikey", "content-type"]) {
        assert.ok(asked.headers?.includes(name), name);
      }
      assert.deepEqual(pick(await call({ anyOrigin: true }, "POST", origin)), { ran: true, status: 200, allowed: "*" });
    }
  });

  it("still take only POST", async () => {
    assert.deepEqual(pick(await call({ anyOrigin: true }, "GET", APP)), { ran: false, status: 405, allowed: "*" });
  });
});

function pick(r: { ran: boolean; status: number; allowed: string | null }) {
  return { ran: r.ran, status: r.status, allowed: r.allowed };
}
