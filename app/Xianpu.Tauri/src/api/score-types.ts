import type { CustomPaletteChord } from "../chord-diagram";
import type { Score } from "../score";
import type { TabBar, TabSection, tabColumnExpression } from "../tab";

export type ScoreRevision = { id: string; revision: number };

export interface BackingInfo {
  bpm: number;
  syncOffset: number;
  loopA: number | null;
  loopB: number | null;
  speedRatio?: number | null;
  trackName?: string;
}

export type HistoryState = { step: number; canUndo: boolean; canRedo: boolean };
export type HistoryAction = "undo" | "redo";

export type ScoreState = {
  revision: number;
  score: Score;
  history: HistoryState;
  backing?: BackingInfo | null;
};
export type HeaderScoreState = {
  revision: number;
  score: Score;
  history: HistoryState;
  backing: BackingInfo | null;
};
export type OpenScore = ScoreState & { id: string; backing: BackingInfo | null; activated?: boolean };
export type ActiveScoreSnapshot = { scoreId: string | null; activationSeq: number; nativeEpoch: number };
export type Message = (text: string, error?: boolean) => void;

export type Transpose = { kind: "semitones"; amount: number } | { kind: "keys"; fromKey: string; toKey: string };
export type TabColumnMark = "dotted" | "accent" | "palmMute" | "letRing" | "rest";
export type TabTechniqueShortcut = "bend" | "vibrato" | "tap" | "harmonic" | "ghostNote" | "slideOut";
export type TabEdit = { kind: "addSection"; placement?: TabPlacement } | { kind: "addBar"; section: number }
  | { kind: "insertSection"; placement: TabPlacement; source: TabSection }
  | { kind: "setVisibility"; visible: boolean }
  | { kind: "duplicateSection"; section: number }
  | { kind: "configureBar"; section: number; bar: number; settings: TabBarSettings }
  | { kind: "applyBarPattern"; section: number; bar: number; pattern: "strum44" | "arpeggio44" | "arpeggio34" }
  | { kind: "resizeGrid"; section: number; bar?: number; columns: number }
  | { kind: "shiftSlot"; section: number; bar: number; column: number; insert: boolean }
  | { kind: "importAscii"; section: number; text: string }
  | { kind: "importFragment"; section: number; text: string }
  | { kind: "setChordMark"; section: number; bar: number; column: number; text: string }
  | { kind: "insertBar"; section: number; afterBar: number }
  | { kind: "duplicateBar" | "removeBar" | "clearBar"; section: number; bar: number }
  | { kind: "duplicateBarBlock"; section: number; startBar: number; endBar: number; afterBar: number }
  | { kind: "pasteBar"; section: number; bar: number; source: TabBar }
  | { kind: "configureSection"; section: number; title: string; placement: TabPlacement;
      timeSignature?: string; showRhythmStems?: boolean; openStringMidi?: number[] }
  | { kind: "removeSection"; section: number }
  | { kind: "setRhythm"; section: number; bar: number; column: number; duration: number; dotted: boolean; rest: boolean;
      expression?: ReturnType<typeof tabColumnExpression> }
  | { kind: "toggleColumnMark"; section: number; bar: number; column: number; mark: TabColumnMark }
  | { kind: "setArticulation"; section: number; bar: number; column: number; stringIndex: number; technique?: number; link?: number;
      grace?: { fret: string; link: number } }
  | { kind: "cycleNoteTechnique"; section: number; bar: number; column: number; stringIndex: number; shortcut: TabTechniqueShortcut }
  | { kind: "setConnectedFret"; section: number; bar: number; column: number; stringIndex: number; fret: number;
      grace?: { fret: string; link: 1 | 2 | 3 } }
  | { kind: "moveFret"; section: number; bar: number; column: number; stringIndex: number; targetString: number }
  | { kind: "setFret"; section: number; bar: number; column: number; stringIndex: number; fret: string };
export type TabPlacement = { kind: "intro" | "outro" } | { kind: "interlude"; afterLine: number };
export type TabBarSettings = {
  marker: string; timeSignature: string; repeatStart: boolean; repeatEnd: boolean; repeatCount: number; alternateEnding: number;
  preserveImportedEnding?: boolean;
};

export type ChordEdit =
  | { kind: "clearAll" }
  | { kind: "pasteLine"; sourceText: string; chords: Score["Lines"][number]["Chords"]; wholePart?: boolean }
  | { kind: "set"; name: string; position: number; beforeChar: boolean }
  | { kind: "setVoicing"; chordIndex: number; shapeId: string; all: boolean }
  | { kind: "setLocalFingering"; chordIndex: number; expectedName: string; expectedPosition: number; expectedBeforeChar: boolean; expectedShapeId: string; frets: (number | null)[]; fingers: number[] }
  | { kind: "replaceAll"; chordIndex: number; name: string }
  | { kind: "remove"; chordIndex: number };

export type LyricStructureEdit =
  | { kind: "batch"; edits: LyricStructureEdit[] }
  | { kind: "autoSegment" }
  | { kind: "insert" | "remove"; index: number }
  | { kind: "mergeAdjacent"; index: number }
  | { kind: "split"; index: number; text: string; position: number }
  | { kind: "setPartTitle"; index: number; title: string }
  | { kind: "setPartRepeat"; index: number; count: number }
  | { kind: "stackParts"; target: number; source: number }
  | { kind: "stackSelectedParts"; starts: number[] }
  | { kind: "expandStacked"; start?: number }
  | { kind: "copyPartChords"; starts: number[] }
  | { kind: "foldDuplicatePart"; source: number; duplicate: number }
  | { kind: "replaceAllLyrics"; text: string }
  | { kind: "updateStackedRows"; rows: { index: number; text: string; alternate: string[] }[] }
  | { kind: "compactLayout"; rows: { text: string; alternate: string[] }[]; joins: { index: number; separator: string }[] }
  | { kind: "swapParts"; leftStart: number }
  | { kind: "insertPart"; index: number; source: PartSource };

export type PartSource =
  | { kind: "new"; title: string; lyrics: string }
  | { kind: "copy"; start: number; title: string; includeChords: boolean }
  | { kind: "reference"; start: number };

export type ScoreHeaderEdit =
  | { kind: "originalKey" | "selectedKey"; value: string }
  | { kind: "capo"; fret: number }
  | { kind: "bpm"; value: number };

export type ScoreCommands = {
  edit_score_header: { edit: ScoreHeaderEdit };
  move_score_history: { action: HistoryAction };
  apply_capo_recommendation: { toKey: string; capo: number };
  edit_tab: { edit: TabEdit };
  edit_chord: { lineIndex: number; edit: ChordEdit };
  move_chord: { request: { lineIndex: number; chordIndex: number; position: number; beforeChar: boolean; targetLineIndex?: number } };
  edit_lyric: { lineIndex: number; text: string; alternate: string | null };
  edit_lyric_structure: { edit: LyricStructureEdit };
  transpose_score: { edit: Transpose };
  set_score_column_mode: { mode: number };
  set_score_chord_presentation: { mode: NonNullable<Score["ChordDisplayMode"]>; overview: boolean };
  set_score_favorite: { favorite: boolean };
  edit_score_details: { details: { title: string; artist: string; category: string } };
  optimize_score_voicings: Record<string, never>;
  append_ai_score: { incoming: Score; preserveIntro: boolean };
  remove_score_palette_chord: { key: string; name: string };
  add_score_palette_chord: { entry: Pick<CustomPaletteChord, "key" | "name" | "frets"> };
};

export type PracticeSettings = {
  bpm: number;
  syncOffset: number;
  /** `null` explicitly clears the saved A–B loop. */
  loopRange: [number, number] | null;
  /** `null` or omitted preserves the previously persisted speed ratio in Rust. */
  speedRatio?: number | null;
};
