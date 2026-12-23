/** Line height of a poster title, px: tighter than Anton asks for (README: 0.95–1.05). */
export function posterLineHeight(size: number): number {
  return Math.round(size * 1.05);
}

/**
 * Room for the accents of a poster title. In so tight a line they stand above
 * the text's box, and Android draws nothing out there (nor does the web in a
 * title with a line limit). It draws into the padding, though: the padding goes
 * on top, and the margin takes it back, so the title and what's around it stay
 * where they were. A third of the size, enough for the phone's text at 2×.
 */
export function accentRoom(size: number): { paddingTop: number; marginTop: number } {
  const room = Math.ceil(size / 3);
  return { paddingTop: room, marginTop: -room };
}
