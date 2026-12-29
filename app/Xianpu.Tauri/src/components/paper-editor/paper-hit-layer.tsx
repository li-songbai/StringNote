import type { DragEvent, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { selectedVoicing, type Voicings } from "@/chord-diagram";
import {
  chordDragType,
  resolveActiveRovingKeys,
  type DraggedChord,
  type PaperSlot,
  type ScoreEditRow,
} from "@/features/compose";
import { scoreOverviewTargets, type Chord, type Score, type ScoreLayout } from "@/score";

export interface PaperHitLayerProps {
  editorRef: RefObject<HTMLDivElement | null>;
  score: Score;
  layout: ScoreLayout;
  page?: number;
  rows: ScoreEditRow[];
  alternateRows: ScoreEditRow[];
  voicings: Voicings;
  busy: boolean;
  lyricTool: boolean;
  stamp: boolean;
  quickChord: string;
  dropSlot?: PaperSlot;
  setDropSlot: (slot: PaperSlot | undefined) => void;
  focusedSlot: { row: number; slot: number };
  setFocusedSlot: (slot: { row: number; slot: number }) => void;
  focusedChordKey: string | null;
  setFocusedChordKey: (key: string | null) => void;
  selectLine: (line: number) => void;
  onDragChord: (event: DragEvent, chord: DraggedChord) => void;
  onDropChord: (event: DragEvent, slot: PaperSlot) => Promise<void>;
  onOpenChord: (slot: PaperSlot, anchor: HTMLElement, index?: number, seed?: string) => void;
  onStampChord: (line: number, position: number, name: string) => void;
  onOpenFingeringAssist: (line: number, index: number, anchor: HTMLElement) => void;
  onShowVoicingDialog: (line: number, index: number, anchor: HTMLElement) => void;
  onAudition: (chord: Chord) => void;
  onStartLyric: (line: number, at: number, verse?: number) => void;
  onHandleLineChordShortcut: (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => boolean;
  onRemoveChordFromKeyboard: (event: ReactKeyboardEvent<HTMLButtonElement>, line: number, index: number, position: number) => void;
  onNavigate: (event: ReactKeyboardEvent<HTMLButtonElement>, rowIndex: number, slotIndex: number) => void;
}

export function PaperHitLayer(props: PaperHitLayerProps) {
  const {
    editorRef, score, layout, page, rows, alternateRows, voicings, busy, lyricTool,
    stamp, quickChord, dropSlot, setDropSlot, focusedSlot, setFocusedSlot,
    focusedChordKey, setFocusedChordKey, selectLine, onDragChord, onDropChord,
    onOpenChord, onStampChord, onOpenFingeringAssist, onShowVoicingDialog,
    onAudition, onStartLyric, onHandleLineChordShortcut, onRemoveChordFromKeyboard, onNavigate,
  } = props;
  const { activeChordTabKey, activeSlotRow, activeSlotCol } = resolveActiveRovingKeys(rows, focusedSlot, focusedChordKey);

  function handleChordKey(event: React.KeyboardEvent<HTMLButtonElement>, line: number, index: number, position: number) {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const items = Array.from(editorRef.current?.querySelectorAll<HTMLButtonElement>("button[data-chord-primary]") ?? []);
      const currentIdx = items.indexOf(event.currentTarget);
      const nextItem = currentIdx >= 0 ? items[event.key === "ArrowLeft" ? currentIdx - 1 : currentIdx + 1] : undefined;
      if (nextItem) { event.preventDefault(); nextItem.focus(); return; }
    }
    if (!onHandleLineChordShortcut(event, line)) onRemoveChordFromKeyboard(event, line, index, position);
  }

  return (
    <>
      {scoreOverviewTargets(layout, page).map(({ line, index, name, x, width, top, height }, targetIndex) => {
        const editable = line >= 0;
        const chord = editable ? score.Lines[line]?.Chords[index] : { Name: name, Position: 0, BeforeChar: false };
        if (!chord) return null;
        return (
          <button key={`${line}-${index}-${name}-${targetIndex}`} type="button" data-paper-control data-overview-chord={targetIndex}
            tabIndex={targetIndex === 0 ? 0 : -1} className="paper-slot cursor-pointer"
            style={{ left: `${x}%`, width: `${width}%`, top: `${top}%`, height: `${height}%` }}
            aria-label={`谱首 ${chord.Name} · 试听`}
            title={editable ? "单击试听，右键选择把位（方向键切换谱首和弦）" : "单击试听（六线谱段落和弦）"}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              const items = Array.from(editorRef.current?.querySelectorAll<HTMLButtonElement>("button[data-overview-chord]") ?? []);
              const currentIdx = items.indexOf(event.currentTarget);
              const nextItem = currentIdx >= 0 ? items[event.key === "ArrowLeft" ? currentIdx - 1 : currentIdx + 1] : undefined;
              if (!nextItem) return;
              event.preventDefault();
              nextItem.focus();
            }}
            onClick={() => onAudition(chord)}
            onContextMenu={(event) => { event.preventDefault(); if (editable) onShowVoicingDialog(line, index, event.currentTarget); }} />
        );
      })}
      {alternateRows.map((row) => (
        <button key={`${row.line}-${row.verse}-${row.slots[0]?.position}`} type="button" className="paper-slot"
          data-paper-control tabIndex={-1} aria-label={`原位编辑第 ${row.verse + 1} 遍歌词`}
          style={{ left: `${row.left}%`, right: `${row.right}%`, top: `${row.lyricTop}%`, height: `${row.lyricHeight}%` }}
          onClick={() => { if (lyricTool) onStartLyric(row.line, row.slots[0].position, row.verse); }}
          onDoubleClick={() => onStartLyric(row.line, row.slots[0].position, row.verse)}
          onKeyDown={(event) => {
            if (event.key === "F2" || event.key === "Enter") { event.preventDefault(); onStartLyric(row.line, row.slots[0].position, row.verse); }
          }} />
      ))}
      {rows.map((row, rowIndex) => (
        <div key={`${row.line}-${row.slots[0]?.position}`}>
          {row.chords.map(({ index, x, width, top, height }) => {
            const chord = score.Lines[row.line].Chords[index];
            const missing = !score.Lines[row.line].IsReferenceLine && !selectedVoicing(voicings[chord.Name], chord.ShapeId);
            const chordKey = `${row.line}-${index}`;
            const isPrimaryBox = height === row.chordHeight;
            return (
              <button key={`${index}-${height}`} type="button" data-paper-control data-score-shortcut-scope
                data-chord-line={row.line} data-chord-index={index} data-chord-primary={isPrimaryBox || undefined}
                data-needs-fingering={missing || undefined} tabIndex={isPrimaryBox && chordKey === activeChordTabKey ? 0 : -1}
                className="paper-slot cursor-grab" style={{ left: `${x}%`, width: `${width}%`, top: `${top}%`, height: `${height}%` }}
                title={missing ? chord.Name + " · 点击补指法图" : chord.Name + " · Alt+单击试听，右键打开菜单，拖动换位"}
                aria-label={chord.Name + (missing ? " · 补指法图" : " 左手指法")}
                draggable={!busy} onDragStart={(event) => onDragChord(event, { line: row.line, index })}
                onFocus={() => { if (isPrimaryBox) setFocusedChordKey(chordKey); selectLine(row.line); }}
                onKeyDown={(event) => handleChordKey(event, row.line, index, chord.Position)}
                onClick={(event) => {
                  if (missing) onOpenFingeringAssist(row.line, index, event.currentTarget);
                  else if (event.altKey) onAudition(chord);
                  else onOpenChord({ line: row.line, position: chord.Position }, event.currentTarget, index);
                }} />
            );
          })}
          {row.slots.map(({ position, x, width }, index) => {
            const line = score.Lines[row.line];
            const label = Array.from(line.Text.slice(position))[0]?.trim() || (position >= line.Text.length ? "行末" : "空格");
            const slot = { line: row.line, position };
            return (
              <button key={position} type="button" data-paper-control data-lyric-slot data-score-shortcut-scope
                data-row={rowIndex} data-slot={index} data-line={row.line} data-position={position}
                tabIndex={rowIndex === activeSlotRow && index === activeSlotCol ? 0 : -1}
                aria-label={`第 ${row.line + 1} 行 ${label}，填和弦，F2 改词`}
                className={`paper-slot ${dropSlot?.line === row.line && dropSlot?.position === position ? "paper-drop-slot" : ""}`}
                style={{ left: `${x}%`, width: `${width}%`, top: `${row.lyricTop}%`, height: `${row.lyricHeight}%` }}
                onFocus={() => { setFocusedSlot({ row: rowIndex, slot: index }); selectLine(row.line); }}
                onClick={(event) => {
                  if (lyricTool) onStartLyric(row.line, position);
                  else if (stamp && quickChord && !busy && !line.IsReferenceLine) {
                    if (event.detail <= 1) onStampChord(row.line, position, quickChord);
                  } else if (event.detail <= 1) onOpenChord(slot, event.currentTarget);
                }}
                onDoubleClick={() => { if (!stamp) onStartLyric(row.line, position); }}
                onKeyDown={(event) => {
                  if (onHandleLineChordShortcut(event, row.line)) return;
                  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
                  const onCharIndex = line.Chords.findIndex((chord) => chord.Position === position && !chord.BeforeChar);
                  const chordIndex = onCharIndex >= 0 ? onCharIndex : line.Chords.findIndex((chord) => chord.Position === position);
                  if (event.key === "F2") { event.preventDefault(); onStartLyric(row.line, position); }
                  else if (event.key === "Delete" || event.key === "Backspace") onRemoveChordFromKeyboard(event, row.line, chordIndex, position);
                  else if ((event.key === "Enter" || event.key === " ") && !lyricTool) {
                    event.preventDefault();
                    if (!event.repeat) {
                      const chord = line.Chords[chordIndex];
                      if (chord && !selectedVoicing(voicings[chord.Name], chord.ShapeId) && !line.IsReferenceLine) {
                        onOpenFingeringAssist(row.line, chordIndex, event.currentTarget);
                      } else onOpenChord(slot, event.currentTarget, chordIndex < 0 ? undefined : chordIndex);
                    }
                  } else if (/^[A-Ga-g]$/.test(event.key)) {
                    event.preventDefault();
                    onOpenChord(slot, event.currentTarget, undefined, event.key.toUpperCase());
                  } else onNavigate(event, rowIndex, index);
                }}
                onDragOver={(event) => {
                  if (busy || !event.dataTransfer.types.includes(chordDragType)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === "move" ? "move" : "copy";
                  setDropSlot(slot);
                }}
                onDragLeave={() => setDropSlot(undefined)}
                onDrop={(event) => void onDropChord(event, slot)} />
            );
          })}
        </div>
      ))}
    </>
  );
}
