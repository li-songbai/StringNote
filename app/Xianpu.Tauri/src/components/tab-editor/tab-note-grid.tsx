import type { RefObject } from "react";
import { Button } from "@/components/ui/button";
import { tabArticulation, tabTechniques, type TabNote } from "@/tab";
import { noteName } from "@/tunings";
import { barPatterns, connectionLabels, type BarPattern, type FretConnection } from "./tab-editor-utils";

export function TabNoteGrid({
  gridScroller,
  displayedBar,
  displayedColumns,
  displayedChordMarks,
  displayedColumnMarks,
  displayedNotes,
  tuning,
  previewing,
  selectedBar,
  selectedColumn,
  stringIndex,
  highlightedColumn,
  busy,
  hasGridWrites,
  pendingConnection,
  androidPractice,
  shortcutKey,
  note,
  copiedBarNumber,
  barCount,
  patternToConfirm,
  onSelectCell,
  onSetNote,
  onFocusTabField,
  onShiftSlot,
  onInsertBar,
  onCopyBar,
  onPasteBar,
  onDuplicateBar,
  onRemoveBar,
  onApplyPattern,
  onCancelPattern,
}: {
  gridScroller: RefObject<HTMLDivElement | null>;
  displayedBar: number;
  displayedColumns: number;
  displayedChordMarks: Map<number, string>;
  displayedColumnMarks: Map<number, string>;
  displayedNotes: Map<string, TabNote>;
  tuning: number[];
  previewing: boolean;
  selectedBar: number;
  selectedColumn: number;
  stringIndex: number;
  highlightedColumn: number;
  busy: boolean;
  hasGridWrites: boolean;
  pendingConnection?: FretConnection;
  androidPractice: boolean;
  shortcutKey: string;
  note?: TabNote;
  copiedBarNumber?: number;
  barCount: number;
  patternToConfirm?: BarPattern;
  onSelectCell: (column: number, stringIndex: number) => void;
  onSetNote: (fret: string) => void;
  onFocusTabField: (id: string) => void;
  onShiftSlot: (insert: boolean) => void;
  onInsertBar: () => void;
  onCopyBar: () => void;
  onPasteBar: () => void;
  onDuplicateBar: () => void;
  onRemoveBar: () => void;
  onApplyPattern: (pattern: BarPattern) => void;
  onCancelPattern: () => void;
}) {
  return (
    <>
      <div className="tab-grid-scroll" ref={gridScroller}>
        <div className="tab-note-grid" style={{ gridTemplateColumns: `3rem repeat(${displayedColumns}, 2.25rem)` }}
          aria-label={`第 ${displayedBar + 1} 小节六线谱网格`}>
          <span />
          {Array.from({ length: displayedColumns }, (_, index) => <span className="tab-grid-count" key={index}>{index + 1}</span>)}
          {[{ label: "和弦", marks: displayedChordMarks }, { label: "节奏", marks: displayedColumnMarks }].map(({ label, marks }) =>
            Array.from(marks.values()).some(Boolean) && (
              <div className="tab-grid-string" key={label}>
                <span className="text-xs">{label}</span>
                {Array.from({ length: displayedColumns }, (_, index) => {
                  const mark = marks.get(index);
                  return <span className="truncate px-0.5 text-xs" key={index} title={mark}>{mark}</span>;
                })}
              </div>
            ))}
          {Array.from({ length: 6 }, (_, index) => (
            <div className="tab-grid-string" key={index}>
              <span title={`第 ${index + 1} 弦空弦音`} className="text-xs">{index + 1} 弦 {noteName(tuning[5 - index])}</span>
              {Array.from({ length: displayedColumns }, (_, cell) => {
                const item = displayedNotes.get(`${index}-${cell}`);
                const articulation = tabArticulation(item);
                const techniqueLabel = tabTechniques[articulation.technique];
                const grace = item?.GraceFret ? `${item.GraceFret} ${connectionLabels[articulation.graceLink as keyof typeof connectionLabels]}` : "";
                const annotation = [grace, techniqueLabel].filter(Boolean).join(" · ");
                const active = !previewing && selectedColumn === cell && stringIndex === index;
                return (
                  <button type="button" key={cell} disabled={busy && !hasGridWrites} className="tab-grid-cell" aria-pressed={active}
                    data-cell={`${index}-${cell}`} data-playing={highlightedColumn === cell || undefined} tabIndex={active ? 0 : -1}
                    aria-label={`第 ${cell + 1} 格，${index + 1} 弦${item ? `，${item.Fret}` : ""}${annotation ? `，${annotation}` : ""}`}
                    title={annotation || undefined}
                    onContextMenu={() => onSelectCell(cell, index)}
                    onClick={() => onSelectCell(cell, index)}>
                    {item && <span>{item.Fret}{annotation && <small className="tab-grid-technique" aria-hidden="true">{annotation}</small>}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="tab-actions items-center">
        <strong className="text-xs">第 {selectedBar + 1} 小节 · 第 {selectedColumn + 1} 格 · {stringIndex + 1} 弦</strong>
        {pendingConnection && (
          <span role="status" className="rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">
            {pendingConnection.kind === "slideIn"
              ? "滑入 · 输入主音品位"
              : `${pendingConnection.fret} 品 ${connectionLabels[pendingConnection.link]} · 输入主音品位`}
          </span>
        )}
        <div className="flex flex-wrap items-center gap-1">
          {[0, 1, 2, 3, 4, 5, 7, 9, 12, "x"].map((value) => (
            <Button type="button" key={value} size="xs" variant="outline" className="h-7 min-w-7 px-2 font-mono text-xs"
              disabled={busy} onClick={() => onSetNote(String(value))}>{value}</Button>
          ))}
        </div>
      </div>

      {androidPractice && (
        <div className="tab-actions" aria-label="触屏音符操作">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onFocusTabField("tab-fret")}>编辑品位</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onFocusTabField("tab-duration")}>节奏设置</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onFocusTabField("tab-chord-mark")}>和弦标记</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || !note} onClick={() => onSetNote("")}>删除音符</Button>
        </div>
      )}

      <div className="tab-actions">
        <Button type="button" size="xs" variant="outline" disabled={busy} title="Insert，后续内容跨小节右移" onClick={() => onShiftSlot(true)}>插入一格</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} title="Shift+Delete，后续内容跨小节左移" onClick={() => onShiftSlot(false)}>删除本格</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onInsertBar}>后插小节</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} title={`${shortcutKey}+C`} onClick={onCopyBar}>复制小节</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || !copiedBarNumber}
          title={copiedBarNumber ? `用第 ${copiedBarNumber} 小节覆盖当前小节，保留源网格（${shortcutKey}+V）` : "先复制小节"}
          onClick={onPasteBar}>粘贴小节</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} title={`${shortcutKey}+D`} onClick={onDuplicateBar}>复制并追加</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || barCount <= 1} onClick={onRemoveBar}>删除本节</Button>
      </div>

      {patternToConfirm && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/50 p-2 text-xs">
          <span>套用「{barPatterns.find(({ id }) => id === patternToConfirm)?.label}」会替换本小节的音符和节奏标记（可撤销）。</span>
          <Button type="button" size="xs" disabled={busy} onClick={() => onApplyPattern(patternToConfirm)}>替换本小节</Button>
          <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCancelPattern}>取消</Button>
        </div>
      )}
    </>
  );
}
