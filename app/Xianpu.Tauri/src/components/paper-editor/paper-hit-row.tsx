import { memo, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { selectedVoicing, type Voicings } from "@/chord-diagram";
import { chordDragType, type DraggedChord, type PaperSlot, type ScoreEditRow } from "@/features/compose";
import type { Chord, Line } from "@/score";

export interface PaperHitHandlers {
  isBusy: () => boolean;
  isDraggable: () => boolean;
  setDropSlot: (slot: PaperSlot | undefined) => void;
  setFocusedSlot: (slot: { row: number; slot: number }) => void;
  setFocusedChordKey: (key: string | null) => void;
  selectLine: (line: number) => void;
  onDragChord: (event: DragEvent, chord: DraggedChord) => void;
  onDropChord: (event: DragEvent, slot: PaperSlot) => Promise<void>;
  onOpenChord: (slot: PaperSlot, anchor: HTMLElement, index?: number, seed?: string, seedMode?: "select" | "append") => void;
  onStampChord: (line: number, position: number, name: string) => void;
  onRepeatLastChord: (line: number, position: number, anchor: HTMLElement) => void;
  onOpenFingeringAssist: (line: number, index: number, anchor: HTMLElement) => void;
  onShowVoicingDialog: (line: number, index: number, anchor: HTMLElement) => void;
  onAudition: (chord: Chord) => void;
  onStartLyric: (line: number, at: number, verse?: number) => void;
  onHandleLineChordShortcut: (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => boolean;
  onRemoveChordFromKeyboard: (event: ReactKeyboardEvent<HTMLButtonElement>, line: number, index: number, position: number) => void;
  onNavigate: (event: ReactKeyboardEvent<HTMLButtonElement>, rowIndex: number, slotIndex: number) => void;
}

export interface PaperHitRowProps {
  editorRef: RefObject<HTMLDivElement | null>;
  row: ScoreEditRow;
  rowIndex: number;
  line: Line;
  voicings: Voicings;
  lyricTool: boolean;
  stamp: boolean;
  quickChord: string;
  dropPosition?: number;
  activeSlotCol: number;
  activeChordTabKey: string | null;
  handlers: PaperHitHandlers;
}

function sameLineChords(a: Line["Chords"], b: Line["Chords"]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].Name !== b[i].Name ||
      a[i].Position !== b[i].Position ||
      Boolean(a[i].BeforeChar) !== Boolean(b[i].BeforeChar) ||
      a[i].ShapeId !== b[i].ShapeId
    ) {
      return false;
    }
  }
  return true;
}

function sameEditRowGeometry(a: ScoreEditRow, b: ScoreEditRow): boolean {
  if (a === b) return true;
  if (
    a.line !== b.line ||
    a.lyricOffsetPx !== b.lyricOffsetPx ||
    a.lyricHeightPx !== b.lyricHeightPx ||
    a.slots.length !== b.slots.length ||
    a.chords.length !== b.chords.length
  ) {
    return false;
  }
  for (let i = 0; a.slots !== b.slots && i < a.slots.length; i += 1) {
    if (a.slots[i].position !== b.slots[i].position || a.slots[i].x !== b.slots[i].x || a.slots[i].width !== b.slots[i].width) {
      return false;
    }
  }
  for (let i = 0; i < a.chords.length; i += 1) {
    if (
      a.chords[i].diagram !== b.chords[i].diagram ||
      a.chords[i].index !== b.chords[i].index ||
      a.chords[i].x !== b.chords[i].x ||
      a.chords[i].width !== b.chords[i].width ||
      a.chords[i].offsetPx !== b.chords[i].offsetPx ||
      a.chords[i].heightPx !== b.chords[i].heightPx
    ) {
      return false;
    }
  }
  return true;
}

function arePaperHitRowPropsEqual(prev: PaperHitRowProps, next: PaperHitRowProps): boolean {
  if (
    prev.rowIndex !== next.rowIndex ||
    prev.lyricTool !== next.lyricTool ||
    prev.stamp !== next.stamp ||
    (next.stamp && prev.quickChord !== next.quickChord) ||
    prev.dropPosition !== next.dropPosition ||
    prev.activeSlotCol !== next.activeSlotCol ||
    prev.activeChordTabKey !== next.activeChordTabKey ||
    (prev.voicings !== next.voicings && next.line.Chords.some(chord =>
      prev.voicings[chord.Name] !== next.voicings[chord.Name])) ||
    prev.handlers !== next.handlers ||
    prev.line.Text !== next.line.Text ||
    Boolean(prev.line.IsReferenceLine) !== Boolean(next.line.IsReferenceLine)
  ) {
    return false;
  }
  return sameLineChords(prev.line.Chords, next.line.Chords) && sameEditRowGeometry(prev.row, next.row);
}

const PaperHitRowContent = memo(function PaperHitRowContent({
  editorRef,
  row,
  rowIndex,
  line,
  voicings,
  lyricTool,
  stamp,
  quickChord,
  dropPosition,
  activeSlotCol,
  activeChordTabKey,
  handlers,
}: PaperHitRowProps) {
  function handleChordKey(event: ReactKeyboardEvent<HTMLButtonElement>, index: number, position: number) {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const items = Array.from(editorRef.current?.querySelectorAll<HTMLButtonElement>("button[data-chord-primary]") ?? []);
      const currentIdx = items.indexOf(event.currentTarget);
      const nextItem = currentIdx >= 0 ? items[event.key === "ArrowLeft" ? currentIdx - 1 : currentIdx + 1] : undefined;
      if (nextItem) { event.preventDefault(); nextItem.focus(); return; }
    }
    if (!handlers.onHandleLineChordShortcut(event, row.line)) handlers.onRemoveChordFromKeyboard(event, row.line, index, position);
  }

  return (
    <>
      {row.chords.map(({ diagram, index, x, width, offsetPx, heightPx }) => {
        const chord = line.Chords[index];
        const missing = !line.IsReferenceLine && !selectedVoicing(voicings[chord.Name], chord.ShapeId);
        const chordKey = `${row.line}-${index}`;
        const isPrimaryBox = !diagram;
        return (
          <button key={`${index}-${isPrimaryBox ? "p" : "s"}`} type="button" data-paper-control data-score-shortcut-scope
            data-chord-line={row.line} data-chord-index={index} data-chord-position={chord.Position} data-chord-primary={isPrimaryBox || undefined}
            data-needs-fingering={missing || undefined} tabIndex={isPrimaryBox && chordKey === activeChordTabKey ? 0 : -1}
            className="paper-slot cursor-grab"
            style={{
              left: `${x}%`, width: `${width}%`,
              top: `calc(${offsetPx} * var(--score-px, 1px))`,
              height: `calc(${heightPx} * var(--score-px, 1px))`,
            }}
            title={missing ? chord.Name + " · 点击补指法图" : chord.Name + " · Alt+单击试听，右键打开菜单，拖动换位"}
            aria-label={chord.Name + (missing ? " · 补指法图" : " 左手指法")}
            draggable={handlers.isDraggable()}
            onDragStart={(event) => {
              if (handlers.isBusy() || !handlers.isDraggable()) { event.preventDefault(); return; }
              handlers.onDragChord(event, { line: row.line, index });
            }}
            onFocus={() => { if (isPrimaryBox) handlers.setFocusedChordKey(chordKey); handlers.selectLine(row.line); }}
            onKeyDown={(event) => handleChordKey(event, index, chord.Position)}
            onClick={(event) => {
              if (missing) handlers.onOpenFingeringAssist(row.line, index, event.currentTarget);
              else if (event.altKey) handlers.onAudition(chord);
              else handlers.onOpenChord({ line: row.line, position: chord.Position }, event.currentTarget, index);
            }} />
        );
      })}
      {row.slots.map(({ position, x, width }, index) => {
        const codePoint = line.Text.codePointAt(position);
        const label = codePoint === undefined ? "行末" : String.fromCodePoint(codePoint).trim() || "空格";
        const slot: PaperSlot = { line: row.line, position };
        return (
          <button key={position} type="button" data-paper-control data-lyric-slot data-score-shortcut-scope
            data-row={rowIndex} data-slot={index} data-line={row.line} data-position={position}
            tabIndex={index === activeSlotCol ? 0 : -1}
            aria-label={`第 ${row.line + 1} 行 ${label}，填和弦，F2 改词`}
            className={`paper-slot ${dropPosition === position ? "paper-drop-slot" : ""}`}
            style={{
              left: `${x}%`, width: `${width}%`,
              top: `calc(${row.lyricOffsetPx} * var(--score-px, 1px))`,
              height: `calc(${row.lyricHeightPx} * var(--score-px, 1px))`,
            }}
            onFocus={() => { handlers.setFocusedSlot({ row: rowIndex, slot: index }); handlers.selectLine(row.line); }}
            onClick={(event) => {
              if (lyricTool) handlers.onStartLyric(row.line, position);
              else if (stamp && quickChord && !handlers.isBusy() && !line.IsReferenceLine) {
                if (event.detail <= 1) handlers.onStampChord(row.line, position, quickChord);
              } else if (event.detail <= 1) handlers.onOpenChord(slot, event.currentTarget);
            }}
            onDoubleClick={() => { if (!stamp) handlers.onStartLyric(row.line, position); }}
            onKeyDown={(event) => {
              if (handlers.onHandleLineChordShortcut(event, row.line)) return;
              if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
              const onCharIndex = line.Chords.findIndex((chord) => chord.Position === position && !chord.BeforeChar);
              const chordIndex = onCharIndex >= 0 ? onCharIndex : line.Chords.findIndex((chord) => chord.Position === position);
              if (event.key === "F2") { event.preventDefault(); handlers.onStartLyric(row.line, position); }
              else if (event.key === "Delete" || event.key === "Backspace") handlers.onRemoveChordFromKeyboard(event, row.line, chordIndex, position);
              else if ((event.key === "Enter" || event.key === " ") && !lyricTool) {
                event.preventDefault();
                if (!event.repeat) {
                  const chord = line.Chords[chordIndex];
                  if (chord && !selectedVoicing(voicings[chord.Name], chord.ShapeId) && !line.IsReferenceLine) {
                    handlers.onOpenFingeringAssist(row.line, chordIndex, event.currentTarget);
                  } else handlers.onOpenChord(slot, event.currentTarget, chordIndex < 0 ? undefined : chordIndex);
                }
              } else if ((event.key === "r" || event.key === "R") && !event.shiftKey && !lyricTool && !line.IsReferenceLine) {
                event.preventDefault();
                if (!event.repeat) handlers.onRepeatLastChord(row.line, position, event.currentTarget);
              } else if (/^[A-Ga-g]$/.test(event.key)) {
                event.preventDefault();
                handlers.onOpenChord(slot, event.currentTarget, undefined, event.key.toUpperCase(), "append");
              } else handlers.onNavigate(event, rowIndex, index);
            }}
            onDragOver={(event) => {
              if (handlers.isBusy() || !event.dataTransfer.types.includes(chordDragType)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === "move" ? "move" : "copy";
              handlers.setDropSlot(slot);
            }}
            onDragLeave={() => handlers.setDropSlot(undefined)}
            onDrop={(event) => void handlers.onDropChord(event, slot)} />
        );
      })}
    </>
  );
}, arePaperHitRowPropsEqual);

export const PaperHitRow = memo(function PaperHitRow(props: PaperHitRowProps) {
  return (
    <div style={{ position: "absolute", left: 0, right: 0, top: `calc(${props.row.blockTopPx} * var(--score-px, 1px))` }}>
      <PaperHitRowContent {...props} />
    </div>
  );
}, (prev, next) => prev.row.blockTopPx === next.row.blockTopPx && arePaperHitRowPropsEqual(prev, next));
