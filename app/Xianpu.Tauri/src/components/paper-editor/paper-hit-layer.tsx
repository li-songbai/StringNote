import { memo, type RefObject } from "react";
import { usePerfCommit } from "@/components/perf-profiler";
import type { Voicings } from "@/chord-diagram";
import {
  resolveActiveRovingKeys,
  type PaperSlot,
  type ScoreEditRow,
} from "@/features/compose";
import { scoreOverviewTargets, type Score, type ScoreLayout } from "@/score";
import { PaperHitRow, type PaperHitHandlers } from "./paper-hit-row";

export type { PaperHitHandlers };

export interface PaperHitLayerProps {
  editorRef: RefObject<HTMLDivElement | null>;
  score: Score;
  layout: ScoreLayout;
  page?: number;
  rows: ScoreEditRow[];
  alternateRows: ScoreEditRow[];
  voicings: Voicings;
  lyricTool: boolean;
  stamp: boolean;
  quickChord: string;
  dropSlot?: PaperSlot;
  focusedSlot: { row: number; slot: number };
  focusedChordKey: string | null;
  handlers: PaperHitHandlers;
}

export const PaperHitLayer = memo(function PaperHitLayer(props: PaperHitLayerProps) {
  const {
    editorRef, score, layout, page, rows, alternateRows, voicings, lyricTool,
    stamp, quickChord, dropSlot, focusedSlot, focusedChordKey, handlers,
  } = props;
  const { activeChordTabKey, activeSlotRow, activeSlotCol } = resolveActiveRovingKeys(rows, focusedSlot, focusedChordKey);
  usePerfCommit("PaperHitLayer");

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
            onClick={() => handlers.onAudition(chord)}
            onContextMenu={(event) => { event.preventDefault(); if (editable) handlers.onShowVoicingDialog(line, index, event.currentTarget); }} />
        );
      })}
      {alternateRows.map((row) => (
        <button key={`${row.line}-${row.verse}-${row.slots[0]?.position}`} type="button" className="paper-slot"
          data-paper-control tabIndex={-1} aria-label={`原位编辑第 ${row.verse + 1} 遍歌词`}
          style={{ left: `${row.left}%`, right: `${row.right}%`, top: `${row.lyricTop}%`, height: `${row.lyricHeight}%` }}
          onClick={() => { if (lyricTool) handlers.onStartLyric(row.line, row.slots[0].position, row.verse); }}
          onDoubleClick={() => handlers.onStartLyric(row.line, row.slots[0].position, row.verse)}
          onKeyDown={(event) => {
            if (event.key === "F2" || event.key === "Enter") { event.preventDefault(); handlers.onStartLyric(row.line, row.slots[0].position, row.verse); }
          }} />
      ))}
      {rows.map((row, rowIndex) => (
        <PaperHitRow
          key={`${row.line}-${row.slots[0]?.position}`}
          editorRef={editorRef}
          row={row}
          rowIndex={rowIndex}
          line={score.Lines[row.line]}
          voicings={voicings}
          lyricTool={lyricTool}
          stamp={stamp}
          quickChord={quickChord}
          dropPosition={dropSlot?.line === row.line ? dropSlot.position : undefined}
          activeSlotCol={rowIndex === activeSlotRow ? activeSlotCol : -1}
          activeChordTabKey={activeChordTabKey && activeChordTabKey.startsWith(`${row.line}-`) ? activeChordTabKey : null}
          handlers={handlers}
        />
      ))}
    </>
  );
});
