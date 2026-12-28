/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import en from "@/src/i18n/en";
import es from "@/src/i18n/es";

// The onboarding's first step and Configuración show it. Google's policy for
// health apps wants these words, and the store listing says the same.
describe("the health notice", () => {
  it("has a name in both languages", () => {
    assert.deepEqual([es.health.title, en.health.title], ["Aviso de salud", "Health notice"]);
  });

  it("says what the app is not, and who to ask first", () => {
    assert.match(es.health.notice, /no es un dispositivo médico y no diagnostica, trata, cura ni previene/);
    assert.match(es.health.notice, /Consulta a un profesional de la salud antes de/);
    assert.match(en.health.notice, /is not a medical device and does not diagnose, treat, cure or prevent/);
    assert.match(en.health.notice, /Talk to a health professional before/);
  });
});
