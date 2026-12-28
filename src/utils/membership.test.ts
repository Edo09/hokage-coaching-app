/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { showsRenewHint } from "@/src/utils/membership";

// «Contacta a tu coach para renovar» sends the client to pay the coach. Google
// and Apple do not allow that inside an app that sells subscriptions.
describe("the renew hint of a membership that ends", () => {
  it("shows on the web", () => {
    assert.equal(showsRenewHint("web", true), true);
  });

  it("never shows in the phones' apps", () => {
    assert.deepEqual(["android", "ios"].map((os) => showsRenewHint(os, true)), [false, false]);
  });

  it("stays away while the membership has time left", () => {
    assert.deepEqual(["web", "android", "ios"].map((os) => showsRenewHint(os, false)), [false, false, false]);
  });
});
