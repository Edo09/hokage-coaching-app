/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// Poster titles are capitals in a tight line, and whatever rises above a text's
// box is cut on a phone: «NUTRICIÓN» showed half its accent.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { accentRoom, posterLineHeight } from "@/src/utils/poster-line";

// Anton's own measures, in ems (Anton_400Regular.ttf): how far a line reaches
// above and below the baseline, and how high the accent of Á, É, Í, Ó, Ú stands.
const ASCENT = 1.1763;
const DESCENT = 0.3291;
const ACCENT = 1.101;

const SIZES = Array.from({ length: 29 }, (_, i) => 12 + i);

/** How far the accent rises above the text's line, with the phone's text at `scale`. */
const overshoot = (size: number, scale: number) => {
  const font = size * scale;
  const line = posterLineHeight(size) * scale;
  // The line is shorter than the font asks for: half of what's missing comes off each side.
  const baseline = ASCENT * font + (line - (ASCENT + DESCENT) * font) / 2;
  return ACCENT * font - baseline;
};

describe("posterLineHeight", () => {
  it("keeps the design's tight line", () => {
    assert.deepEqual([12, 19, 22, 24, 38].map(posterLineHeight), [13, 20, 23, 25, 40]);
  });
});

describe("accentRoom", () => {
  it("fits the accents of every title size, also with the phone's largest text", () => {
    for (const scale of [1, 1.3, 2]) {
      for (const size of SIZES) {
        const { paddingTop } = accentRoom(size);
        const need = overshoot(size, scale);
        assert.ok(paddingTop >= need, `${size} px at ${scale}×: ${paddingTop} px for an accent ${need.toFixed(2)} px above the line`);
      }
    }
  });

  it("takes no room from the layout, so nothing around the title moves", () => {
    for (const size of SIZES) {
      const { paddingTop, marginTop } = accentRoom(size);
      assert.equal(paddingTop + marginTop, 0, `${size} px`);
    }
  });
});
