/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The real photo queue and supabase-js over a fake network: what «Eliminar mi
// cuenta» needs from them (a photo that lands after the server has looked for
// the account's photos would outlive the account), and the photos that never
// reach a registration.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import type { Meal, MealItem } from "@/src/types/database";

const ANA = "11111111-1111-4111-8111-111111111111";

/** The uploads that reached the network, each waiting for the test to end it. */
let uploads: { name: string; end: () => void }[] = [];
const names = () => uploads.map((u) => u.name);
/** The photos that Storage was asked to delete. */
let removed: string[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

let queue: typeof import("@/src/lib/photo-queue");
const realFetch = globalThis.fetch;
before(async () => {
  globalThis.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/storage/v1/object/meal-photos") && init?.method === "DELETE") {
      removed.push(...JSON.parse(String(init.body)).prefixes);
    }
    if (url.startsWith("blob:")) return Promise.resolve(new Response(new Uint8Array([1])));
    if (!url.includes("/storage/v1/object/meal-photos/")) return Promise.resolve(json([]));
    return new Promise((resolve) => {
      uploads.push({ name: url.split("/").at(-1)!, end: () => resolve(json({ Id: "1", Key: "k" })) });
    });
  };
  // Read when the module loads, so before importing it.
  process.env.EXPO_PUBLIC_SUPABASE_URL = "https://project.example.test";
  process.env.EXPO_PUBLIC_SUPABASE_KEY = "anon";
  queue = await import("@/src/lib/photo-queue");
});
after(() => {
  globalThis.fetch = realFetch;
});

/** A registration with its photo, as the meal sheet queues it. */
const add = (name: string, photo = name) =>
  queue.queuePhotoJob({
    userId: ANA,
    registrationId: name,
    sourceUri: `blob:${photo}`,
    mimeType: "image/jpeg",
    storagePath: `${ANA}/${photo}`,
    container: { id: "meal" } as Meal,
    row: { id: name } as MealItem,
  });

afterEach(async () => {
  await queue.clearPhotoQueue();
  for (const upload of uploads) upload.end();
  queue.releasePhotoQueue();
  await settle();
  uploads = [];
  removed = [];
});

describe("a photo that never reaches a registration", () => {
  it("is deleted once it has gone up, when the registration was undone meanwhile", async () => {
    await add("one");
    await settle();
    await queue.cancelPhotoJob("one");
    assert.deepEqual(removed, []);
    uploads[0].end();
    await settle();
    assert.deepEqual(removed, [`${ANA}/one`]);
  });

  it("is deleted when another one replaced it meanwhile, and that one stays", async () => {
    await add("one", "wrong");
    await settle();
    await add("one", "right");
    uploads[0].end();
    await settle();
    assert.deepEqual(names(), ["wrong", "right"]);
    uploads[1].end();
    await settle();
    assert.deepEqual(removed, [`${ANA}/wrong`]);
  });

  it("is not what happens to a photo whose registration only changed its words", async () => {
    await add("one");
    await settle();
    await queue.updateQueuedRow("one", { id: "one", name: "pan" } as MealItem);
    uploads[0].end();
    await settle();
    assert.equal(queue.hasQueuedPhoto("one"), false);
    assert.deepEqual(removed, []);
  });
});

describe("holdPhotoQueue", () => {
  it("ends when the photo on its way has landed, and no other one starts until it is released", async () => {
    await add("one");
    await add("two");
    await settle();
    assert.deepEqual(names(), ["one"]);

    let quiet = false;
    const held = queue.holdPhotoQueue().then(() => {
      quiet = true;
    });
    await settle();
    assert.equal(quiet, false);

    uploads[0].end();
    await held;
    // Not even when the app comes back to the front, or with a new photo.
    void queue.processPhotoQueue();
    await add("three");
    await settle();
    assert.deepEqual(names(), ["one"]);

    queue.releasePhotoQueue();
    await settle();
    assert.deepEqual(names(), ["one", "two"]);
  });

  it("ends at once when nothing is going up", async () => {
    await queue.holdPhotoQueue();
    assert.deepEqual(names(), []);
  });

  it("leaves nothing to upload when it is cleared before the release", async () => {
    await add("one");
    await add("two");
    await settle();
    const held = queue.holdPhotoQueue();
    uploads[0].end();
    await held;
    await queue.clearPhotoQueue();
    queue.releasePhotoQueue();
    await settle();
    assert.deepEqual(names(), ["one"]);
  });
});
