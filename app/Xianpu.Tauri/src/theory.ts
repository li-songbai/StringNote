export const MAX_FRET = 17;
export const pitchNames = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const degrees = ["1", "♭2", "2", "♭3", "3", "4", "♯4", "5", "♭6", "6", "♭7", "7"];
export const pitchClass = (pitch: number) => (pitch % 12 + 12) % 12;

const scale = (label: string, intervals: number[], minor = false) => ({ label, intervals, minor });

export const scales = {
  major: scale("自然大调", [0, 2, 4, 5, 7, 9, 11]),
  natural_minor: scale("自然小调", [0, 2, 3, 5, 7, 8, 10], true),
  major_pent: scale("大调五声音阶", [0, 2, 4, 7, 9]),
  minor_pent: scale("小调五声音阶", [0, 3, 5, 7, 10], true),
  major_blues: scale("大调 Blues", [0, 2, 3, 4, 7, 9]),
  minor_blues: scale("小调 Blues", [0, 3, 5, 6, 7, 10], true),
  dorian: scale("多利亚", [0, 2, 3, 5, 7, 9, 10], true),
  phrygian: scale("弗里吉亚", [0, 1, 3, 5, 7, 8, 10], true),
  lydian: scale("利底亚", [0, 2, 4, 6, 7, 9, 11]),
  mixolydian: scale("混合利底亚", [0, 2, 4, 5, 7, 9, 10]),
  locrian: scale("洛克里亚", [0, 1, 3, 5, 6, 8, 10], true),
  harmonic_minor: scale("和声小调", [0, 2, 3, 5, 7, 8, 11], true),
  melodic_minor: scale("爵士旋律小调", [0, 2, 3, 5, 7, 9, 11], true),
  phrygian_dom: scale("弗里吉亚属音阶", [0, 1, 4, 5, 7, 8, 10]),
  lydian_dom: scale("利底亚属音阶", [0, 2, 4, 6, 7, 9, 10]),
  altered: scale("变化属音阶", [0, 1, 3, 4, 6, 8, 10]),
  whole_tone: scale("全音音阶", [0, 2, 4, 6, 8, 10]),
  wh_dim: scale("全半减音阶", [0, 2, 3, 5, 6, 8, 9, 11], true),
  hw_dim: scale("半全减音阶", [0, 1, 3, 4, 6, 7, 9, 10]),
  chromatic: scale("半音阶", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
};

export type ScaleId = keyof typeof scales;
export type Position = { id: string; label: string; frets: number[][]; bands?: [number, number][] };
export const degreeLabel = (midi: number, root: number) => degrees[pitchClass(midi - root)];
export const scalePitches = (root: number, id: ScaleId) => new Set(scales[id].intervals.map((step) => pitchClass(root + step)));

// Pentatonic CAGED core fences determine whether a shape fits on the 0–17 fret neck.
const cagedCoreBounds = [
  [0, 0, 0, 0, 1, 0], [3, 3, 2, 2, 3, 3], [5, 5, 5, 5, 5, 5],
  [8, 7, 7, 7, 8, 8], [10, 10, 10, 9, 10, 10], [12, 12, 12, 12, 13, 12],
];

// Full diatonic CAGED bands (relative to C major, strings 6E..1e) so 4th/7th degrees are never dropped.
const cagedDiatonicBands: [number, number][][] = [
  [[0, 3], [0, 3], [0, 3], [0, 2], [0, 3], [0, 3]],       // C 形 · 0–3 品
  [[3, 5], [2, 5], [2, 5], [2, 5], [3, 6], [3, 5]],       // A 形 · 2–6 品
  [[5, 8], [5, 8], [5, 7], [4, 7], [5, 8], [5, 8]],       // G 形 · 4–8 品
  [[7, 10], [7, 10], [7, 10], [7, 10], [8, 10], [7, 10]], // E 形 · 7–10 品
  [[10, 13], [10, 12], [9, 12], [9, 12], [10, 13], [10, 13]], // D 形 · 9–13 品
];

export function cagedPositionBands(positionId: string): [number, number][] | undefined {
  const [letter, octave] = positionId.split(":");
  const index = "CAGED".indexOf(letter);
  if (letter.length !== 1 || index < 0 || !/^-?\d+$/.test(octave ?? "")) return undefined;
  const shift = Number(octave);
  return cagedDiatonicBands[index].map(([left, right]) => [left + shift, right + shift]);
}

export function cagedPositions(root: number, id: ScaleId, tuning: number[]): Position[] {
  if ([5, 5, 5, 4, 5].some((interval, index) => tuning[index + 1] - tuning[index] !== interval)) return [];
  const tonic = root + (scales[id].minor ? 3 : 0);
  const origin = pitchClass(tonic + 40 - tuning[0]);
  const allowed = scalePitches(root, id);
  const positions: Position[] = [];
  for (const octave of [-12, 0, 12]) {
    const shift = origin + octave;
    for (const [index, letter] of [..."CAGED"].entries()) {
      const coreStart = Math.min(...cagedCoreBounds[index]) + shift;
      const coreEnd = Math.max(...cagedCoreBounds[index + 1]) + shift;
      if (coreStart < 0 || coreEnd > MAX_FRET) continue;
      const bands: [number, number][] = cagedDiatonicBands[index].map(([left, right]) => [
        Math.max(0, Math.min(MAX_FRET, left + shift)),
        Math.max(0, Math.min(MAX_FRET, right + shift)),
      ]);
      const baseStart = Math.min(...bands.map(([left]) => left));
      const baseEnd = Math.max(...bands.map(([, right]) => right));
      // Cover any scale tone sitting in a 1-semitone inter-string crack (modes, blues, altered, nut/top-fret clamps).
      for (let string = 0; string < 5; string++) {
        const hi = tuning[string] + bands[string][1];
        const lo = tuning[string + 1] + bands[string + 1][0];
        for (let midi = hi + 1; midi < lo; midi++) {
          if (!allowed.has(pitchClass(midi))) continue;
          const onLow = midi - tuning[string];
          const onHigh = midi - tuning[string + 1];
          const lowValid = onLow >= 0 && onLow <= MAX_FRET;
          const highValid = onHigh >= 0 && onHigh <= MAX_FRET;
          if (!lowValid && !highValid) continue;
          const lowInSpan = lowValid && onLow >= baseStart && onLow <= baseEnd;
          const highInSpan = highValid && onHigh >= baseStart && onHigh <= baseEnd;
          const pickLow = lowInSpan !== highInSpan
            ? lowInSpan
            : (lowValid && (!highValid || (onLow - bands[string][0]) <= (bands[string + 1][1] - onHigh)));
          if (pickLow) bands[string][1] = Math.max(bands[string][1], onLow);
          else bands[string + 1][0] = Math.min(bands[string + 1][0], onHigh);
        }
      }
      const frets = tuning.map((open, string) => {
        const [left, right] = bands[string];
        return Array.from({ length: right - left + 1 }, (_, step) => left + step)
          .filter((fret) => allowed.has(pitchClass(open + fret)));
      });
      const tightBands: [number, number][] = frets.map((row, string) =>
        row.length ? [row[0], row[row.length - 1]] : bands[string]);
      const start = Math.min(...tightBands.map(([left]) => left));
      const end = Math.max(...tightBands.map(([, right]) => right));
      positions.push({ id: `${letter}:${shift}`, label: `${letter} 形 · ${start}–${end} 品`, frets, bands: tightBands });
    }
  }
  return positions;
}

export function threeNotePositions(root: number, id: ScaleId, tuning: number[]): Position[] {
  const definition = scales[id];
  const effective = definition.intervals.length === 7 ? definition : scales[definition.minor ? "natural_minor" : "major"];
  const allowed = new Set(effective.intervals.map((step) => pitchClass(root + step)));
  return effective.intervals.flatMap((step, index) => {
    let last = tuning[0] + pitchClass(root + step - tuning[0]) - 1;
    const frets = tuning.map((open) => {
      const picked: number[] = [];
      for (let fret = Math.max(0, last + 1 - open); fret <= MAX_FRET && picked.length < 3; fret++) {
        if (!allowed.has(pitchClass(open + fret))) continue;
        picked.push(fret);
        last = open + fret;
      }
      return picked;
    });
    return frets.every((row) => row.length === 3)
      ? [{ id: String(index), label: `${degreeLabel(root + step, root)} 级起 · ${Math.min(...frets.flat())}–${Math.max(...frets.flat())} 品`, frets }]
      : [];
  });
}
