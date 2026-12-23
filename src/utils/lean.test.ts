/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The poster's leaning shapes are drawn as polygons: Android draws no skew on a
// View. They must lean as the design's CSS `skewX(-18deg)` does.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { leaningPoints, leanShift } from "@/src/utils/lean";

const corners = (points: string) => points.split(" ").map((corner) => corner.split(",").map(Number));

describe("leanShift", () => {
  it("leans 18 degrees off the vertical at any height", () => {
    for (const height of [40, 260, 900]) {
      const degrees = (Math.atan(leanShift(height) / height) * 180) / Math.PI;
      assert.ok(Math.abs(degrees - 18) < 1e-9, `${height} px high leans ${degrees} degrees`);
    }
  });
});

describe("leaningPoints", () => {
  it('leans like "/": the base stays where it was asked and the top sits further right', () => {
    const [topLeft, topRight, baseRight, baseLeft] = corners(leaningPoints(-24, 230, 100));
    assert.deepEqual(baseLeft, [-24, 100]);
    assert.deepEqual(baseRight, [230, 100]);
    assert.deepEqual(topLeft, [-24 + leanShift(100), 0]);
    assert.deepEqual(topRight, [230 + leanShift(100), 0]);
    assert.ok(topLeft[0] > baseLeft[0]);
  });
});
