/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import en from "@/src/i18n/en";
import es from "@/src/i18n/es";
import { MAX_AGE, MIN_AGE, parseAge } from "@/src/utils/age";

// The onboarding and Perfil ask for it. The stores' forms and the privacy page
// say that the app is for adults.
describe("the age a client can enter", () => {
  it("is 18 or more", () => {
    assert.deepEqual(["13", "17", "17.9", "18", "35"].map(parseAge), [null, null, null, 18, 35]);
  });

  it("goes up to 120", () => {
    assert.deepEqual(["120", "121", "1990"].map(parseAge), [120, null, null]);
  });

  it("is a number", () => {
    assert.deepEqual(["", " ", "abc", "-20"].map(parseAge), [null, null, null, null]);
  });

  it("is explained with the same limits, in both languages", () => {
    for (const text of [es.onboarding.ageBetween, en.onboarding.ageBetween]) {
      assert.match(text, /\{\{min\}\}/);
      assert.match(text, /\{\{max\}\}/);
      assert.doesNotMatch(text, /\d/);
    }
    assert.deepEqual([MIN_AGE, MAX_AGE], [18, 120]);
  });
});
