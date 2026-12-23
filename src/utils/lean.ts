/**
 * The poster's lean, in degrees off the vertical. The header's ghost and the
 * screentone band share it, so the two read as one diagonal across the screen.
 */
const LEAN_DEG = 18;

/** How far an edge leaning like "/" moves sideways over `height`. */
export function leanShift(height: number): number {
  return Math.tan((LEAN_DEG * Math.PI) / 180) * height;
}

/**
 * SVG Polygon points of a block leaning like "/", as CSS `skewX(-18deg)` draws
 * it: `left` and `right` are where its base stands, and its top edge sits
 * further right.
 */
export function leaningPoints(left: number, right: number, height: number): string {
  const shift = leanShift(height);
  return `${left + shift},0 ${right + shift},0 ${right},${height} ${left},${height}`;
}

/**
 * CSS `skewX(deg)` for Android, which turns and stretches views but leaves a
 * skew out. Any skew is a turn, a stretch and another turn: `inner` goes on the
 * block and `outer` on a view around it, both the same size, since each turns
 * about its centre. One view can't do it: its turn and its stretch only add up
 * to a skew with the second turn under them.
 */
export function skewTransforms(deg: number) {
  const slope = Math.tan((deg * Math.PI) / 180);
  const stretch = Math.sqrt(1 + (slope * slope) / 4) + Math.abs(slope) / 2;
  const tilt = -Math.atan(slope / 2) / 2;
  const eighthTurn = (Math.sign(slope) * Math.PI) / 4;
  return {
    outer: [{ rotate: `${tilt + eighthTurn}rad` }, { scaleX: stretch }, { scaleY: 1 / stretch }],
    inner: [{ rotate: `${tilt - eighthTurn}rad` }],
  };
}
