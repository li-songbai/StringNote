import catalog from "./theory-drill-presets.json";
import { cagedPositions, MAX_FRET, pitchClass, pitchNames, scalePitches, scales, threeNotePositions, type ScaleId } from "./theory";
import { compileLickSteps, getLickBackingBars, isLickPattern, type LickExpression, type LickBackingBar } from "./theory-licks";
import type { Score } from "./score";
import type { TabBar } from "./tab";

export type { LickBackingBar };
export type DrillFeel = "straight" | "shuffle";
export type DrillKind = "drill" | "lick";
type Preset = Omit<(typeof catalog)[number], "scale" | "feel" | "kind"> & {
  scale: ScaleId;
  feel?: DrillFeel;
  kind?: DrillKind;
};
export const drillPresets = catalog as Preset[];
export function isLickPreset(preset: Pick<Preset, "kind" | "pattern">): boolean {
  return preset.kind === "lick" || isLickPattern(preset.pattern);
}
export function drillBackingBars(preset: Pick<Preset, "pattern">, root: number): LickBackingBar[] {
  return getLickBackingBars(preset.pattern, root);
}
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
export type DrillRecipe = Partial<Pick<Preset, "position" | "subdivision" | "accent" | "feel">>;

// The catalogue defines the teaching default. A deliberate UI override is shared
// by the realtime drill and printable workbook rather than re-created there.
export function resolveDrillPreset(preset: Preset, recipe?: DrillRecipe, boardScale?: ScaleId): Preset {
  const scale = followsBoardScale(preset) && boardScale && boardScale !== "chromatic" ? boardScale : preset.scale;
  const merged = { ...preset, scale, ...recipe };
  if (merged.subdivision !== 2 && merged.feel === "shuffle") merged.feel = "straight";
  return merged;
}

export function usesDrillPosition(preset: Preset) {
  return !/^(?:Slide|DoubleStop|CagedFiveShapes|Sweep|TriadNeck|Lick)/.test(preset.pattern);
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
  const label = preset.pattern.startsWith("DoubleStop") ? "双音弦位"
    : preset.pattern.startsWith("Sweep5") ? "五弦扫拨"
    : preset.pattern.startsWith("Sweep") ? "三弦扫拨"
    : preset.pattern.startsWith("TriadNeck") ? "三和弦转位"
    : preset.pattern.startsWith("Lick") ? "实战乐句"
    : "滑音路径";
  return {
    kind: "notes",
    keys,
    label,
  };
}

export function supportsDrill3nps(preset: Preset) {
  return usesDrillPosition(preset)
    && !/^(?:Circle|Spider|Legato124|LegatoTrill|PalmMute|Sweep|TriadNeck|Lick)/.test(preset.pattern)
    && scales[preset.scale].intervals.length === 7;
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
export type DrillLink = "HammerOn" | "PullOff" | "Slide";
export type DrillPickDirection = "down" | "up" | "hammer" | "pull";
type Group = LickExpression & {
  heldFrom?: number;
  notes: DrillNote[];
  key?: number;
  nextKey?: number;
  slide?: boolean;
  link?: DrillLink;
  palmMute?: boolean;
  pick?: DrillPickDirection;
  marker?: string;
  shape?: CagedShapeLetter;
};
export type DrillStep = Group & { accent: boolean; beat: boolean };

export function drillPickDirection(
  preset: Pick<Preset, "pattern">,
  stepIndex: number,
  step?: Pick<DrillStep, "pick" | "notes">,
): DrillPickDirection | undefined {
  if (step && (!step.notes.length || step.notes.length > 1)) return undefined;
  if (step?.pick) return step.pick;
  if (stepIndex < 0 || preset.pattern.startsWith("DoubleStop")) return undefined;
  return stepIndex % 2 === 0 ? "down" : "up";
}

/** Exact beat offsets [startBeat, endBeat] for a step, supporting 2:1 Shuffle when subdivision === 2. */
export function drillStepBeatBounds(
  index: number,
  subdivision: number,
  feel?: DrillFeel,
): readonly [number, number] {
  if (feel === "shuffle" && subdivision === 2) {
    const beat = Math.floor(index / 2);
    return index % 2 === 0 ? [beat, beat + 2 / 3] : [beat + 2 / 3, beat + 1];
  }
  return [index / subdivision, (index + 1) / subdivision];
}

export function drillFingerLabel(
  fret: number,
  anchorFret: number,
  stringFrets?: readonly number[],
): string {
  if (fret === 0) return "0";
  if (stringFrets && stringFrets.length === 3) {
    const idx = stringFrets.indexOf(fret);
    if (idx === 0) return "1";
    if (idx === 2) return "4";
    if (idx === 1) {
      const lowGap = stringFrets[1] - stringFrets[0];
      const highGap = stringFrets[2] - stringFrets[1];
      if (lowGap === 1) return "2";
      if (highGap === 1) return "3";
      return "2";
    }
  }
  const delta = fret - Math.max(1, anchorFret);
  if (delta <= 0) return "1";
  if (delta === 1) return "2";
  if (delta === 2) return "3";
  return "4";
}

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
        shape: entry.meta.letter,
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

function byStringMap(notes: DrillNote[]): Map<number, DrillNote[]> {
  const map = new Map<number, DrillNote[]>();
  for (const note of notes) {
    const list = map.get(note.string) ?? [];
    if (!list.some((item) => item.fret === note.fret)) list.push(note);
    map.set(note.string, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.fret - b.fret);
  return map;
}

function legato124(tuning: number[], start: number): Group[] {
  const result: Group[] = [];
  for (const midOffset of [1, 2]) {
    for (let string = 0; string < tuning.length; string++) {
      const n0 = spot(tuning, string, start);
      const n1 = spot(tuning, string, start + midOffset);
      const n2 = spot(tuning, string, start + 3);
      result.push(
        { notes: [n0], link: "HammerOn", pick: "down", marker: string === 0 ? (midOffset === 1 ? "1-2-4" : "1-3-4") : undefined },
        { notes: [n1], link: "HammerOn", pick: "hammer" },
        { notes: [n2], pick: "hammer" },
        { notes: [n2], link: "PullOff", pick: "down" },
        { notes: [n1], link: "PullOff", pick: "pull" },
        { notes: [n0], pick: "pull" },
      );
    }
  }
  return result;
}

function legatoTrill34(tuning: number[], start: number): Group[] {
  const result: Group[] = [];
  for (let string = 0; string < tuning.length; string++) {
    const f1 = spot(tuning, string, start + 1);
    const f2 = spot(tuning, string, start + 2);
    const f3 = spot(tuning, string, start + 3);
    result.push(
      { notes: [f2], link: "HammerOn", pick: "down", marker: string === 0 ? "3-4 颤音" : undefined },
      { notes: [f3], link: "PullOff", pick: "hammer" },
      { notes: [f2], link: "HammerOn", pick: "pull" },
      { notes: [f3], pick: "hammer" },
      { notes: [f1], link: "HammerOn", pick: "down", marker: string === 0 ? "2-4 颤音" : undefined },
      { notes: [f3], link: "PullOff", pick: "hammer" },
      { notes: [f1], link: "HammerOn", pick: "pull" },
      { notes: [f3], pick: "hammer" },
    );
  }
  return result;
}

function legato3nps(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const strings = [...byStr.keys()].sort((a, b) => a - b);
  const up: Group[] = [];
  for (const s of strings) {
    const row = byStr.get(s) ?? [];
    row.forEach((note, idx) => {
      up.push({
        notes: [note],
        link: idx < row.length - 1 ? "HammerOn" : undefined,
        pick: idx === 0 ? "down" : "hammer",
      });
    });
  }
  const down: Group[] = [];
  for (const s of [...strings].reverse()) {
    const row = [...(byStr.get(s) ?? [])].reverse();
    row.forEach((note, idx) => {
      down.push({
        notes: [note],
        link: idx < row.length - 1 ? "PullOff" : undefined,
        pick: idx === 0 ? "down" : "pull",
      });
    });
  }
  return [...up, ...down];
}

function legato3npsSeq6(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const strings = [...byStr.keys()].sort((a, b) => a - b).filter((s) => (byStr.get(s)?.length ?? 0) >= 3);
  if (strings.length < 2) return legato3nps(spots);
  const result: Group[] = [];
  for (let i = 0; i < strings.length - 1; i++) {
    const lo = byStr.get(strings[i])!;
    const hi = byStr.get(strings[i + 1])!;
    result.push(
      { notes: [lo[0]], link: "HammerOn", pick: "down" },
      { notes: [lo[1]], link: "HammerOn", pick: "hammer" },
      { notes: [lo[2]], pick: "hammer" },
      { notes: [hi[0]], pick: "up" },
      { notes: [lo[2]], link: "PullOff", pick: "down" },
      { notes: [lo[1]], pick: "pull" },
    );
  }
  for (let i = strings.length - 1; i > 0; i--) {
    const hi = byStr.get(strings[i])!;
    const lo = byStr.get(strings[i - 1])!;
    result.push(
      { notes: [hi[2]], link: "PullOff", pick: "down" },
      { notes: [hi[1]], link: "PullOff", pick: "pull" },
      { notes: [hi[0]], pick: "pull" },
      { notes: [lo[2]], pick: "up" },
      { notes: [hi[0]], link: "HammerOn", pick: "down" },
      { notes: [hi[1]], pick: "hammer" },
    );
  }
  return result;
}

function legatoPentRoll(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const strings = [...byStr.keys()].sort((a, b) => a - b).filter((s) => (byStr.get(s)?.length ?? 0) >= 2);
  if (strings.length < 2) return single(upDown(ordered(spots)));
  const result: Group[] = [];
  for (let i = 0; i < strings.length - 1; i++) {
    const lo = byStr.get(strings[i])!;
    const hi = byStr.get(strings[i + 1])!;
    const a = lo[0], b = lo[lo.length - 1], c = hi[0], d = hi[hi.length - 1];
    result.push(
      { notes: [a], link: "HammerOn", pick: "down" },
      { notes: [b], pick: "hammer" },
      { notes: [c], link: "HammerOn", pick: "down" },
      { notes: [d], pick: "hammer" },
    );
  }
  for (let i = strings.length - 1; i > 0; i--) {
    const hi = byStr.get(strings[i])!;
    const lo = byStr.get(strings[i - 1])!;
    const d = hi[hi.length - 1], c = hi[0], b = lo[lo.length - 1], a = lo[0];
    result.push(
      { notes: [d], link: "PullOff", pick: "down" },
      { notes: [c], pick: "pull" },
      { notes: [b], link: "PullOff", pick: "down" },
      { notes: [a], pick: "pull" },
    );
  }
  return result;
}

function legatoBluesShuffle(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const strings = [...byStr.keys()].sort((a, b) => a - b);
  const up: Group[] = [];
  for (const s of strings) {
    const row = byStr.get(s) ?? [];
    row.forEach((note, idx) => {
      up.push({
        notes: [note],
        link: idx < row.length - 1 ? "HammerOn" : undefined,
        pick: idx === 0 ? "down" : "hammer",
      });
    });
  }
  const down: Group[] = [];
  for (const s of [...strings].reverse()) {
    const row = [...(byStr.get(s) ?? [])].reverse();
    row.forEach((note, idx) => {
      down.push({
        notes: [note],
        link: idx < row.length - 1 ? "PullOff" : undefined,
        pick: idx === 0 ? "down" : "pull",
      });
    });
  }
  return [...up, ...down];
}

function stringSkipPent(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const result: DrillNote[] = [];
  for (let s = 0; s + 2 < 6; s++) {
    const lo = byStr.get(s) ?? [];
    const hi = byStr.get(s + 2) ?? [];
    if (lo.length >= 2 && hi.length >= 2) result.push(lo[0], lo[lo.length - 1], hi[0], hi[hi.length - 1]);
  }
  for (let s = 5; s - 2 >= 0; s--) {
    const hi = byStr.get(s) ?? [];
    const lo = byStr.get(s - 2) ?? [];
    if (hi.length >= 2 && lo.length >= 2) result.push(hi[hi.length - 1], hi[0], lo[lo.length - 1], lo[0]);
  }
  return single(result.length ? result : upDown(ordered(spots)));
}

function stringSkipTriad(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const result: DrillNote[] = [];
  const triplets: [number, number, number][] = [[0, 2, 4], [1, 3, 5]];
  for (const [s0, s1, s2] of triplets) {
    const r0 = byStr.get(s0) ?? [], r1 = byStr.get(s1) ?? [], r2 = byStr.get(s2) ?? [];
    if (!r0.length || !r1.length || !r2.length) continue;
    result.push(r0[0], r1[0], r2[0]);
    if (r0.length > 1 || r1.length > 1 || r2.length > 1) {
      result.push(r0[r0.length - 1], r1[r1.length - 1], r2[r2.length - 1]);
    }
  }
  for (const [s2, s1, s0] of [[5, 3, 1], [4, 2, 0]] as const) {
    const r2 = byStr.get(s2) ?? [], r1 = byStr.get(s1) ?? [], r0 = byStr.get(s0) ?? [];
    if (!r2.length || !r1.length || !r0.length) continue;
    result.push(r2[r2.length - 1], r1[r1.length - 1], r0[r0.length - 1]);
    if (r2.length > 1 || r1.length > 1 || r0.length > 1) {
      result.push(r2[0], r1[0], r0[0]);
    }
  }
  return single(result.length ? result : upDown(ordered(spots)));
}

function findTriadVoicingsOnStrings(
  chordRoot: number,
  intervals: readonly number[],
  tuning: number[],
  strings: readonly [number, number, number],
  maxSpan = 4,
): { notes: [DrillNote, DrillNote, DrillNote]; inversion: number; minFret: number }[] {
  const pcs = intervals.map((step) => pitchClass(chordRoot + step));
  const [s0, s1, s2] = strings;
  const out: { notes: [DrillNote, DrillNote, DrillNote]; inversion: number; minFret: number }[] = [];
  for (let f0 = 0; f0 <= MAX_FRET; f0++) {
    const n0 = spot(tuning, s0, f0);
    const idx0 = pcs.indexOf(pitchClass(n0.midi));
    if (idx0 < 0) continue;
    const pc1 = pcs[(idx0 + 1) % pcs.length];
    const pc2 = pcs[(idx0 + 2) % pcs.length];
    // Find closest ascending chord tone on s1 above n0
    let n1: DrillNote | undefined;
    for (let f1 = Math.max(0, f0 - maxSpan); f1 <= Math.min(MAX_FRET, f0 + maxSpan); f1++) {
      const cand = spot(tuning, s1, f1);
      if (cand.midi > n0.midi && pitchClass(cand.midi) === pc1 && cand.midi - n0.midi <= 7) {
        n1 = cand;
        break;
      }
    }
    if (!n1) continue;
    let n2: DrillNote | undefined;
    for (let f2 = Math.max(0, Math.min(f0, n1.fret) - maxSpan); f2 <= Math.min(MAX_FRET, Math.max(f0, n1.fret) + maxSpan); f2++) {
      const cand = spot(tuning, s2, f2);
      if (cand.midi > n1.midi && pitchClass(cand.midi) === pc2 && cand.midi - n1.midi <= 7) {
        n2 = cand;
        break;
      }
    }
    if (!n2) continue;
    const frets = [n0.fret, n1.fret, n2.fret];
    if (Math.max(...frets) - Math.min(...frets) <= maxSpan) {
      out.push({ notes: [n0, n1, n2], inversion: idx0, minFret: Math.min(...frets) });
    }
  }
  return out.sort((a, b) => a.minFret - b.minFret || a.notes[0].midi - b.notes[0].midi);
}

function sweep3String(root: number, tuning: number[], minorNeoclassical: boolean): Group[] {
  const chords: { chordRoot: number; intervals: readonly number[]; label: string }[] = minorNeoclassical
    ? [
      { chordRoot: root, intervals: [0, 3, 7], label: `${pitchNames[root]}m` },
      { chordRoot: pitchClass(root + 11), intervals: [0, 3, 6], label: `${pitchNames[pitchClass(root + 11)]}°` },
    ]
    : [{ chordRoot: root, intervals: [0, 4, 7], label: pitchNames[root] }];

  const result: Group[] = [];
  for (const chord of chords) {
    const voicings = findTriadVoicingsOnStrings(chord.chordRoot, chord.intervals, tuning, [3, 4, 5], 4);
    const pcs = chord.intervals.map((step) => pitchClass(chord.chordRoot + step));
    const shapes: { n3: DrillNote; n2: DrillNote; n1Lo: DrillNote; n1Hi: DrillNote }[] = [];
    for (const v of voicings) {
      const [n3, n2, n1Lo] = v.notes;
      const idxTop = pcs.indexOf(pitchClass(n1Lo.midi));
      const nextPc = pcs[(idxTop + 1) % pcs.length];
      let n1Hi: DrillNote | undefined;
      for (let f = n1Lo.fret + 1; f <= Math.min(MAX_FRET, n1Lo.fret + 5); f++) {
        if (pitchClass(tuning[5] + f) === nextPc) {
          n1Hi = spot(tuning, 5, f);
          break;
        }
      }
      if (n1Hi) shapes.push({ n3, n2, n1Lo, n1Hi });
    }
    const chosen = shapes.slice(0, minorNeoclassical ? 2 : 3);
    for (const [idx, shape] of chosen.entries()) {
      result.push(
        { notes: [shape.n3], pick: "down", marker: idx === 0 ? chord.label : undefined },
        { notes: [shape.n2], pick: "down" },
        { notes: [shape.n1Lo], link: "HammerOn", pick: "down" },
        { notes: [shape.n1Hi], link: "PullOff", pick: "hammer" },
        { notes: [shape.n1Lo], pick: "pull" },
        { notes: [shape.n2], pick: "up" },
      );
    }
  }
  return result.length ? result : single(upDown(ordered(windowNotes(root, minorNeoclassical ? "harmonic_minor" : "major", tuning, 5, 8))));
}

function sweep5String(root: number, tuning: number[]): Group[] {
  const chords: { chordRoot: number; intervals: readonly number[]; label: string }[] = [
    { chordRoot: root, intervals: [0, 3, 7], label: `${pitchNames[root]}m` },
    { chordRoot: pitchClass(root + 8), intervals: [0, 4, 7], label: pitchNames[pitchClass(root + 8)] },
    { chordRoot: pitchClass(root + 5), intervals: [0, 3, 7], label: `${pitchNames[pitchClass(root + 5)]}m` },
    { chordRoot: pitchClass(root + 7), intervals: [0, 4, 7], label: pitchNames[pitchClass(root + 7)] },
  ];
  const result: Group[] = [];
  for (const chord of chords) {
    const pcs = new Set(chord.intervals.map((step) => pitchClass(chord.chordRoot + step)));
    let best: DrillNote[] | null = null;
    let bestScore = Infinity;
    for (let f1 = 1; f1 <= MAX_FRET - 3; f1++) {
      if (pitchClass(tuning[1] + f1) !== chord.chordRoot) continue;
      // Look for classic 5-string A-shape/C-shape triad box within [f1 - 3, f1 + 5]
      const n1Lo = spot(tuning, 1, f1);
      const n1Hi = Array.from({ length: 5 }, (_, d) => f1 + d + 1)
        .filter((f) => f <= MAX_FRET && pcs.has(pitchClass(tuning[1] + f)))
        .map((f) => spot(tuning, 1, f))[0];
      if (!n1Hi) continue;
      const boxMin = Math.max(0, f1 - 2);
      const boxMax = Math.min(MAX_FRET, f1 + 4);
      const pickClosest = (str: number, minMidi: number) => {
        let chosen: DrillNote | undefined;
        for (let f = boxMin; f <= boxMax; f++) {
          const cand = spot(tuning, str, f);
          if (cand.midi > minMidi && pcs.has(pitchClass(cand.midi))) {
            chosen = cand;
            break;
          }
        }
        return chosen;
      };
      const n2 = pickClosest(2, n1Hi.midi);
      const n3 = n2 ? pickClosest(3, n2.midi) : undefined;
      const n4 = n3 ? pickClosest(4, n3.midi) : undefined;
      const n5Lo = n4 ? pickClosest(5, n4.midi) : undefined;
      const n5Hi = n5Lo
        ? Array.from({ length: 5 }, (_, d) => n5Lo.fret + d + 1)
          .filter((f) => f <= MAX_FRET && pcs.has(pitchClass(tuning[5] + f)))
          .map((f) => spot(tuning, 5, f))[0]
        : undefined;
      if (n2 && n3 && n4 && n5Lo && n5Hi) {
        const span = Math.max(n1Lo.fret, n1Hi.fret, n2.fret, n3.fret, n4.fret, n5Lo.fret, n5Hi.fret)
          - Math.min(n1Lo.fret, n2.fret, n3.fret, n4.fret, n5Lo.fret);
        const score = span * 10 + Math.abs(f1 - 7);
        if (score < bestScore) {
          bestScore = score;
          best = [n1Lo, n1Hi, n2, n3, n4, n5Lo, n5Hi];
        }
      }
    }
    if (best) {
      const [n1Lo, n1Hi, n2, n3, n4, n5Lo, n5Hi] = best;
      result.push(
        { notes: [n1Lo], link: "HammerOn", pick: "down", marker: chord.label },
        { notes: [n1Hi], pick: "hammer" },
        { notes: [n2], pick: "down" },
        { notes: [n3], pick: "down" },
        { notes: [n4], pick: "down" },
        { notes: [n5Lo], link: "HammerOn", pick: "down" },
        { notes: [n5Hi], link: "PullOff", pick: "hammer" },
        { notes: [n5Lo], pick: "pull" },
        { notes: [n4], pick: "up" },
        { notes: [n3], pick: "up" },
        { notes: [n2], pick: "up" },
        { notes: [n1Hi], link: "PullOff", pick: "up" },
      );
    }
  }
  return result.length ? result : sweep3String(root, tuning, true);
}

function palmMuteGallop(root: number, tuning: number[], start: number): Group[] {
  const low = Math.max(0, Math.min(MAX_FRET - 3, start));
  const high = Math.min(MAX_FRET, low + 3);
  const scaleNotes = ordered(windowNotes(root, "natural_minor", tuning, low, high));
  const pedal = scaleNotes.find((note) => pitchClass(note.midi) === root) ?? scaleNotes[0] ?? spot(tuning, 0, low);
  const melody = scaleNotes.filter((note) => note.midi > pedal.midi).slice(0, 6);
  const pool = melody.length >= 2 ? melody : scaleNotes.slice(0, 6);
  const targets = pool.length >= 2 ? [...pool, ...pool.slice(1, -1).reverse()] : [pedal];
  const result: Group[] = [];
  for (const target of targets) {
    result.push(
      { notes: [pedal], palmMute: true, pick: "down" },
      { notes: [] },
      { notes: [pedal], palmMute: true, pick: "down" },
      { notes: [pedal], palmMute: true, pick: "up" },
      { notes: [target], palmMute: false, pick: "down" },
      { notes: [] },
      { notes: [pedal], palmMute: true, pick: "down" },
      { notes: [pedal], palmMute: true, pick: "up" },
    );
  }
  return result;
}

function modeFeature(notes: DrillNote[], root: number, scale: ScaleId): Group[] {
  if (notes.length < 4) return single(upDown(notes));
  const featurePcs = new Set(
    (scale === "dorian" ? [3, 9] : scale === "mixolydian" ? [4, 10] : scale === "lydian" ? [6, 7] : [0, 7])
      .map((step) => pitchClass(root + step)),
  );
  const motif: DrillNote[] = [];
  for (let i = 0; i + 3 < notes.length; i++) {
    const cell = [notes[i], notes[i + 1], notes[i + 2], notes[i + 3]];
    const hasFeature = cell.some((n) => featurePcs.has(pitchClass(n.midi)));
    if (hasFeature) motif.push(cell[0], cell[2], cell[1], cell[3]);
    else motif.push(cell[0], cell[1], cell[2], cell[1]);
  }
  const desc: DrillNote[] = [];
  const rev = [...notes].reverse();
  for (let i = 0; i + 3 < rev.length; i++) {
    desc.push(rev[i], rev[i + 2], rev[i + 1], rev[i + 3]);
  }
  return single([...motif, ...desc]);
}

function triadNeck(root: number, tuning: number[], minor: boolean, strings: readonly [number, number, number]): Group[] {
  const intervals = minor ? [0, 3, 7] : [0, 4, 7];
  const voicings = findTriadVoicingsOnStrings(root, intervals, tuning, strings, 4);
  if (!voicings.length) return single(upDown(ordered(windowNotes(root, minor ? "natural_minor" : "major", tuning, 5, 8))));
  const invNames = ["原位", "一转", "二转"];
  const up = voicings.flatMap((v) => v.notes.map((note, idx) => ({
    notes: [note],
    marker: idx === 0 ? invNames[v.inversion] : undefined,
  })));
  const down = [...voicings].reverse().slice(1).flatMap((v) => [...v.notes].reverse().map((note, idx) => ({
    notes: [note],
    marker: idx === 0 ? invNames[v.inversion] : undefined,
  })));
  return [...up, ...down];
}

function enclosureTriad(spots: DrillNote[], root: number, tuning: number[]): Group[] {
  const triadPcs = new Set([0, 4, 7].map((step) => pitchClass(root + step)));
  const targets = ordered(spots).filter((note) => triadPcs.has(pitchClass(note.midi)));
  if (!targets.length) return single(upDown(ordered(spots)));
  const nearSpot = (target: DrillNote, semiOffset: number): DrillNote => {
    const midi = target.midi + semiOffset;
    const sameFret = midi - tuning[target.string];
    if (sameFret >= 0 && sameFret <= MAX_FRET && Math.abs(sameFret - target.fret) <= 3) {
      return spot(tuning, target.string, sameFret);
    }
    let best = target;
    let bestDist = Infinity;
    for (let s = Math.max(0, target.string - 1); s <= Math.min(tuning.length - 1, target.string + 1); s++) {
      const f = midi - tuning[s];
      if (f < 0 || f > MAX_FRET) continue;
      const dist = Math.abs(f - target.fret) + Math.abs(s - target.string) * 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = spot(tuning, s, f);
      }
    }
    return best;
  };
  const seq = [...targets, ...targets.slice(1, -1).reverse()];
  return seq.flatMap((target) => [
    { notes: [nearSpot(target, 2)] },
    { notes: [nearSpot(target, 1)] },
    { notes: [nearSpot(target, -1)] },
    { notes: [target] },
  ]);
}

function sextuplet3nps(spots: DrillNote[]): Group[] {
  const byStr = byStringMap(spots);
  const strings = [...byStr.keys()].sort((a, b) => a - b).filter((s) => (byStr.get(s)?.length ?? 0) >= 3);
  if (strings.length < 2) return single(upDown(ordered(spots)));
  const result: DrillNote[] = [];
  for (let i = 0; i < strings.length - 1; i++) {
    result.push(...byStr.get(strings[i])!.slice(0, 3), ...byStr.get(strings[i + 1])!.slice(0, 3));
  }
  for (let i = strings.length - 1; i > 0; i--) {
    result.push(...byStr.get(strings[i])!.slice(0, 3).reverse(), ...byStr.get(strings[i - 1])!.slice(0, 3).reverse());
  }
  return single(result);
}

export function generateDrill(preset: Preset, root: number, tuning: number[], positionId = "", bounds?: DrillPositionBounds, options?: DrillOptions): DrillStep[] {
  let groups: (Group & { accent?: boolean })[];
  if (isLickPattern(preset.pattern)) {
    groups = compileLickSteps(preset.pattern, root, tuning, options?.fixedWindowStartFret);
  } else if (preset.pattern.startsWith("Spider")) {
    const [start] = drillWindow(preset, root, tuning, positionId, bounds, options);
    const frets = (preset.pattern.endsWith("1324") ? [0, 2, 1, 3] : [0, 1, 2, 3]).map((fret) => start + fret);
    const ascending = tuning.flatMap((_, string) => frets.map((fret) => spot(tuning, string, fret)));
    groups = single([...ascending, ...ascending.slice().reverse()]);
  } else if (preset.pattern === "Legato124") {
    const [start] = drillWindow(preset, root, tuning, positionId, bounds, options);
    groups = legato124(tuning, start);
  } else if (preset.pattern === "LegatoTrill34") {
    const [start] = drillWindow(preset, root, tuning, positionId, bounds, options);
    groups = legatoTrill34(tuning, start);
  } else if (preset.pattern === "PalmMuteGallop") {
    const [start] = drillWindow(preset, root, tuning, positionId, bounds, options);
    groups = palmMuteGallop(root, tuning, start);
  } else if (preset.pattern === "Sweep3StringMaj" || preset.pattern === "Sweep3StringMin") {
    groups = sweep3String(root, tuning, preset.pattern === "Sweep3StringMin");
  } else if (preset.pattern === "Sweep5String") {
    groups = sweep5String(root, tuning);
  } else if (preset.pattern === "TriadNeck123" || preset.pattern === "TriadNeck234") {
    groups = triadNeck(root, tuning, preset.pattern === "TriadNeck234", preset.pattern === "TriadNeck123" ? [3, 4, 5] : [2, 3, 4]);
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
    if (preset.pattern === "Legato3nps") groups = legato3nps(spots);
    else if (preset.pattern === "Legato3npsSeq6") groups = legato3npsSeq6(spots);
    else if (preset.pattern === "LegatoPentRoll") groups = legatoPentRoll(spots);
    else if (preset.pattern === "LegatoBluesShuffle") groups = legatoBluesShuffle(spots);
    else if (preset.pattern === "StringSkipPent") groups = stringSkipPent(spots);
    else if (preset.pattern === "StringSkipTriad") groups = stringSkipTriad(spots);
    else if (preset.pattern === "ModeFeature") groups = modeFeature(ordered(spots), root, preset.scale);
    else if (preset.pattern === "EnclosureTriad") groups = enclosureTriad(spots, root, tuning);
    else if (preset.pattern === "Sextuplet3nps") groups = sextuplet3nps(spots);
    else {
      const notes = ordered(spots);
      const rolling = preset.pattern === "Skip4thParallel";
      const sequence = rolling ? rollingFourths(spots) : patterned(notes, preset.pattern);
      groups = single(sequence);
    }
  }
  return groups.map((group, index) => {
    const beat = index % preset.subdivision === 0;
    const accent = isLickPattern(preset.pattern)
      ? Boolean(group.accent)
      : preset.pattern === "EnclosureTriad"
      ? index % 4 === 3
      : preset.accent === "BeatDownbeat" ? beat : preset.accent === "GroupOf3CrossBeat" ? index % 3 === 0
      : preset.accent === "OffbeatUpbeat" ? index % preset.subdivision === Math.floor(preset.subdivision / 2)
      : preset.accent === "OffbeatSecond16th" ? index % preset.subdivision === 1
      : preset.accent === "Compound332" && [0, 3, 6].includes(index % 8);
    const link = group.link ?? (group.slide ? "Slide" : undefined);
    return { ...group, link, slide: group.slide || link === "Slide" ? true : undefined, accent, beat };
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

// Native TAB playback sums explicit note/rest durations. Blank grid columns
// carry no time, so write long values and tie any remainder across the grid.
function writtenRhythm(preset: Preset, column: number, cells: number) {
  const shuffle = preset.feel === "shuffle" && preset.subdivision === 2;
  if (shuffle && cells < 2) {
    return { cells: 1, Duration: column % 2 ? 8 : 4, TupletGroup: 3 };
  }
  const division = preset.subdivision;
  const triplet = division === 3 || division === 6;
  const unit = triplet ? division * 8 / 3 : division * 4;
  for (const count of [16, 12, 8, 6, 4, 3, 2, 1]) {
    if (count > cells || (shuffle && count % 2)) continue;
    const dotted = count % 3 === 0;
    const duration = unit * (dotted ? 1.5 : 1) / count;
    if (duration >= 1) return { cells: count, Duration: duration, Dotted: dotted || undefined,
      TupletGroup: triplet ? division : undefined };
  }
  return { cells: 1, Duration: unit };
}

export function drillScore(preset: Preset, root: number, tuning: number[], bpm: number, steps: DrillStep[]): Score {
  const columns = 4 * preset.subdivision;
  const bars: TabBar[] = [];
  const timeline = drillTimeline(preset, steps);
  let nextAttack = 0;
  for (const [index, event] of timeline.entries()) {
    const column = index % columns;
    if (column === 0) {
      const baseMarker = event.key !== undefined ? pitchNames[event.key] : event.marker;
      const shuffleTag = index === 0 && preset.feel === "shuffle" && preset.subdivision === 2 ? "Shuffle (2:1)" : undefined;
      bars.push({
        ColumnCount: columns, Notes: [], ColumnMetas: [],
        Marker: [baseMarker, shuffleTag].filter(Boolean).join(" · ") || undefined,
      });
    }
    const bar = bars[bars.length - 1];
    if (!bar.Marker && event.marker) bar.Marker = event.marker;
    const source = timeline[index - (event.heldFrom ?? 0)];
    const remaining = (source.span ?? 1) - (event.heldFrom ?? 0);
    const { cells, ...rhythm } = writtenRhythm(preset, column, Math.min(remaining, columns - column));
    const written = index >= nextAttack;
    if (written) nextAttack = index + cells;
    for (const note of written ? source.notes : []) {
      const tied = cells < remaining || (event.link && timeline[index + 1]?.notes.some(
        target => target.string === note.string && target.midi === note.midi,
      ));
      bar.Notes.push({
        StringIndex: 5 - note.string,
        Column: column,
        Fret: String(note.fret),
        Technique: event.bend === 2
          ? event.release ? "BendRelease" : event.vibrato ? "BendFullVibrato" : "BendFull"
          : event.bend === 1 ? event.release ? "BendHalfRelease" : "BendHalf"
          : event.vibrato ? "Vibrato" : undefined,
        LinkToNext: tied ? "Tie" : event.link ?? (event.slide ? "Slide" : undefined),
      });
    }
    bar.ColumnMetas.push({
      Column: column,
      IsRest: !event.notes.length && !event.heldFrom,
      ...(written ? rhythm : {}),
      Accent: event.accent,
      PalmMute: event.palmMute || undefined,
    });
  }
  return {
    Title: preset.title, Category: "电吉他solo", Bpm: bpm, OriginalKey: pitchNames[root], Lines: [],
    TabSections: [{ Title: preset.title, TimeSignature: "4/4", ColumnsPerBar: columns, OpenStringMidi: tuning,
      ShowRhythmStems: true, Bars: bars }],
  };
}
