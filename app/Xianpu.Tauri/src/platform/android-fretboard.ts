/** Fit a selected position, with one adjacent fret on either side for context. */
export function androidFretWindow(frets: readonly number[] | undefined, maxFret: number): [number, number] {
  const visible = frets?.filter(fret => Number.isInteger(fret) && fret >= 0 && fret <= maxFret);
  if (!visible?.length) return [0, maxFret];
  return [Math.max(0, Math.min(...visible) - 1), Math.min(maxFret, Math.max(...visible) + 1)];
}

/** The small-screen board defaults to a six-fret slice. Keep explicit
 * lesson/shape targets in view without changing what notes can be played. */
export function androidLearningFretWindow(
  choice: "auto" | "all" | number, preferred: readonly number[] | undefined,
  shape: readonly number[] | undefined, maxFret: number,
): [number, number] {
  if (choice === "all") return [0, maxFret];
  if (typeof choice === "number") return [choice, Math.min(choice + 5, maxFret)];
  const points = preferred?.length ? preferred : shape;
  return points?.length ? androidFretWindow(points, maxFret) : [0, Math.min(5, maxFret)];
}

export function activeDrillFrets(...steps: (null | { notes: { fret: number }[] })[]) {
  const frets = steps.flatMap(step => step?.notes.map(note => note.fret) ?? []);
  if (!frets.length) return undefined;
  // A stable six-fret bucket avoids shifting the board one fret per note.
  const first = Math.floor(Math.min(...frets) / 6) * 6;
  return [first + 1, Math.max(first + 4, Math.max(...frets) - 1), ...frets];
}

// Keep the chosen diagram while it contains the sounding and upcoming frets.
// When the exercise leaves it, the auto window follows the exercise. Explicit
// Android window choices are still honoured by androidLearningFretWindow.
export function drillPreferredFrets(focused: readonly number[] | undefined, ...steps: (null | { notes: { fret: number }[] })[]) {
  const playing = steps.flatMap((step) => step?.notes.map((note) => note.fret) ?? []);
  if (!playing.length) return focused;
  if (focused?.length && playing.every((fret) => fret >= Math.min(...focused) - 1 && fret <= Math.max(...focused) + 1)) return focused;
  return activeDrillFrets(...steps);
}

export function activeShapeFrets(shape: readonly (number | null)[] | null | undefined) {
  return shape?.filter((fret): fret is number => fret !== null);
}