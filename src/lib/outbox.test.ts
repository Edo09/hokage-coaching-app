/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The real outbox and supabase-js over a fake network: what gets to the server
// of a meal that the client undoes before it was sent.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { onlineManager } from "@tanstack/react-query";

const ANA = "11111111-1111-4111-8111-111111111111";
const PHOTO = `${ANA}/lunch.jpg`;

/** What reached the server, in order, with the photo of a registration. */
let sent: string[] = [];

let outbox: typeof import("@/src/lib/outbox");
const realFetch = globalThis.fetch;
before(async () => {
  globalThis.fetch = (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const row = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    sent.push([init?.method, pathname.split("/").at(-1), row.photo_path].filter(Boolean).join(" "));
    return Promise.resolve(new Response(null, { status: 201 }));
  };
  // Read when the module loads, so before importing it.
  process.env.EXPO_PUBLIC_SUPABASE_URL = "https://project.example.test";
  process.env.EXPO_PUBLIC_SUPABASE_KEY = "anon";
  // The outbox only sends what the client in session wrote.
  await AsyncStorage.setItem(
    "sb-project-auth-token",
    JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: 4102444800, user: { id: ANA } }),
  );
  outbox = await import("@/src/lib/outbox");
});
after(() => {
  globalThis.fetch = realFetch;
});

/** Without a connection, registers a lunch (once for each photo) and undoes it.
 *  Then the connection comes back. */
async function registerAndUndo(...photos: (string | null)[]) {
  onlineManager.setOnline(false);
  await outbox.enqueue({ userId: ANA, table: "meals", kind: "insert", payload: { id: "meal" } });
  for (const photo_path of photos) {
    const payload = { id: "lunch", meal_id: "meal", photo_path };
    await outbox.enqueue({ userId: ANA, table: "meal_items", kind: "upsert", payload });
  }
  await outbox.enqueue({ userId: ANA, table: "meal_items", kind: "delete", payload: { id: "lunch" } });
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(sent, []);
  onlineManager.setOnline(true);
  await outbox.flushOutbox();
}

describe("a meal undone before it was sent", () => {
  afterEach(async () => {
    await outbox.clearOutbox();
    sent = [];
  });

  it("still goes when its photo is stored: the server only deletes a photo that it saw on a meal", async () => {
    await registerAndUndo(PHOTO);
    assert.deepEqual(sent, ["POST meals", `POST meal_items ${PHOTO}`, "DELETE meal_items"]);
  });

  it("also when the photo was taken off it before", async () => {
    await registerAndUndo(PHOTO, null);
    assert.deepEqual(sent, ["POST meals", `POST meal_items ${PHOTO}`, "DELETE meal_items"]);
  });

  it("never leaves the phone when it had no photo", async () => {
    await registerAndUndo(null, null);
    assert.deepEqual(sent, ["POST meals", "DELETE meal_items"]);
  });
});
