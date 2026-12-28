/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import en from "@/src/i18n/en";
import es from "@/src/i18n/es";

// «Eliminar mi cuenta»: what the client reads before deleting everything for
// good, so it is pinned word for word. Google and Apple ask for three of these
// things: what goes, what is kept, and that the store keeps charging.
const COPY = {
  action: "Eliminar mi cuenta",
  body: "Se borran para siempre tu cuenta, tus entrenamientos, tus comidas con sus fotos, tus medidas y los planes de tu coach. No se puede deshacer.",
  kept: "El historial de pagos se conserva, sin tu nombre.",
  chargesTitle: "Eliminar tu cuenta no cancela tu suscripción",
  chargesBody:
    "Si no la has cancelado, la tienda puede seguir cobrándote. Cancélala antes en App Store o Google Play.",
  passwordLabel: "Escribe tu contraseña para confirmar",
  wrongPassword: "Contraseña incorrecta",
  tooManyAttempts: "Demasiados intentos. Espera unos minutos y vuelve a intentarlo.",
  failed: "No pudimos eliminar tu cuenta. Inténtalo de nuevo.",
  done: "Tu cuenta fue eliminada",
};

describe("the words of «Eliminar mi cuenta»", () => {
  it("are these, in Spanish", () => {
    assert.deepEqual({ ...es.deleteAccount }, COPY);
  });

  it("exist in English too, none empty and none left in Spanish", () => {
    assert.deepEqual(Object.keys(en.deleteAccount).sort(), Object.keys(COPY).sort());
    for (const [key, text] of Object.entries(en.deleteAccount)) {
      assert.ok(text.trim().length > 0, key);
      assert.notEqual(text, COPY[key as keyof typeof COPY], key);
    }
  });

  // The sheet's other words are borrowed; without them it would show raw keys.
  it("borrow four that exist in both languages", () => {
    for (const texts of [es, en]) {
      for (const text of [
        texts.common.cancel,
        texts.common.requiresInternet,
        texts.auth.forgotPasswordHint,
        texts.premium.card.manage,
      ]) {
        assert.ok(text.length > 0);
      }
    }
  });
});
