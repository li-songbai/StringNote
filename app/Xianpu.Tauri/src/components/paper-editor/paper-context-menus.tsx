import { ChevronDown } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { selectedVoicing, type Voicing, type Voicings } from "@/chord-diagram";
import {
  canCopyScoreLine,
  canMergeScoreLinesAt,
  countMatchingChords,
  nextEditableScoreLine,
  type PaperSlot,
} from "@/features/compose";
import { scorePartStarts, type ChordEdit } from "@/components/score-editor";
import type { Chord, Score } from "@/score";
import type { ChordReplacementState } from "./paper-voicing-dialog";

export function PaperChordToolbar({
  chordToolbar,
  score,
  activeLine,
  busy,
  shortcutKey,
  copiedLine,
  firstChordLine,
  selectedChordIndex,
  showQuickCopy,
  quickCopyTarget,
  onCopyLine,
  onPasteLine,
  onOptimizeVoicings,
  onRemoveSelectedChord,
  onOpenClearChords,
  onRequestCopyNext,
}: {
  chordToolbar: HTMLElement | null;
  score: Score;
  activeLine?: number;
  busy: boolean;
  shortcutKey: string;
  copiedLine?: Score["Lines"][number];
  firstChordLine: number;
  selectedChordIndex: number;
  showQuickCopy: boolean;
  quickCopyTarget: number;
  onCopyLine: (line: number) => void;
  onPasteLine: (line: number) => Promise<void>;
  onOptimizeVoicings: () => void;
  onRemoveSelectedChord: () => void;
  onOpenClearChords: () => void;
  onRequestCopyNext: () => void;
}) {
  if (!chordToolbar) return null;
  return createPortal(
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={busy}>
            和弦<ChevronDown className="size-3.5 opacity-70" aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="library-menu" align="start" collisionPadding={8}>
            <DropdownMenu.Item className="library-menu-item" disabled={activeLine === undefined || !canCopyScoreLine(score, activeLine)}
              onSelect={() => { if (activeLine !== undefined) onCopyLine(activeLine); }}>
              复制当前句和弦（{shortcutKey}+C）
            </DropdownMenu.Item>
            <DropdownMenu.Item className="library-menu-item"
              disabled={!copiedLine || activeLine === undefined || !score.Lines[activeLine] || score.Lines[activeLine].IsReferenceLine}
              onSelect={() => { if (activeLine !== undefined) void onPasteLine(activeLine); }}>
              粘贴句和弦（{shortcutKey}+V）
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="library-menu-separator" />
            <DropdownMenu.Item className="library-menu-item" disabled={firstChordLine < 0} onSelect={onOptimizeVoicings}>
              智能顺畅编配全曲把位
            </DropdownMenu.Item>
            <DropdownMenu.Item className="library-menu-item text-destructive focus:text-destructive"
              disabled={selectedChordIndex < 0 || activeLine === undefined || !!score.Lines[activeLine]?.IsReferenceLine}
              onSelect={onRemoveSelectedChord}>
              删除选中和弦（Delete）
            </DropdownMenu.Item>
            <DropdownMenu.Item className="library-menu-item text-destructive focus:text-destructive"
              disabled={firstChordLine < 0} onSelect={onOpenClearChords}>
              清空整首歌词全部和弦…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {showQuickCopy && activeLine !== undefined && (
        <Button type="button" size="sm" variant="outline" disabled={busy}
          title={`将第 ${activeLine + 1} 句的和弦复制到第 ${quickCopyTarget + 1} 句，不修改歌词`}
          onClick={onRequestCopyNext}>
          复制到下一句
        </Button>
      )}
    </div>,
    chordToolbar,
  );
}

export function PaperContextMenu({
  score,
  voicings,
  busy,
  shortcutKey,
  copiedLine,
  contextChord,
  contextLine,
  onAudition,
  onAuditionLine,
  onOpenChord,
  onOpenReplacement,
  onOpenFingeringAssist,
  onShowVoicingDialog,
  editChord,
  onCopyLine,
  onPasteLine,
  onRequestCopyToNextLine,
  onStartLyric,
  onMergeLyric,
  arrangeAt,
  insertTabAt,
}: {
  score: Score;
  voicings: Voicings;
  busy: boolean;
  shortcutKey: string;
  copiedLine?: Score["Lines"][number];
  contextChord?: { line: number; index: number; anchor: HTMLElement };
  contextLine?: number;
  onAudition: (chord: Chord, shape?: Voicing) => void;
  onAuditionLine: (line: number) => void;
  onOpenChord: (slot: PaperSlot, anchor: HTMLElement, index?: number) => void;
  onOpenReplacement: (state: ChordReplacementState) => void;
  onOpenFingeringAssist: (line: number, index: number, anchor: HTMLElement) => void;
  onShowVoicingDialog: (line: number, index: number, anchor: HTMLElement) => void;
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
  onCopyLine: (line: number) => void;
  onPasteLine: (line: number, source?: Score["Lines"][number], wholePart?: boolean) => Promise<void>;
  onRequestCopyToNextLine: (line: number, trigger?: HTMLElement | null) => void;
  onStartLyric: (line: number, at: number) => void;
  onMergeLyric: (first: number) => Promise<Score | undefined>;
  arrangeAt: (panel: "insert" | "stack" | "order", line: number) => void;
  insertTabAt: (line?: number) => void;
}) {
  const menuChord = contextChord && score.Lines[contextChord.line]?.Chords[contextChord.index];
  const menuShapes = menuChord && Array.isArray(voicings[menuChord.Name])
    ? voicings[menuChord.Name].filter((shape) => !shape.suggestionOnly)
    : undefined;
  const menuShape = selectedVoicing(menuShapes, menuChord?.ShapeId);
  const menuShapeIndex = Math.max(0, menuShapes?.findIndex((shape) => shape.id === menuShape?.id) ?? -1);
  const nextMenuShapeIndex = menuShapes?.length ? (menuShapeIndex + 1) % menuShapes.length : 0;
  const nextMenuShape = menuShapes && menuShapes.length > 1 ? menuShapes[nextMenuShapeIndex] : undefined;
  const menuLine = contextChord && score.Lines[contextChord.line];
  const menuLineSummary = menuLine?.Chords.map((chord) => chord.Name).join(" - ");
  const sameChordCount = countMatchingChords(score, menuChord?.Name);
  const starts = scorePartStarts(score);
  const contextPart = contextLine === undefined ? -1 : starts.filter((start) => start <= contextLine).length - 1;
  const contextStart = starts[contextPart];
  const contextPartLength = contextPart < 0 ? 0 : (starts[contextPart + 1] ?? score.Lines.length) - contextStart;
  const contextPartTitle = score.Lines[contextStart]?.PartTitle?.trim() || (starts.length === 1 ? "全曲" : `段落 ${contextPart + 1}`);

  return (
    <ContextMenu.Portal>
      <ContextMenu.Content className="library-menu" collisionPadding={8}>
        {contextChord && menuChord && (
          <>
            {menuShape && <ContextMenu.Item className="library-menu-item" onSelect={() => onAudition(menuChord)}>试听此和弦（{menuChord.Name}）</ContextMenu.Item>}
            <ContextMenu.Item className="library-menu-item" onSelect={() => onOpenChord(
              { line: contextChord.line, position: menuChord.Position }, contextChord.anchor, contextChord.index,
            )}>修改和弦（{menuChord.Name}）…</ContextMenu.Item>
            {sameChordCount >= 2 && (
              <ContextMenu.Item className="library-menu-item" disabled={score.Lines[contextChord.line].IsReferenceLine}
                onSelect={() => onOpenReplacement({
                  line: contextChord.line, index: contextChord.index, source: menuChord.Name, name: menuChord.Name, count: sameChordCount,
                })}>批量替换全曲「{menuChord.Name}」（{sameChordCount} 处）…</ContextMenu.Item>
            )}
            {!menuShape && (
              <ContextMenu.Item className="library-menu-item" disabled={score.Lines[contextChord.line].IsReferenceLine}
                onSelect={() => onOpenFingeringAssist(contextChord.line, contextChord.index, contextChord.anchor)}>补指法图…</ContextMenu.Item>
            )}
            {!!menuShape && !!menuShapes?.length && (
              <ContextMenu.Item className="library-menu-item" onSelect={() => onShowVoicingDialog(contextChord.line, contextChord.index, contextChord.anchor)}>
                选择把位指法图（{menuShapes.length} 种）…
              </ContextMenu.Item>
            )}
            {nextMenuShape && menuShapes && (
              <ContextMenu.Item className="library-menu-item" disabled={score.Lines[contextChord.line].IsReferenceLine}
                onSelect={async () => {
                  if (await editChord(contextChord.line, {
                    kind: "setVoicing", chordIndex: contextChord.index, shapeId: nextMenuShape.id, all: sameChordCount > 1,
                  })) onAudition(menuChord, nextMenuShape);
                }}>
                {sameChordCount > 1 ? "切换全曲指法把位" : "切换指法把位"}（{menuShapeIndex + 1}/{menuShapes.length} → {nextMenuShapeIndex + 1}{sameChordCount > 1 ? `，共 ${sameChordCount} 处` : ""}）
              </ContextMenu.Item>
            )}
            <ContextMenu.Item className="library-menu-item text-destructive focus:text-destructive"
              disabled={score.Lines[contextChord.line].IsReferenceLine}
              onSelect={() => void editChord(contextChord.line, { kind: "remove", chordIndex: contextChord.index })}>删除此和弦</ContextMenu.Item>
            <ContextMenu.Separator className="library-menu-separator" />
            {!!menuLine && menuLine.Chords.length >= 2 && (
              <ContextMenu.Item className="library-menu-item" textValue="试听本句和弦进行" onSelect={() => onAuditionLine(contextChord.line)}>
                <span className="block truncate">试听本句和弦进行（{menuLineSummary}）</span>
              </ContextMenu.Item>
            )}
            <ContextMenu.Item className="library-menu-item" disabled={!canCopyScoreLine(score, contextChord.line)} textValue="复制本句和弦"
              onSelect={() => onCopyLine(contextChord.line)}>
              <span className="block truncate">复制本句和弦（{menuLineSummary}）</span>
            </ContextMenu.Item>
            {nextEditableScoreLine(score, contextChord.line) >= 0 && (
              <ContextMenu.Item className="library-menu-item" disabled={!canCopyScoreLine(score, contextChord.line)}
                onSelect={() => onRequestCopyToNextLine(contextChord.line, contextChord.anchor)}>
                复制本句和弦到下一句（{shortcutKey}+D）
              </ContextMenu.Item>
            )}
          </>
        )}
        {contextLine !== undefined && (
          <>
            <ContextMenu.Item className="library-menu-item" disabled={busy || !canCopyScoreLine(score, contextLine)}
              onSelect={() => onCopyLine(contextLine)}>复制本句和弦</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" disabled={busy || !copiedLine || score.Lines[contextLine]?.IsReferenceLine}
              onSelect={() => void onPasteLine(contextLine)}>粘贴和弦到本句</ContextMenu.Item>
            {copiedLine && contextPartLength >= 2 && !score.Lines[contextLine]?.IsReferenceLine && (
              <ContextMenu.Item className="library-menu-item" disabled={busy}
                onSelect={() => void onPasteLine(contextLine, copiedLine, true)}>
                粘贴和弦到本段全部句（{contextPartTitle} · {contextPartLength} 句）
              </ContextMenu.Item>
            )}
            <ContextMenu.Item className="library-menu-item"
              disabled={busy || !canCopyScoreLine(score, contextLine) || nextEditableScoreLine(score, contextLine) < 0}
              onSelect={() => onRequestCopyToNextLine(contextLine)}>复制本句和弦到下一句</ContextMenu.Item>
            <ContextMenu.Separator className="library-menu-separator" />
            <ContextMenu.Item className="library-menu-item" disabled={busy || !score.Lines[contextLine]?.Chords.length}
              onSelect={() => onAuditionLine(contextLine)}>试听本句和弦进行</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" disabled={busy || score.Lines[contextLine]?.IsReferenceLine}
              onSelect={() => onStartLyric(contextLine, 0)}>原位编辑本句歌词…</ContextMenu.Item>
            {canMergeScoreLinesAt(score, contextLine - 1) && (
              <ContextMenu.Item className="library-menu-item" disabled={busy} onSelect={() => void onMergeLyric(contextLine - 1)}>与上一句合并</ContextMenu.Item>
            )}
            {canMergeScoreLinesAt(score, contextLine) && (
              <ContextMenu.Item className="library-menu-item" disabled={busy} onSelect={() => void onMergeLyric(contextLine)}>与下一句合并</ContextMenu.Item>
            )}
            <ContextMenu.Item className="library-menu-item" disabled={busy || score.Lines[contextLine]?.IsReferenceLine}
              onSelect={() => arrangeAt("stack", contextLine)}>编辑本句叠行歌词…</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" disabled={busy} onSelect={() => arrangeAt("insert", contextLine)}>在此句后插入段落…</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" disabled={busy} onSelect={() => arrangeAt("order", contextLine)}>整理段落与重复段…</ContextMenu.Item>
            <ContextMenu.Separator className="library-menu-separator" />
            <ContextMenu.Item className="library-menu-item" disabled={busy} onSelect={() => insertTabAt(contextLine)}>在此句后插入六线谱间奏…</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" disabled={busy} onSelect={() => insertTabAt()}>在谱首插入六线谱前奏…</ContextMenu.Item>
          </>
        )}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}
