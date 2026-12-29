import { cagedPositionBands, cagedPositions, MAX_FRET, pitchClass, pitchNames, threeNotePositions, type ScaleId } from "@/theory";
import { cagedShapeColors, type DrillBoardSpotlight, type DrillStep } from "@/features/theory";
import type { LessonSync } from "@/components/theory-lessons";
import type { guitarTunings } from "@/tunings";

export type TuningId = keyof typeof guitarTunings;
export type TheoryLayer = "scale" | "caged" | "3nps" | "chord" | "identify";
export type TheoryPanel = "none" | "drill" | "groove" | "ear" | "lessons" | "anatomy" | "deck" | "notebook";
export type FretLabelMode = "degree" | "name" | "interval" | "finger";
export type ChordShape = (number | null)[];
export type FretboardSoloContext = { key: string; tuning: TuningId; minFret: number; maxFret: number };

export const NPS_COLORS = ["#2F6B48", "#3B72D2", "#7850C5", "#AD6106", "#C01D66", "#087D96", "#568511"];
export const CAGED_COLORS = cagedShapeColors;
export type CagedLetter = keyof typeof CAGED_COLORS;
export const CAGED_LETTERS = Object.keys(CAGED_COLORS) as CagedLetter[];
export const INTERVAL_LABELS = ["纯一", "小二", "大二", "小三", "大三", "纯四", "增四", "纯五", "小六", "大六", "小七", "大七"];
export const COMPACT_INTERVAL_LABELS = ["1", "♭2", "2", "♭3", "3", "4", "♯4", "5", "♭6", "6", "♭7", "7"];
export const CHORD_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
export const FRET_NUMBERS = Array.from({ length: MAX_FRET + 1 }, (_, index) => index);
export const FRET_MARKERS = new Set([3, 5, 7, 9, 12, 15, 17]);
export const FRET_WEIGHTS = [5.2, 9.6, 9.1, 8.6, 8.2, 7.8, 7.4, 7.0, 6.7, 6.4, 6.1, 5.8, 5.5, 5.3, 5.1, 4.9, 4.7, 4.5] as const;

const fretEdges: number[] = [0];
for (const weight of FRET_WEIGHTS) fretEdges.push(fretEdges[fretEdges.length - 1] + weight);
export const TOTAL_FRET_WEIGHT = fretEdges[fretEdges.length - 1];
export const fretLeft = (fret: number) => fretEdges[Math.max(0, Math.min(MAX_FRET, fret))];
export const fretRight = (fret: number) => fretEdges[Math.max(0, Math.min(MAX_FRET, fret)) + 1];
export const fretCenter = (fret: number) => (fretLeft(fret) + fretRight(fret)) / 2;
export const FRET_GRID_TEMPLATE = `38px ${FRET_WEIGHTS.map((w) => `${w}fr`).join(" ")}`;

export function cagedLetter(positionId: string): CagedLetter | undefined {
  const name = positionId.split(":")[0];
  return CAGED_LETTERS.find((letter) => letter === name);
}

export function capoNumber(value: string | number | null | undefined): number {
  const num = typeof value === "number" ? value : Number(value?.match(/\d+/)?.[0] ?? 0);
  return Number.isFinite(num) ? Math.min(12, Math.max(0, Math.trunc(num))) : 0;
}

export function preserveBoardPosition(
  freePosition: string,
  freeLayer: TheoryLayer,
  nextRoot: number,
  nextScale: ScaleId,
  nextTuning: number[],
): string {
  if (!freePosition) return "";
  if (freeLayer === "caged") {
    const letter = cagedLetter(freePosition);
    return letter && cagedPositions(nextRoot, nextScale, nextTuning).some((item) => item.id.startsWith(`${letter}:`))
      ? letter
      : "";
  }
  if (freeLayer === "3nps") {
    return threeNotePositions(nextRoot, nextScale, nextTuning).some((item) => item.id === freePosition)
      ? freePosition
      : "";
  }
  return "";
}

export type CoordinatePosition = ReturnType<typeof cagedPositions>[number];

export interface CoordinateOutline {
  position: CoordinatePosition;
  marker: string;
  label: string;
  color: string;
  chainState?: "active" | "dim";
  path: string;
  center: number;
}

export function buildCoordinateOutlines(input: {
  boardLayer: TheoryLayer;
  positions: CoordinatePosition[];
  boardPositionId: string;
  active?: CoordinatePosition;
  cagedFocus?: CagedLetter;
  fittedFocus: boolean;
  hasLesson: boolean;
  firstFret: number;
  lastFret: number;
  xStart: number;
  xWidth: number;
  activeChainShape?: CagedLetter;
}): CoordinateOutline[] {
  const { boardLayer, positions, boardPositionId, active, cagedFocus, fittedFocus, hasLesson, firstFret, lastFret, xStart, xWidth, activeChainShape } = input;
  if (boardLayer !== "caged" && boardLayer !== "3nps") return [];
  return positions.flatMap((position) => {
    const letter = cagedLetter(position.id);
    const isNps = boardLayer === "3nps";
    const exactCaged = !isNps && boardPositionId.includes(":") && active;
    if (isNps ? (active && position.id !== active.id) : exactCaged ? position.id !== active.id : (!letter || (cagedFocus && letter !== cagedFocus))) return [];
    if (fittedFocus && active?.id !== position.id && (active || !hasLesson)) return [];
    const bands = isNps ? position.frets.map((frets) => [frets[0], frets[frets.length - 1]] as const) : (position.bands ?? cagedPositionBands(position.id));
    if (!bands || !bands.some(([low, high]) => high >= firstFret && low <= lastFret)) return [];
    const topDown = [...bands].reverse();
    const rightEdge = topDown.flatMap(([, last], row) => [[fretRight(last) - 0.35, row * 10 + 0.5], [fretRight(last) - 0.35, row * 10 + 9.5]]);
    const leftEdge = topDown.flatMap(([first], row) => [[fretLeft(first) + 0.35, row * 10 + 0.5], [fretLeft(first) + 0.35, row * 10 + 9.5]]).reverse();
    const low = Math.min(...bands.map(([first]) => first));
    const high = Math.max(...bands.map(([, last]) => last));
    const marker = isNps ? `${Number(position.id) + 1} 把` : `${letter} 形`;
    const color = isNps ? NPS_COLORS[Number(position.id)] : CAGED_COLORS[letter!];
    const label = isNps ? `第 ${Number(position.id) + 1} 把 · ${position.label}` : position.label;
    const chainState: "active" | "dim" | undefined = activeChainShape && !isNps ? (letter === activeChainShape ? "active" : "dim") : undefined;
    return [{
      position, marker, label, color, chainState,
      path: [...rightEdge, ...leftEdge].map((pair) => pair.join(",")).join(" "),
      center: Math.max(4, Math.min(96, (((fretLeft(low) + fretRight(high)) / 2 - xStart) / xWidth) * 100)),
    }];
  });
}

export function buildDrillWindowOutline(input: {
  spotlight: DrillBoardSpotlight | null;
  firstFret: number;
  lastFret: number;
  xStart: number;
  xWidth: number;
  liveDrillKey?: number;
  nextDrillKey?: number;
}) {
  const { spotlight, firstFret, lastFret, xStart, xWidth, liveDrillKey, nextDrillKey } = input;
  if (spotlight?.kind !== "window" || spotlight.maxFret < firstFret || spotlight.minFret > lastFret) return null;
  const x1 = fretLeft(Math.max(firstFret, spotlight.minFret)) + 0.35;
  const x2 = fretRight(Math.min(lastFret, spotlight.maxFret)) - 0.35;
  const keySuffix = liveDrillKey !== undefined
    ? ` · ${pitchNames[liveDrillKey]} 调${nextDrillKey !== undefined ? ` → ${pitchNames[nextDrillKey]}` : ""}`
    : "";
  return { x: x1, w: Math.max(1, x2 - x1), label: spotlight.label + keySuffix, center: Math.max(4, Math.min(96, (((x1 + x2) / 2 - xStart) / xWidth) * 100)) };
}

export function buildDrillTrajectories(input: {
  enabled: boolean;
  displayDrillStep: DrillStep | null;
  displayDrillNext: DrillStep | null;
}) {
  if (!input.enabled || !input.displayDrillStep?.notes.length || !input.displayDrillNext?.notes.length) return [];
  const curNotes = input.displayDrillStep.notes;
  const nxtNotes = input.displayDrillNext.notes;
  const count = Math.min(curNotes.length, nxtNotes.length);
  const paths: { key: string; d: string; kind: "move" | "slide" | "legato" }[] = [];
  for (let i = 0; i < count; i++) {
    const cur = curNotes[i];
    const nxt = nxtNotes[i];
    if (!cur || !nxt || (cur.string === nxt.string && cur.fret === nxt.fret)) continue;
    const x1 = fretCenter(cur.fret), y1 = (5 - cur.string) * 10 + 5;
    const x2 = fretCenter(nxt.fret), y2 = (5 - nxt.string) * 10 + 5;
    const sameString = cur.string === nxt.string;
    const link = input.displayDrillStep.link ?? (input.displayDrillStep.slide ? "Slide" : undefined);
    const kind: "move" | "slide" | "legato" = sameString && link === "Slide" ? "slide" : sameString && (link === "HammerOn" || link === "PullOff") ? "legato" : "move";
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2 - (sameString ? (kind === "move" ? 4.6 : 4.2) : 2.5);
    paths.push({ key: `${cur.string}:${cur.fret}->${nxt.string}:${nxt.fret}:${i}`, d: `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`, kind });
  }
  return paths;
}

export function buildLessonSpotlightRect(focus: LessonSync["focus"]) {
  if (!focus) return null;
  const hasFrets = focus.minFret !== undefined || focus.maxFret !== undefined;
  const hasStrings = Boolean(focus.strings?.length);
  if (!hasFrets && !hasStrings) return null;
  const minF = Math.max(0, focus.minFret ?? 0);
  const maxF = Math.min(MAX_FRET, focus.maxFret ?? MAX_FRET);
  const rows = hasStrings ? focus.strings!.map((s) => 5 - s) : [0, 5];
  const minRow = Math.max(0, Math.min(...rows));
  const maxRow = Math.min(5, Math.max(...rows));
  return {
    x: fretLeft(minF) + 0.3,
    y: minRow * 10 + 0.6,
    w: Math.max(1, fretRight(maxF) - fretLeft(minF) - 0.6),
    h: (maxRow - minRow + 1) * 10 - 1.2,
  };
}

export function buildAuditionShapeSequence(input: {
  tuning: number[];
  boardRoot: number;
  allowed: Set<number>;
  shape?: ChordShape;
  active?: CoordinatePosition;
  focus?: LessonSync["focus"];
}) {
  const { tuning, boardRoot, allowed, shape, active, focus } = input;
  const hasLessonFocus = Boolean(focus && (focus.strings?.length || focus.minFret !== undefined || focus.maxFret !== undefined));
  const inFocus = (string: number, fret: number) => {
    if (!hasLessonFocus || !focus) return true;
    if (focus.strings?.length && !focus.strings.includes(string)) return false;
    if (focus.minFret !== undefined && fret < focus.minFret) return false;
    if (focus.maxFret !== undefined && fret > focus.maxFret) return false;
    return true;
  };
  const candidates = tuning.flatMap((open, string) => FRET_NUMBERS.flatMap((fret) => {
    const midi = open + fret;
    if (!shape && !inFocus(string, fret)) return [];
    const visible = shape ? shape[string] === fret : active ? active.frets[string].includes(fret) : allowed.has(pitchClass(midi));
    return visible ? [{ midi, string, fret }] : [];
  })).sort((a, b) => a.midi - b.midi || a.string - b.string);
  const playFullPosition = Boolean(!shape && active);
  const first = shape || hasLessonFocus || playFullPosition
    ? candidates[0]?.midi
    : candidates.find((candidate) => pitchClass(candidate.midi) === boardRoot)?.midi ?? candidates[0]?.midi;
  if (first === undefined) return { sequence: [], interval: 0.23 };
  const sequence = candidates.filter((candidate, i) =>
    (i === 0 || candidates[i - 1].midi !== candidate.midi) &&
    (shape || hasLessonFocus || playFullPosition || (candidate.midi >= first && candidate.midi <= first + 12)),
  );
  return { sequence, interval: hasLessonFocus && sequence.length <= 8 ? 0.32 : 0.23 };
}
