/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from "@supabase/supabase-js";

import {
  closeIfDeleted,
  DELETE_TIMEOUT_MS,
  deleteAccount,
  isAccountKey,
  type DeleteInvoke,
} from "@/src/lib/delete-account";

/** What supabase-js hands back when the function answers `status` with `body`. */
const refuses =
  (status: number, body: unknown): DeleteInvoke =>
  async () => ({
    data: null,
    error: new FunctionsHttpError(
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
    ),
  });

describe("deleteAccount", () => {
  it("is deleted only when the server says so", async () => {
    assert.equal(await deleteAccount(async () => ({ data: { deleted: true }, error: null })), "deleted");
    for (const data of [null, {}, "ok", { deleted: false }, { deleted: "true" }]) {
      assert.equal(await deleteAccount(async () => ({ data, error: null })), "failed");
    }
  });

  it("tells a wrong password and too many tries from the rest", async () => {
    assert.equal(await deleteAccount(refuses(403, { error: "wrong_password" })), "wrong_password");
    assert.equal(await deleteAccount(refuses(429, { error: "too_many_attempts" })), "too_many_attempts");
    // The gateway's own limit, without the function's word for it.
    assert.equal(await deleteAccount(refuses(429, "slow down")), "too_many_attempts");
  });

  it("is failed for every other answer", async () => {
    for (const [status, body] of [
      [401, { code: 401, message: "Invalid JWT" }],
      [401, { error: "unauthenticated" }],
      [403, { error: "coach_account" }],
      [400, { error: "invalid_request" }],
      [404, { code: "NOT_FOUND", message: "Requested function was not found" }],
      [502, { error: "delete_failed" }],
      [503, "<html>not JSON</html>"],
      [500, "null"],
    ] as [number, unknown][]) {
      assert.equal(await deleteAccount(refuses(status, body)), "failed", `${status}`);
    }
    assert.equal(
      await deleteAccount(async () => ({ data: null, error: new FunctionsRelayError({}) })),
      "failed",
    );
    assert.equal(
      await deleteAccount(async () => {
        throw new Error("boom");
      }),
      "failed",
    );
  });

  it("is offline when the request never got there", async () => {
    assert.equal(
      await deleteAccount(async () => ({
        data: null,
        error: new FunctionsFetchError(new TypeError("Network request failed")),
      })),
      "offline",
    );
  });

  it("gives up on a request that never answers, and aborts it", async () => {
    let signal: AbortSignal | undefined;
    const started = Date.now();
    const result = await deleteAccount(
      (s) => {
        signal = s;
        return new Promise(() => {});
      },
      { timeoutMs: 30 },
    );
    assert.equal(result, "failed");
    assert.equal(signal?.aborted, true);
    assert.ok(Date.now() - started < 1000);
    // Long enough for an account with hundreds of photos.
    assert.equal(DELETE_TIMEOUT_MS, 60_000);
  });

  it("asks only once the phone is ready", async () => {
    const did: string[] = [];
    let ready = () => {};
    const result = deleteAccount(
      async () => {
        did.push("ask");
        return { data: { deleted: true }, error: null };
      },
      { ready: new Promise<void>((resolve) => (ready = resolve)).then(() => void did.push("ready")) },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(did, []);
    ready();
    assert.equal(await result, "deleted");
    assert.deepEqual(did, ["ready", "ask"]);
  });

  it("never asks after it said it failed", async () => {
    let asked = false;
    let ready = () => {};
    const result = await deleteAccount(
      async () => {
        asked = true;
        return { data: { deleted: true }, error: null };
      },
      { ready: new Promise<void>((resolve) => (ready = resolve)), timeoutMs: 20 },
    );
    assert.equal(result, "failed");
    ready();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(asked, false);
  });
});

describe("isAccountKey: what sign-out leaves on the phone and a deleted account must not", () => {
  const ANA = "11111111-1111-4111-8111-111111111111";
  const BEA = "22222222-2222-4222-8222-222222222222";

  it("is what the phone keeps for the account, and the ticks of any plan", () => {
    for (const key of [`hokage-onboarded-${ANA}`, `day_override_v1:${ANA}`, `exercise_session_v1:${ANA}`, "hokage-shopping-a-plan"]) {
      assert.equal(isAccountKey(key, ANA), true, key);
    }
  });

  it("is not what it keeps for another client of the same phone", () => {
    for (const key of [`hokage-onboarded-${BEA}`, `day_override_v1:${BEA}`, `exercise_session_v1:${BEA}`]) {
      assert.equal(isAccountKey(key, ANA), false, key);
    }
  });

  it("is not the phone's own settings, nor what sign-out already clears", () => {
    for (const key of [
      "app_theme",
      "app_language",
      "app_weight_unit",
      "app_rest_alert_mode",
      "app_reminder_prefs",
      "app_sound_choice",
      "app_muscle_map_view",
      "push_token",
      "hokage-outbox-v1",
      "hokage-rq-cache-v1",
      "hokage-photo-queue-v1",
    ]) {
      assert.equal(isAccountKey(key, ANA), false, key);
    }
  });
});

describe("closeIfDeleted", () => {
  /** Asks with Auth answering `error`; `did` is what happened on the phone. */
  async function ask(error: unknown, forget: () => Promise<void> = async () => {}, kept: unknown = null) {
    const did: string[] = [];
    const over = await closeIfDeleted(
      {
        getUser: async () => ({ error }),
        signOut: async ({ scope }) => {
          did.push(`sign out ${scope}`);
          return { error: kept };
        },
      },
      async () => {
        did.push("forget");
        await forget();
      },
    );
    return { over, did };
  }

  const gone = new AuthApiError("User from sub claim in JWT does not exist", 403, "user_not_found");

  it("closes the session of a deleted account, only on this phone, and forgets the rest", async () => {
    assert.deepEqual(await ask(gone), { over: true, did: ["sign out local", "forget"] });
  });

  it("is over all the same when something can't be forgotten", async () => {
    const answer = await ask(gone, async () => {
      throw new Error("storage");
    });
    assert.equal(answer.over, true);
  });

  it("is not over while the session could not be closed", async () => {
    const answer = await ask(gone, undefined, new AuthRetryableFetchError("Failed to fetch", 0));
    assert.deepEqual(answer, { over: false, did: ["sign out local"] });
  });

  it("has nothing left to do without a session", async () => {
    assert.deepEqual(await ask(new AuthSessionMissingError()), { over: true, did: [] });
  });

  it("leaves everybody else signed in, also when Auth can't say", async () => {
    for (const error of [
      null,
      new AuthRetryableFetchError("Failed to fetch", 0),
      new AuthApiError("Database error", 500, "unexpected_failure"),
      new AuthApiError("invalid JWT", 403, "bad_jwt"),
      new AuthApiError("Request rate limit reached", 429, "over_request_rate_limit"),
      new Error("user_not_found"),
    ]) {
      assert.deepEqual(await ask(error), { over: false, did: [] }, String(error));
    }
  });
});
