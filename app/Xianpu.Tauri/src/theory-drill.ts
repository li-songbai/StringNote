import catalog from "./theory-drill-presets.json";
import { cagedPositions, MAX_FRET, pitchClass, pitchNames, scalePitches, threeNotePositions, type ScaleId } from "./theory";
import type { Score } from "./score";
import type { TabBar } from "./tab";

type Preset = Omit<(typeof catalog)[number], "scale"> & { scale: ScaleId };
export const drillPresets = catalog as Preset[];
export const defaultDrillPosition = "FollowCaged";

export function normalizeDrillBpm(value: number, fallback: number) {
  return Math.min(240, Math.max(30, Math.round(Number.isFinite(value) ? value : fallback)));
}
export type DrillPositionBounds = readonly [number, number];
export type DrillOptions = {
  fixedWindowStartFret?: number;
  cofKeyCount?: 5 | 12;
  cofBarsPerKey?: 1 | 2 | 4;
};
export type DrillNote = { string: number; fret: number; midi: number };
type Group = { notes: DrillNote[]; key?: number; nextKey?: number; slide?: boolean };
export type DrillStep = Group & { accent: boolean; beat: boolean };

function spot(tuning: number[], string: number, fret: number): DrillNote {
  return { string, fret, midi: tuning[string] + fret };
}

function windowNotes(root: number, scale: ScaleId, tuning: number[], low = 5, high = 8) {
  const allowed = scalePitches(root, scale);
  return tuning.flatMap((open, string) => Array.from({ length: high - low + 1 }, (_, step) => low + step)
    .filter((fret) => allowed.has(pitchClass(open + fret))).map((fret) => spot(tuning, string, fret)));
}

function ordered(notes: DrillNote[]) {
  const unique = new Map<number, DrillNote>();
  for (const note of notes) if (!unique.has(note.midi)) unique.set(note.midi, note);
  return [...unique.values()].sort((left, right) => left.midi - right.midi);
}

function upDown<T>(items: T[]) {
  return [...items, ...items.slice(1, -1).reverse()];
}

const single = (notes: DrillNote[]) => notes.map((note) => ({ notes: [note] }));

function fixedBounds(options?: DrillOptions): DrillPositionBounds {
  const low = Math.max(0, Math.min(12, Math.round(options?.fixedWindowStartFret ?? 5)));
  return [low, Math.min(MAX_FRET, low + 3)];
}

function positionNotes(preset: Preset, root: number, tuning: number[], positionId: string, options?: DrillOptions) {
  if (preset.position === "FixedWindow5To8") {
    const [low, high] = fixedBounds(options);
    return ordered(windowNotes(root, preset.scale, tuning, low, high));
  }
  const positions = preset.position === "ThreeNotesPerString" || (preset.position === defaultDrillPosition && /^\d+$/.test(positionId))
    ? threeNotePositions(root, preset.scale, tuning)
    : cagedPositions(root, preset.scale, tuning);
  const position = positions.find((item) => item.id === positionId) ?? positions[0];
  if (!position) {
    const [low, high] = fixedBounds(options);
    return ordered(windowNotes(root, preset.scale, tuning, low, high));
  }
  return ordered(position.frets.flatMap((row, string) => row.map((fret) => spot(tuning, string, fret))));
}

function doubleStops(pattern: string, root: number, scale: ScaleId, tuning: number[]) {
  const [low, high, intervals] = pattern === "DoubleStop3rds_12" ? [4, 5, [3, 4]] as const
    : pattern === "DoubleStop3rds_23" ? [3, 4, [3, 4]] as const
    : pattern === "DoubleStop6ths_13" ? [3, 5, [8, 9]] as const
    : pattern === "DoubleStop6ths_24" ? [2, 4, [8, 9]] as const : [0, 3, [15, 16]] as const;
  const allowed = scalePitches(root, scale);
  const order = [...allowed].sort((a, b) => pitchClass(a - root) - pitchClass(b - root));
  const offset = intervals[0] === 8 ? 5 : 2;
  return upDown(Array.from({ length: MAX_FRET + 1 }, (_, fret) => spot(tuning, low, fret)).flatMap((note) => {
    const index = order.indexOf(pitchClass(note.midi));
    if (index < 0) return [];
    const pitch = order[(index + offset) % order.length];
    const interval = [...intervals].find((candidate) => pitchClass(note.midi + candidate) === pitch);
    if (interval === undefined) return [];
    const fret = note.midi + interval - tuning[high];
    return fret >= 0 && fret <= MAX_FRET ? [{ notes: [note, spot(tuning, high, fret)] }] : [];
  }));
}

function slideHighway(preset: Preset, root: number, tuning: number[]) {
  const tones = scalePitches(root, preset.scale);
  const perString = preset.pattern === "SlideHighwayMajor" ? 3 : 2;
  const result: Group[] = [];
  let minimum = 0;
  let lastMidi = -1;
  for (const [string, open] of tuning.entries()) {
    const frets = Array.from({ length: MAX_FRET + 1 }, (_, fret) => fret)
      .filter((fret) => fret >= minimum && open + fret > lastMidi && tones.has(pitchClass(open + fret)))
      .slice(0, perString);
    for (const [index, fret] of frets.entries()) {
      result.push({ notes: [spot(tuning, string, fret)], slide: index === frets.length - 2 });
      lastMidi = open + fret;
    }
    if (frets.length) minimum = Math.min(12, frets[frets.length - 1] - 1);
  }
  return result;
}

function patterned(notes: DrillNote[], pattern: string) {
  const reversed = [...notes].reverse();
  const seq = /^Seq([345])$/.exec(pattern);
  if (seq) {
    const count = Number(seq[1]);
    const directions = count === 5 ? [notes] : [notes, reversed];
    return directions.flatMap((row) => row.flatMap((_, index) => index + count <= row.length ? row.slice(index, index + count) : []));
  }
  if (pattern === "Compound332Scale") {
    return notes.flatMap((_, index) => index + 3 < notes.length
      ? [0, 1, 2, 1, 2, 3, 2, 3].map((step) => notes[index + step]) : []);
  }
  if (pattern.startsWith("Skip")) {
    const step = pattern.includes("4th") ? 3 : pattern.includes("5th") ? 4 : pattern.includes("6th") ? 5 : 2;
    return [notes, reversed].flatMap((row) => row.flatMap((note, index) => {
      const next = row[index + step];
      if (!next) return [];
      return pattern.endsWith("Reverse") || (pattern.endsWith("Alternating") && index % 2) ? [next, note] : [note, next];
    }));
  }
  if (pattern.startsWith("Arp")) {
    const intervals = pattern.includes("7th") ? [0, 2, 4, 6] : [0, 2, 4];
    return notes.flatMap((_, index) => {
      if (index + intervals[intervals.length - 1] >= notes.length) return [];
      const chord = intervals.map((step) => notes[index + step]);
      return pattern.includes("Alt") ? (index % 2 === Number(pattern.endsWith("Up")) ? chord.reverse() : chord)
        : pattern.endsWith("Down") ? chord.reverse() : chord;
    });
  }
  return upDown(notes);
}

function drillWindow(preset: Preset, root: number, tuning: number[], positionId: string, bounds?: DrillPositionBounds, options?: DrillOptions): DrillPositionBounds {
  if (preset.position === "FixedWindow5To8") return fixedBounds(options);
  if (preset.position !== defaultDrillPosition || !positionId) return fixedBounds(options);
  const frets = bounds ?? positionNotes(preset, root, tuning, positionId, options).map((note) => note.fret);
  if (!frets.length) return fixedBounds(options);
  return [Math.max(0, Math.min(MAX_FRET - 3, Math.min(...frets))),
    Math.min(MAX_FRET, Math.max(...frets))];
}

export function generateDrill(preset: Preset, root: number, tuning: number[], positionId = "", bounds?: DrillPositionBounds, options?: DrillOptions): DrillStep[] {
  let groups: Group[];
  if (preset.pattern.startsWith("Spider")) {
    const [start] = drillWindow(preset, root, tuning, positionId, bounds, options);
    const frets = (preset.pattern.endsWith("1324") ? [0, 2, 1, 3] : [0, 1, 2, 3]).map((fret) => start + fret);
    const ascending = tuning.flatMap((_, string) => frets.map((fret) => spot(tuning, string, fret)));
    groups = single([...ascending, ...ascending.slice(0, -4).reverse()]);
  } else if (preset.pattern.startsWith("Slide")) {
    groups = slideHighway(preset, root, tuning);
  } else if (preset.pattern.startsWith("DoubleStop")) {
    groups = doubleStops(preset.pattern, root, preset.scale, tuning);
  } else if (preset.pattern.startsWith("Circle")) {
    const advance = preset.pattern.startsWith("CircleOf5ths") ? 7 : 5;
    const keyCount = options?.cofKeyCount === 12 ? 12 : 5;
    const barsPerKey = options?.cofBarsPerKey === 1 || options?.cofBarsPerKey === 4 ? options.cofBarsPerKey : 2;
    const stepsPerKey = barsPerKey * 4 * preset.subdivision;
    groups = Array.from({ length: keyCount }, (_, index) => {
      const key = pitchClass(root + index * advance);
      const nextKey = pitchClass(root + ((index + 1) % keyCount) * advance);
      const [low, high] = drillWindow(preset, root, tuning, positionId, bounds, options);
      const notes = upDown(ordered(windowNotes(key, preset.scale, tuning, low, Math.max(low + 3, high))));
      if (!notes.length) return [];
      return Array.from({ length: stepsPerKey }, (_, step) => ({
        notes: [notes[step % notes.length]], key, nextKey,
      }));
    }).flat();
  } else {
    const notes = positionNotes(preset, root, tuning, positionId, options);
    const sequence = patterned(notes, preset.pattern);
    groups = single(sequence.length ? sequence : notes);
  }
  return groups.map((group, index) => {
    const beat = index % preset.subdivision === 0;
    const accent = preset.accent === "BeatDownbeat" ? beat : preset.accent === "GroupOf3CrossBeat" ? index % 3 === 0
      : preset.accent === "OffbeatUpbeat" ? index % preset.subdivision === Math.floor(preset.subdivision / 2)
      : preset.accent === "OffbeatSecond16th" ? index % preset.subdivision === 1
      : preset.accent === "Compound332" && [0, 3, 6].includes(index % 8);
    return { ...group, accent, beat };
  });
}

export function drillScore(preset: Preset, root: number, tuning: number[], bpm: number, steps: DrillStep[]): Score {
  const columns = 4 * preset.subdivision;
  const bars: TabBar[] = [];
  for (const [index, event] of steps.entries()) {
    const column = index % columns;
    if (column === 0) bars.push({
      ColumnCount: columns, Notes: [], ColumnMetas: [], Marker: event.key === undefined ? undefined : pitchNames[event.key],
    });
    const bar = bars[bars.length - 1];
    for (const note of event.notes) {
      bar.Notes.push({ StringIndex: 5 - note.string, Column: column, Fret: String(note.fret), LinkToNext: event.slide ? "Slide" : undefined });
    }
    bar.ColumnMetas.push({ Column: column, IsRest: false, Accent: event.accent,
      Duration: preset.subdivision === 4 ? 16 : 8, TupletGroup: preset.subdivision === 3 ? 3 : undefined });
  }
  return {
    Title: preset.title, Category: "指弹", Bpm: bpm, OriginalKey: pitchNames[root], Lines: [],
    TabSections: [{ Title: preset.title, TimeSignature: "4/4", ColumnsPerBar: columns, OpenStringMidi: tuning,
      ShowRhythmStems: true, Bars: bars }],
  };
}
