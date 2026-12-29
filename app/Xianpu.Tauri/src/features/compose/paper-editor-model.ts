import type { Score, scoreEditRows } from "@/score";
import { selectedVoicing, type Voicing, type Voicings } from "@/chord-diagram";

export type ScoreEditRow = ReturnType<typeof scoreEditRows>[number];

export const chordDragType = "application/x-stringnote-chord";

export type DraggedChord = { name: string } | { line: number; index: number };
export type PaperSlot = { line: number; position: number };
export type PaperLyricDraft = { line: number; at: number; text: string; verse?: number };
export type PaperZoomCharSlot = { position: number; text: string };
export type PaperNeighborPosition = { label: string; name: string; shape: Voicing; fret: number };

export function chordNameKey(name: string): string {
  return name.trim().replaceAll("♯", "#").replaceAll("♭", "b").toLowerCase();
}

export function handPosition(shape: Voicing): number {
  const fretted = shape.frets.filter((fret): fret is number => fret !== null && fret > 0);
  return fretted.length ? Math.min(...fretted) : 1;
}

export function parseDraggedChordPayload(raw: string): DraggedChord | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.line === "number" && typeof record.index === "number") {
    return { line: record.line, index: record.index };
  }
  if (typeof record.name === "string") {
    return { name: record.name };
  }
  return null;
}

export type ChordDropResolution =
  | { kind: "move"; fromLine: number; index: number; position: number; beforeChar: boolean; targetLine: number }
  | { kind: "set"; line: number; name: string; position: number; beforeChar: false }
  | { kind: "noop" };

export function resolveChordDropAction(
  source: DraggedChord,
  slot: PaperSlot,
  score: Score,
): ChordDropResolution {
  if ("index" in source) {
    const chord = score.Lines[source.line]?.Chords[source.index];
    if (chord && (source.line !== slot.line || chord.Position !== slot.position)) {
      return {
        kind: "move",
        fromLine: source.line,
        index: source.index,
        position: slot.position,
        beforeChar: Boolean(chord.BeforeChar),
        targetLine: slot.line,
      };
    }
    return { kind: "noop" };
  }
  if (typeof source.name === "string" && source.name.trim()) {
    return { kind: "set", line: slot.line, name: source.name, position: slot.position, beforeChar: false };
  }
  return { kind: "noop" };
}

export function extractZoomLineChars(text: string): PaperZoomCharSlot[] {
  const chars: PaperZoomCharSlot[] = [];
  let offset = 0;
  for (const ch of text) {
    chars.push({ position: offset, text: ch });
    offset += ch.length;
  }
  chars.push({ position: text.length, text: "" });
  return chars;
}

export function countMatchingChords(score: Score, name?: string): number {
  if (!name) return 0;
  const target = chordNameKey(name);
  return score.Lines.reduce(
    (count, row) =>
      row.IsReferenceLine
        ? count
        : count + row.Chords.filter((chord) => chordNameKey(chord.Name) === target).length,
    0,
  );
}

export function canCopyScoreLine(score: Score, index: number): boolean {
  const line = score.Lines[index];
  return Boolean(line && !line.IsReferenceLine && line.Chords.length > 0);
}

export function nextEditableScoreLine(score: Score, index: number): number {
  return score.Lines.findIndex((line, at) => at > index && !line.IsReferenceLine);
}

export function canMergeScoreLinesAt(score: Score, first: number): boolean {
  const left = score.Lines[first];
  const right = score.Lines[first + 1];
  return Boolean(
    left
    && right
    && !left.IsReferenceLine
    && !right.IsReferenceLine
    && !score.TabSections.some((tab) => (tab.Kind === 1 || tab.Kind === "Interlude") && tab.InsertAfterLineIndex === first),
  );
}

export function computeNeighborVoicingPositions(
  score: Score,
  lineIndex: number,
  chordIndex: number,
  voicings: Voicings,
): PaperNeighborPosition[] {
  const anchors = score.Lines.flatMap((line, at) =>
    line.IsReferenceLine ? [] : line.Chords.map((chord, index) => ({ chord, line: at, index })),
  );
  const index = anchors.findIndex((anchor) => anchor.line === lineIndex && anchor.index === chordIndex);
  if (index < 0) return [];
  return [anchors[index - 1], anchors[index + 1]].flatMap((anchor, side) => {
    if (!anchor) return [];
    const shape = selectedVoicing(voicings[anchor.chord.Name], anchor.chord.ShapeId);
    return shape
      ? [{ label: side === 0 ? "前" : "后", name: anchor.chord.Name, shape, fret: handPosition(shape) }]
      : [];
  });
}

export function resolveActiveRovingKeys(
  rows: ScoreEditRow[],
  focusedSlot: { row: number; slot: number },
  focusedChordKey: string | null,
) {
  let firstPrimaryChordKey: string | null = null;
  for (const r of rows) {
    const hit = r.chords.find((c) => c.height === r.chordHeight);
    if (hit) {
      firstPrimaryChordKey = `${r.line}-${hit.index}`;
      break;
    }
  }
  const hasFocusedChord = Boolean(
    focusedChordKey
    && rows.some((r) => r.chords.some((c) => c.height === r.chordHeight && `${r.line}-${c.index}` === focusedChordKey)),
  );
  const activeChordTabKey = hasFocusedChord ? focusedChordKey : firstPrimaryChordKey;
  const activeSlotRow = rows[focusedSlot.row] ? focusedSlot.row : 0;
  const activeSlotCol = rows[activeSlotRow]?.slots[focusedSlot.slot] ? focusedSlot.slot : 0;
  return { activeChordTabKey, activeSlotRow, activeSlotCol };
}

export function findLyricAnchorRow(
  rows: ScoreEditRow[],
  alternateRows: ScoreEditRow[],
  lyric?: PaperLyricDraft,
): ScoreEditRow | undefined {
  if (!lyric) return undefined;
  const lyricRows = [...rows, ...alternateRows].filter((row) => row.line === lyric.line);
  return lyricRows.filter((row) => row.verse === (lyric.verse ?? 0) && (row.slots[0]?.position ?? 0) <= lyric.at).at(-1)
    ?? lyricRows.at(-1);
}
