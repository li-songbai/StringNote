/** Fit a selected position, with one adjacent fret on either side for context. */
export function androidFretWindow(frets: readonly number[] | undefined, maxFret: number): [number, number] {
  const visible = frets?.filter(fret => Number.isInteger(fret) && fret >= 0 && fret <= maxFret);
  if (!visible?.length) return [0, maxFret];
  return [Math.max(0, Math.min(...visible) - 1), Math.min(maxFret, Math.max(...visible) + 1)];
}
