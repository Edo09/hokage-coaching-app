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
 * further right. For big shapes use this and not a skewed View: Android leaves
 * the skew out and draws the block straight.
 */
export function leaningPoints(left: number, right: number, height: number): string {
  const shift = leanShift(height);
  return `${left + shift},0 ${right + shift},0 ${right},${height} ${left},${height}`;
}
