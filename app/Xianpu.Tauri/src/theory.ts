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
export type Position = { id: string; label: string; frets: number[][] };
export const degreeLabel = (midi: number, root: number) => degrees[pitchClass(midi - root)];
export const scalePitches = (root: number, id: ScaleId) => new Set(scales[id].intervals.map((step) => pitchClass(root + step)));

const cagedBounds = [
  [0, 0, 0, 0, 1, 0], [3, 3, 2, 2, 3, 3], [5, 5, 5, 5, 5, 5],
  [8, 7, 7, 7, 8, 8], [10, 10, 10, 9, 10, 10], [12, 12, 12, 12, 13, 12],
];

export function cagedPositionBands(positionId: string): [number, number][] | undefined {
  const [letter, octave] = positionId.split(":");
  const index = "CAGED".indexOf(letter);
  if (letter.length !== 1 || index < 0 || !/^-?\d+$/.test(octave ?? "")) return undefined;
  const shift = Number(octave);
  return cagedBounds[index].map((start, string) => [start + shift, cagedBounds[index + 1][string] + shift]);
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
      const start = Math.min(...cagedBounds[index]) + shift;
      const end = Math.max(...cagedBounds[index + 1]) + shift;
      if (start < 0 || end > MAX_FRET) continue;
      const frets = tuning.map((open, string) => {
        const left = cagedBounds[index][string] + shift;
        const right = cagedBounds[index + 1][string] + shift;
        return Array.from({ length: right - left + 1 }, (_, step) => left + step)
          .filter((fret) => allowed.has(pitchClass(open + fret)));
      });
      positions.push({ id: `${letter}:${shift}`, label: `${letter} 形 · ${start}–${end} 品`, frets });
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
