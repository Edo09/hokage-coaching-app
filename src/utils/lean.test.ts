/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The poster's leaning shapes are drawn as polygons: Android draws no skew on a
// View. They must lean as the design's CSS `skewX(-18deg)` does.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { leaningPoints, leanShift, skewTransforms } from "@/src/utils/lean";

/** A view's transform list as the 2×2 matrix it draws with: [a, b, c, d] sends (x, y) to (ax + by, cx + dy). */
type Matrix = [number, number, number, number];
type Step = { rotate: string } | { scaleX: number } | { scaleY: number };
const times = ([a, b, c, d]: Matrix, [e, f, g, h]: Matrix): Matrix => [
  a * e + b * g,
  a * f + b * h,
  c * e + d * g,
  c * f + d * h,
];
const matrixOf = (steps: readonly Step[]): Matrix =>
  steps
    .map((step): Matrix => {
      if ("scaleX" in step) return [step.scaleX, 0, 0, 1];
      if ("scaleY" in step) return [1, 0, 0, step.scaleY];
      const turn = Number.parseFloat(step.rotate);
      return [Math.cos(turn), -Math.sin(turn), Math.sin(turn), Math.cos(turn)];
    })
    .reduce(times);
const near = (got: number, want: number) => Math.abs(got - want) < 1e-9;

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

describe("skewTransforms", () => {
  it("adds up to CSS skewX, leaning either way", () => {
    for (const deg of [-10, -8, 0, 12]) {
      const { outer, inner } = skewTransforms(deg);
      const [a, b, c, d] = times(matrixOf(outer), matrixOf(inner));
      assert.ok(near(a, 1) && near(b, Math.tan((deg * Math.PI) / 180)), `${deg}: x = ${a} x + ${b} y`);
      assert.ok(near(c, 0) && near(d, 1), `${deg}: y = ${c} x + ${d} y`);
    }
  });

  it("leaves neither view a skew of its own, which Android would drop", () => {
    for (const deg of [-10, -8, 12]) {
      for (const [view, steps] of Object.entries(skewTransforms(deg))) {
        const [a, b, c, d] = matrixOf(steps);
        assert.ok(near(a * b + c * d, 0), `${deg}: the ${view} view's axes aren't square`);
      }
    }
  });
});
