/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import en from "@/src/i18n/en";
import es from "@/src/i18n/es";

// The line under «Crear cuenta»: a question, then the link to the policy. A key
// missing in one language would show its raw name to a new client.
describe("the sign-up screen's privacy line", () => {
  it("is written in both languages", () => {
    assert.deepEqual(
      [es.auth.privacyQuestion, es.settings.privacyPolicy],
      ["¿Cómo usamos tus datos?", "Política de privacidad"],
    );
    assert.deepEqual(
      [en.auth.privacyQuestion, en.settings.privacyPolicy],
      ["How do we use your data?", "Privacy policy"],
    );
  });
});
