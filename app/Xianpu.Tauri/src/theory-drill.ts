import catalog from "./theory-drill-presets.json";
import { cagedPositions, MAX_FRET, pitchClass, pitchNames, scalePitches, scales, threeNotePositions, type ScaleId } from "./theory";
import type { Score } from "./score";
import type { TabBar } from "./tab";

type Preset = Omit<(typeof catalog)[number], "scale"> & { scale: ScaleId };
export const drillPresets = catalog as Preset[];
export const defaultDrillPosition = "FollowCaged";
export type CagedShapeLetter = "C" | "A" | "G" | "E" | "D";
export const cagedShapeMeta: readonly {
  letter: CagedShapeLetter;
  solfege: string;
  label: string;
  position: `Caged${CagedShapeLetter}`;
  presetId: string;
}[] = [
  { letter: "C", solfege: "Mi", label: "Mi (C)", position: "CagedC", presetId: "u2_shape_mi" },
  { letter: "A", solfege: "Sol", label: "Sol (A)", position: "CagedA", presetId: "u2_shape_sol" },
  { letter: "G", solfege: "La", label: "La (G)", position: "CagedG", presetId: "u2_shape_la" },
  { letter: "E", solfege: "Ti", label: "Ti (E)", position: "CagedE", presetId: "u2_shape_ti" },
  { letter: "D", solfege: "Re", label: "Re (D)", position: "CagedD", presetId: "u2_shape_re" },
];
export const cagedShapeColors: Record<CagedShapeLetter, string> = {
  C: "#66882E",
  A: "#BC4669",
  G: "#7957BB",
  E: "#3179BF",
  D: "#218575",
};
export function pinnedCagedLetter(position: string): CagedShapeLetter | undefined {
  const match = /^Caged([CAGED])$/.exec(position);
  return match ? match[1] as CagedShapeLetter : undefined;
}
export function followsBoardScale(preset: Preset): boolean {
  return Boolean(pinnedCagedLetter(preset.position)) || preset.pattern === "CagedFiveShapesChain";
}
export type DrillRecipe = Partial<Pick<Preset, "position" | "subdivision" | "accent">>;

// The catalogue defines the teaching default. A deliberate UI override is shared
// by the realtime drill and printable workbook rather than re-created there.
export function resolveDrillPreset(preset: Preset, recipe?: DrillRecipe, boardScale?: ScaleId): Preset {
  const scale = followsBoardScale(preset) && boardScale && boardScale !== "chromatic" ? boardScale : preset.scale;
  return { ...preset, scale, ...recipe };
}

export function usesDrillPosition(preset: Preset) {
  return !/^(?:Slide|DoubleStop|CagedFiveShapes)/.test(preset.pattern);
}

export type DrillBoardConstraint = "none" | "off" | "caged-all";

export function drillBoardConstraint(preset: Preset): DrillBoardConstraint {
  if (preset.pattern === "CagedFiveShapesChain") return "caged-all";
  if (!usesDrillPosition(preset) || preset.position === "FixedWindow5To8") return "off";
  return "none";
}

export type DrillBoardSpotlight =
  | { kind: "window"; minFret: number; maxFret: number; label: string; chromatic: boolean }
  | { kind: "notes"; keys: Set<string>; label: string };

export function drillBoardSpotlight(
  preset: Preset,
  root: number,
  tuning: number[],
  positionId: string,
  bounds?: DrillPositionBounds,
  options?: DrillOptions,
  steps: DrillStep[] = [],
): DrillBoardSpotlight | null {
  if (drillBoardConstraint(preset) !== "off") return null;
  if (preset.position === "FixedWindow5To8") {
    const [minFret, maxFret] = drillWindow(preset, root, tuning, positionId, bounds, options);
    return {
      kind: "window",
      minFret,
      maxFret,
      label: `${minFret}–${maxFret} 品`,
      chromatic: preset.scale === "chromatic",
    };
  }
  const keys = new Set<string>();
  for (const step of steps) {
    for (const note of step.notes) keys.add(`${note.string}:${note.fret}`);
  }
  if (!keys.size) return null;
  return {
    kind: "notes",
    keys,
    label: preset.pattern.startsWith("DoubleStop") ? "双音弦位" : "滑音路径",
  };
}

export function supportsDrill3nps(preset: Preset) {
  return usesDrillPosition(preset) && !/^(?:Circle|Spider)/.test(preset.pattern) && scales[preset.scale].intervals.length === 7;
}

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
type Group = { notes: DrillNote[]; key?: number; nextKey?: number; slide?: boolean; marker?: string };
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

function requestedBounds(bounds: DrillPositionBounds | undefined, options?: DrillOptions): DrillPositionBounds {
  if (!bounds || !bounds.every(Number.isFinite)) return fixedBounds(options);
  const low = Math.max(0, Math.min(MAX_FRET, Math.round(Math.min(...bounds))));
  const high = Math.max(low, Math.min(MAX_FRET, Math.round(Math.max(...bounds))));
  return [low, high];
}

function positionNotes(preset: Preset, root: number, tuning: number[], positionId: string, bounds?: DrillPositionBounds, options?: DrillOptions) {
  const inWindow = ([low, high]: DrillPositionBounds) => windowNotes(root, preset.scale, tuning, low, high);
  if (preset.position === "FixedWindow5To8") return inWindow(fixedBounds(options));

  const pinnedLetter = pinnedCagedLetter(preset.position);
  if (pinnedLetter) {
    const positions = cagedPositions(root, preset.scale, tuning);
    const pinned = positions.find((item) => item.id === positionId && item.id.startsWith(`${pinnedLetter}:`))
      ?? positions.find((item) => item.id.startsWith(`${pinnedLetter}:`));
    if (pinned) return pinned.frets.flatMap((row, string) => row.map((fret) => spot(tuning, string, fret)));
    return inWindow(requestedBounds(bounds, options));
  }

  const explicit3nps = preset.position === "ThreeNotesPerString";
  const follows3nps = preset.position === defaultDrillPosition && /^\d+$/.test(positionId);
  // The Theory board may show a seven-tone substitute for a non-seven-tone
  // scale. In a drill that would change the notes being taught.
  if (explicit3nps && !supportsDrill3nps(preset)) return [];
  if (follows3nps && !supportsDrill3nps(preset)) return inWindow(requestedBounds(bounds, options));

  const positions = explicit3nps || follows3nps
    ? threeNotePositions(root, preset.scale, tuning)
    : cagedPositions(root, preset.scale, tuning);
  const exact = positions.find((item) => item.id === positionId);
  const [low, high] = requestedBounds(bounds, options);
  if (!explicit3nps && bounds && (!exact || exact.frets.some((row) => row.some((fret) => fret < low || fret > high)))) {
    // IDs can differ when the selected board and exercise use different scales.
    // Keep the region the player chose and filter by the exercise scale.
    return inWindow([low, high]);
  }
  const position = exact ?? positions[0];
  if (!position) return explicit3nps ? [] : inWindow([low, high]);
  return position.frets.flatMap((row, string) => row.map((fret) => spot(tuning, string, fret)));
}

function rollingFourths(notes: DrillNote[]) {
  const positions = new Map(notes.map((note) => [note.string * (MAX_FRET + 1) + note.fret, note]));
  const pairs = [...notes].sort((a, b) => a.string - b.string || a.fret - b.fret).flatMap((note) => {
    // Open strings cannot be fretted with a rolling finger. The B/G pair
    // also is not a fourth at the same fret in standard tuning.
    const next = positions.get((note.string + 1) * (MAX_FRET + 1) + note.fret);
    return note.fret > 0 && next && next.midi - note.midi === 5 ? [[note, next]] : [];
  });
  return [...pairs, ...pairs.slice(0, -1).reverse().map(([low, high]) => [high, low])].flat();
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
    const chords = notes.flatMap((_, index) => index + intervals[intervals.length - 1] < notes.length
      ? [intervals.map((step) => notes[index + step])] : []);
    const descending = pattern.endsWith("Down");
    if (descending) chords.reverse();
    return chords.flatMap((chord, index) => {
      const reverse = pattern.includes("Alt") ? index % 2 === (descending ? 0 : 1) : descending;
      return reverse ? chord.reverse() : chord;
    });
  }
  return upDown(notes);
}

function fiveShapesChain(root: number, scale: ScaleId, tuning: number[]): Group[] {
  const positions = cagedPositions(root, scale, tuning);
  const picked = cagedShapeMeta.flatMap((meta) => {
    const candidates = positions.filter((item) => item.id.startsWith(`${meta.letter}:`));
    if (!candidates.length) return [];
    const chosen = candidates.reduce((best, item) =>
      Math.min(...item.frets.flat()) < Math.min(...best.frets.flat()) ? item : best);
    const frets = chosen.frets.flat();
    return frets.length ? [{ meta, start: Math.min(...frets), frets: chosen.frets }] : [];
  }).sort((a, b) => a.start - b.start);

  if (picked.length) {
    return picked.flatMap((entry, index) => {
      const spots = entry.frets.flatMap((row, string) => row.map((fret) => spot(tuning, string, fret)));
      const notes = ordered(spots);
      const directed = index % 2 === 1 ? [...notes].reverse() : notes;
      return directed.map((note, noteIndex) => ({
        notes: [note],
        marker: noteIndex === 0 ? `${entry.meta.solfege}(${entry.meta.letter})` : undefined,
      }));
    });
  }

  const windows: DrillPositionBounds[] = [[0, 3], [3, 6], [6, 9], [9, 12], [12, 15]];
  return windows.flatMap(([low, high], index) => {
    const notes = ordered(windowNotes(root, scale, tuning, low, high));
    const directed = index % 2 === 1 ? [...notes].reverse() : notes;
    return directed.map((note, noteIndex) => ({
      notes: [note],
      marker: noteIndex === 0 ? `${low}–${high}品` : undefined,
    }));
  });
}

export function resolveDrillShape(
  preset: Preset,
  root: number,
  tuning: number[],
  positionId: string,
  bounds?: DrillPositionBounds,
): { letter: CagedShapeLetter; bounds: DrillPositionBounds } | null {
  if (!usesDrillPosition(preset) || preset.position === "FixedWindow5To8" || preset.position === "ThreeNotesPerString") return null;
  if (preset.position === defaultDrillPosition && /^\d+$/.test(positionId)) return null;
  const positions = cagedPositions(root, preset.scale, tuning);
  if (!positions.length) return null;
  const pinned = pinnedCagedLetter(preset.position);
  if (pinned) {
    const chosen = positions.find((item) => item.id === positionId && item.id.startsWith(`${pinned}:`))
      ?? positions.find((item) => item.id.startsWith(`${pinned}:`));
    if (!chosen) return null;
    const frets = chosen.frets.flat();
    return frets.length ? { letter: pinned, bounds: [Math.min(...frets), Math.max(...frets)] } : null;
  }
  const exact = positions.find((item) => item.id === positionId);
  const byLetter = /^[CAGED](?::|$)/.test(positionId)
    ? positions.find((item) => item.id.startsWith(`${positionId[0]}:`))
    : undefined;
  const chosen = exact ?? byLetter ?? (bounds
    ? positions.reduce((best, item) => {
      const frets = item.frets.flat();
      const mid = (Math.min(...frets) + Math.max(...frets)) / 2;
      const bestFrets = best.frets.flat();
      const bestMid = (Math.min(...bestFrets) + Math.max(...bestFrets)) / 2;
      const target = (bounds[0] + bounds[1]) / 2;
      return Math.abs(mid - target) < Math.abs(bestMid - target) ? item : best;
    })
    : positions[0]);
  if (!chosen) return null;
  const letter = chosen.id[0] as CagedShapeLetter;
  const frets = chosen.frets.flat();
  return frets.length ? { letter, bounds: [Math.min(...frets), Math.max(...frets)] } : null;
}

export function drillWindow(preset: Preset, root: number, tuning: number[], positionId: string, bounds?: DrillPositionBounds, options?: DrillOptions): DrillPositionBounds {
  if (preset.position === "FixedWindow5To8") return fixedBounds(options);
  if (preset.position !== defaultDrillPosition || !positionId) return fixedBounds(options);
  const frets = bounds ?? positionNotes(preset, root, tuning, positionId, bounds, options).map((note) => note.fret);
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
    groups = single([...ascending, ...ascending.slice().reverse()]);
  } else if (preset.pattern.startsWith("Slide")) {
    groups = slideHighway(preset, root, tuning);
  } else if (preset.pattern.startsWith("DoubleStop")) {
    groups = doubleStops(preset.pattern, root, preset.scale, tuning);
  } else if (preset.pattern === "CagedFiveShapesChain") {
    groups = fiveShapesChain(root, preset.scale, tuning);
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
    const spots = positionNotes(preset, root, tuning, positionId, bounds, options);
    const notes = ordered(spots);
    const rolling = preset.pattern === "Skip4thParallel";
    const sequence = rolling ? rollingFourths(spots) : patterned(notes, preset.pattern);
    groups = single(sequence);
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

// Play and save the same 4/4 bars. Missing cells in the final bar are
// explicit rests, not a short loop that advances the downbeat.
export function drillTimeline(preset: Preset, steps: DrillStep[]): DrillStep[] {
  const columns = 4 * preset.subdivision;
  const missing = (columns - steps.length % columns) % columns;
  if (!missing) return steps;
  return [...steps, ...Array.from({ length: missing }, (_, index): DrillStep => ({
    notes: [], accent: false, beat: (steps.length + index) % preset.subdivision === 0,
  }))];
}

export function drillPlaybackRange(preset: Preset, steps: DrillStep[], range?: readonly [number, number] | null) {
  const timeline = drillTimeline(preset, steps);
  const perBar = 4 * preset.subdivision;
  const first = range ? range[0] * perBar : 0;
  return { first, perBar, sequence: range ? timeline.slice(first, (range[1] + 1) * perBar) : timeline };
}

export function drillScore(preset: Preset, root: number, tuning: number[], bpm: number, steps: DrillStep[]): Score {
  const columns = 4 * preset.subdivision;
  const bars: TabBar[] = [];
  for (const [index, event] of drillTimeline(preset, steps).entries()) {
    const column = index % columns;
    if (column === 0) bars.push({
      ColumnCount: columns, Notes: [], ColumnMetas: [],
      Marker: event.key !== undefined ? pitchNames[event.key] : event.marker,
    });
    const bar = bars[bars.length - 1];
    if (!bar.Marker && event.marker) bar.Marker = event.marker;
    for (const note of event.notes) {
      bar.Notes.push({ StringIndex: 5 - note.string, Column: column, Fret: String(note.fret), LinkToNext: event.slide ? "Slide" : undefined });
    }
    bar.ColumnMetas.push({ Column: column, IsRest: !event.notes.length, Accent: event.accent,
      Duration: preset.subdivision === 4 ? 16 : 8, TupletGroup: preset.subdivision === 3 ? 3 : undefined });
  }
  return {
    Title: preset.title, Category: "指弹", Bpm: bpm, OriginalKey: pitchNames[root], Lines: [],
    TabSections: [{ Title: preset.title, TimeSignature: "4/4", ColumnsPerBar: columns, OpenStringMidi: tuning,
      ShowRhythmStems: true, Bars: bars }],
  };
}
