import type { MutateScore } from "@/services/score-edits";
import type { CustomPaletteChord } from "@/chord-diagram";
import { memo, useEffect, useState } from "react";
import { usePlatform } from "@/platform";
import { usePlaybackClock } from "@/session";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { ContextMenu } from "radix-ui";
import { FileText, Guitar, Pencil, Play, Sparkles, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePerfCommit } from "@/components/perf-profiler";
import { PaperEditor } from "@/components/paper-editor";
import { ScoreHeader, type ScoreHeaderEdit } from "@/components/score-header";
import { PaperTabPlayhead, ScorePlayhead } from "@/components/score-playhead";
import type { DialogFeedback } from "@/components/studio-dialog";
import type { Voicings } from "@/chord-diagram";
import { hitTestScore, scoreDisplayHeight, scorePaperWidth, type Score, type ScoreLayout } from "@/score";
import type { GuitarTone, Message, OpenScore, TabPlacement } from "@/session";
import { tabTitle } from "@/tab";
import type { ActiveLyricDraft } from "@/lyric-draft";
import type { StudioMode } from "@/api/studio-types";

export interface ScorePaperStageProps {
  compactAndroid?: boolean;
  mode: StudioMode;
  current: OpenScore;
  busy: boolean;
  status: DialogFeedback;
  openedVersion: number;
  saveFingeringSuggestion: (entry: CustomPaletteChord) => Promise<void>;
  paged: boolean;
  pageIndex: number;
  setPage: Dispatch<SetStateAction<number>>;
  activeZoom: number;
  layout?: ScoreLayout;
  paperViewport: RefObject<HTMLDivElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  focusLine?: { index: number; seq: number };
  setFocusLine: Dispatch<SetStateAction<{ index: number; seq: number } | undefined>>;
  setLineArrangement: Dispatch<SetStateAction<{ panel: "insert" | "stack" | "order"; line: number; seq: number } | undefined>>;
  setRevealLine: Dispatch<SetStateAction<number | undefined>>;
  setRevealTab: Dispatch<SetStateAction<number | undefined>>;
  tabTarget: number | null;
  setTabTarget: Dispatch<SetStateAction<number | null>>;
  tabSection: number;
  practiceTabActive?: boolean;
  previewedTab: { id: string; generation: number; section: number; paused?: boolean } | null;
  clearPaperTabPreview: () => void;
  onSyncPaperTabPaused?: (paused: boolean) => void;
  onTabPositionChange?: (section: number, position: { bar: number; column: number }) => void;
  onSeekPaperTabBar?: (section: number, bar: number) => Promise<{ bar: number; column: number } | void>;
  chordToolbar: HTMLDivElement | null;
  pickedChord: string;
  setPickedChord: Dispatch<SetStateAction<string>>;
  palette: string[];
  stamp: boolean;
  composeVoicings: Voicings;
  composeTone: GuitarTone;
  lyricTool: boolean;
  setLyricTool: Dispatch<SetStateAction<boolean>>;
  practiceScroll: boolean;
  categories?: string[];
  onOpenHarmony: () => void;
  onOpenTranspose: () => void;
  onOptimizeVoicings: (score: Score) => void;
  onInsertTabSection: (placement: TabPlacement) => Promise<void>;
  onOpenLyricEditor?: () => void;
  onOpenBulkLyricsEditor?: () => void;
  onOpenAiImport?: () => void;
  onTogglePaperTabPreview: (section: number) => Promise<void>;
  onRemovePaperTab: (section: number, title: string) => Promise<void>;
  onSaveHeader?: (edit: ScoreHeaderEdit) => Promise<Score | undefined>;
  onLyricDraftChange?: (draft: ActiveLyricDraft | null) => void;
  mutate: MutateScore;
  message: Message;
}

export const ScorePaperStage = memo(function ScorePaperStage({
  compactAndroid,
  mode,
  current,
  busy,
  status,
  openedVersion,
  saveFingeringSuggestion,
  paged,
  pageIndex,
  setPage,
  activeZoom,
  layout,
  paperViewport,
  canvas,
  focusLine,
  setFocusLine,
  setLineArrangement,
  setRevealLine,
  setRevealTab,
  tabTarget,
  setTabTarget,
  tabSection,
  practiceTabActive,
  previewedTab,
  clearPaperTabPreview,
  onSyncPaperTabPaused,
  onTabPositionChange,
  onSeekPaperTabBar,
  chordToolbar,
  pickedChord,
  setPickedChord,
  palette,
  stamp,
  composeVoicings,
  composeTone,
  lyricTool,
  setLyricTool,
  practiceScroll,
  categories,
  onOpenHarmony,
  onOpenTranspose,
  onOptimizeVoicings,
  onInsertTabSection,
  onOpenLyricEditor,
  onOpenBulkLyricsEditor,
  onOpenAiImport,
  onTogglePaperTabPreview,
  onRemovePaperTab,
  onSaveHeader,
  onLyricDraftChange,
  mutate,
  message,
}: ScorePaperStageProps) {
  const [tabMenu, setTabMenu] = useState<number | null>(null);
  const { androidPractice } = usePlatform();
  const [tapMode, setTapMode] = useState<"off" | "pickA" | "pickB">("off");
  const canTapLoop = usePlaybackClock((state) => androidPractice && mode === "practice" && !!state.guide?.visits.length);
  useEffect(() => { setTapMode("off"); }, [canTapLoop, current.id]);
  const [tabHover, setTabHover] = useState<{ top: number; height: number; tabSection: number }>();
  const isBlankScore = mode === "compose"
    && current.score.Lines.every((line) => !line.Text.trim() && !line.Chords.length && !line.PartTitle?.trim())
    && current.score.TabSections.length === 0;
  usePerfCommit("ScorePaperStage");
  return (
    <section id="paper" aria-label="谱面预览" className="min-w-0 overflow-hidden rounded-2xl border border-border/85 bg-[var(--score-paper)] text-foreground" style={{ boxShadow: "var(--shadow-paper)" }}>
      {mode === "compose" && (
        <ScoreHeader key={openedVersion} compactAndroid={compactAndroid} categories={categories} score={current.score} busy={busy} paged={paged}
          openHarmony={onOpenHarmony}
          saveText={(field, value) => mutate("edit_score_details", { details: {
            title: field === "title" ? value : current.score.Title,
            artist: field === "artist" ? value : current.score.Artist ?? "",
            category: field === "category" ? value : current.score.Category ?? "",
          } }, field === "title" ? "已保存曲名。" : field === "artist" ? "已保存原唱。" : "已保存曲谱分类。")}
          openTranspose={onOpenTranspose}
          transposeByKey={(fromKey, toKey) => mutate("transpose_score", { edit: { kind: "keys", fromKey, toKey } },
            ({ score: updated }) => `已移调至 ${updated.SelectedKey}。`)}
          transposeSemitone={(amount) => void mutate("transpose_score", { edit: { kind: "semitones", amount } },
            ({ score: updated }) => `已移调至 ${updated.SelectedKey}。`)}
          save={(edit) => onSaveHeader ? onSaveHeader(edit) : mutate("edit_score_header", { edit }, {
            originalKey: "已保存原调。", selectedKey: "已保存选调。", capo: "已保存变调夹。", bpm: "已保存 BPM。",
          }[edit.kind])} />
      )}

      {canTapLoop && <div className="flex items-center gap-2 border-b border-border p-2">
        <Button type="button" variant="outline" aria-pressed={tapMode !== "off"} disabled={busy}
          onClick={() => setTapMode(tapMode === "off" ? "pickA" : "off")}>
          {tapMode === "off" ? "选小节循环" : "取消选段"}
        </Button>
        <span role="status" className="text-xs text-muted-foreground">
          {tapMode === "pickA" ? "点起始小节 A" : tapMode === "pickB" ? "点结束小节 B；同一小节也可以" : "依次点 A、B 即可循环"}
        </span>
      </div>}
      <div ref={paperViewport} data-score-paper-viewport className="w-full overflow-x-auto">
        {isBlankScore && (
          <div className="mx-auto my-8 max-w-2xl px-6">
            <div className="rounded-2xl border border-dashed border-[var(--tint-border)] bg-accent/45 p-6 text-center">
              <div className="text-sm font-bold text-foreground">开始创作你的第一份吉他谱</div>
              <p className="mt-1 text-xs text-muted-foreground">选择一种起手方式，随时可以自由混排歌词和弦与六线谱段落</p>
              <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => (onOpenBulkLyricsEditor ?? onOpenLyricEditor)?.()}
                  className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-4 text-center transition hover:border-primary hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <FileText className="size-5 text-[var(--brand-ink)]" aria-hidden="true" />
                  <strong className="text-xs text-foreground">粘贴 / 输入歌词</strong>
                  <span className="text-[11px] text-muted-foreground">支持多行粘贴、分段标记与 LRC 歌词</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onInsertTabSection({ kind: "intro" })}
                  className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-4 text-center transition hover:border-primary hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Guitar className="size-5 text-[var(--brand-ink)]" aria-hidden="true" />
                  <strong className="text-xs text-foreground">新建六线谱段</strong>
                  <span className="text-[11px] text-muted-foreground">指弹独奏 / 前奏 / 电吉他 Solo</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenAiImport?.()}
                  className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-4 text-center transition hover:border-primary hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Sparkles className="size-5 text-[var(--brand-ink)]" aria-hidden="true" />
                  <strong className="text-xs text-foreground">AI 识谱与编排</strong>
                  <span className="text-[11px] text-muted-foreground">从歌词或文本一键生成谱面</span>
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="score-preview mx-auto" onPointerLeave={() => setTabHover(undefined)}
          style={{ width: (layout?.paperWidth ?? scorePaperWidth) * activeZoom / 100, "--score-px": `${activeZoom / 100}px` } as React.CSSProperties}>
          <ContextMenu.Root>
            <ContextMenu.Trigger asChild disabled={busy || mode !== "compose"}>
              <div className="overflow-hidden" style={layout ? { height: scoreDisplayHeight(layout, paged) * activeZoom / 100 } : undefined}>
                <canvas ref={canvas} id="score" role="img"
                  onPointerMove={(event) => {
                    const rect = (event.currentTarget.parentElement ?? event.currentTarget).getBoundingClientRect();
                    const hit = mode === "compose" && !busy && layout && rect.width && rect.height
                      ? hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined, (event.clientX - rect.left) / rect.width) : null;
                    setTabHover((previous) => hit?.kind !== "tab" ? undefined : previous?.top === hit.top && previous.height === hit.height && previous.tabSection === hit.tabSection ? previous : { top: hit.top, height: hit.height, tabSection: hit.tabSection });
                  }}
                  onContextMenu={(event) => {
                    const rect = (event.currentTarget.parentElement ?? event.currentTarget).getBoundingClientRect();
                    const hit = layout && rect.width > 0 && rect.height > 0
                      ? hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined, (event.clientX - rect.left) / rect.width) : null;
                    if (hit?.kind !== "tab") { event.preventDefault(); return; }
                    setTabMenu(hit.tabSection);
                  }}
                  onClick={(event) => {
                    if (!layout || mode !== "compose" || busy) return;
                    const rect = (event.currentTarget.parentElement ?? event.currentTarget).getBoundingClientRect();
                    if (rect.height <= 0) return;
                    const hit = hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined, (event.clientX - rect.left) / rect.width);
                    if (!hit) return;
                    if (hit.kind === "line") setFocusLine((prev) => prev?.index === hit.lineIndex ? prev : { index: hit.lineIndex, seq: (prev?.seq ?? 0) + 1 });
                    else setTabTarget(hit.tabSection);
                  }} />
              </div>
            </ContextMenu.Trigger>
            {tabMenu !== null && current.score.TabSections[tabMenu] && (
              <ContextMenu.Portal>
                <ContextMenu.Content className="library-menu" collisionPadding={8}>
                  <ContextMenu.Item className="library-menu-item" onSelect={() => void onTogglePaperTabPreview(tabMenu)}>
                    {previewedTab?.id === current.id && previewedTab.section === tabMenu ? "停止试听此段六线谱" : "试听此段六线谱"}
                  </ContextMenu.Item>
                  <ContextMenu.Separator className="library-menu-separator" />
                  <ContextMenu.Item className="library-menu-item" onSelect={() => setTabTarget(tabMenu)}>
                    编辑六线谱「{tabTitle(current.score.TabSections[tabMenu])}」…
                  </ContextMenu.Item>
                  <ContextMenu.Item className="library-menu-item" onSelect={async () => {
                    const edited = await mutate("edit_tab", { edit: { kind: "duplicateSection", section: tabMenu } }, "已复制六线谱段落。");
                    if (edited) setRevealTab(edited.TabSections.length - 1);
                  }}>复制此六线谱段落</ContextMenu.Item>
                  <ContextMenu.Separator className="library-menu-separator" />
                  <ContextMenu.Item className="library-menu-item text-destructive" onSelect={() => {
                    void onRemovePaperTab(tabMenu, tabTitle(current.score.TabSections[tabMenu])).catch((error) => message(String(error), true));
                  }}>删除此六线谱段落</ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            )}
          </ContextMenu.Root>

          {mode === "compose" && !busy && tabHover && current.score.TabSections[tabHover.tabSection] && (
            <div
              className="pointer-events-none absolute inset-x-[4%] rounded-md border border-[var(--tint-border)] bg-primary/10"
              style={{ top: `${tabHover.top}%`, height: `${tabHover.height}%` }}>
              <div className="pointer-events-auto absolute right-2 top-1.5 inline-flex items-center gap-1 rounded-lg border border-border/80 bg-card/95 p-0.5 shadow-sm backdrop-blur-xs">
                <Button type="button" size="xs" variant="ghost"
                  className="h-6 gap-1 px-2 text-[11px] font-medium text-[var(--brand-ink)] hover:bg-accent"
                  disabled={current.score.ShowTabSections === false}
                  title="试听此段六线谱（也可右键试听）"
                  onClick={(event) => {
                    event.stopPropagation();
                    void onTogglePaperTabPreview(tabHover.tabSection);
                  }}>
                  {previewedTab?.id === current.id && previewedTab.section === tabHover.tabSection
                    ? <><Square className="size-3" aria-hidden="true" />停止</>
                    : <><Play className="size-3" aria-hidden="true" />试听</>}
                </Button>
                <Button type="button" size="xs" variant="ghost"
                  className="h-6 gap-1 px-2 text-[11px] font-medium text-foreground hover:bg-accent"
                  title="打开六线谱编辑器"
                  onClick={(event) => {
                    event.stopPropagation();
                    setTabTarget(tabHover.tabSection);
                  }}>
                  <Pencil className="size-3" aria-hidden="true" />编辑
                </Button>
              </div>
            </div>
          )}

          {layout && mode === "compose" && (
            <PaperEditor feedback={status}
              key={openedVersion}
              scoreId={current.id}
              onLyricDraftChange={onLyricDraftChange}
              score={current.score} layout={layout} page={paged ? pageIndex : undefined} busy={busy}
              activeLine={focusLine?.index} chordToolbar={chordToolbar}
              optimizeVoicings={() => onOptimizeVoicings(current.score)}
              showPage={setPage}
              quickChord={pickedChord} setQuickChord={setPickedChord} palette={palette} stamp={stamp}
              voicings={composeVoicings} message={message} tone={composeTone}
              saveFingeringSuggestion={saveFingeringSuggestion}
              lyricTool={lyricTool} finishLyricTool={() => setLyricTool(false)}
              insertTabAt={(line) => void onInsertTabSection(line === undefined
                ? { kind: "intro" } : { kind: "interlude", afterLine: line })}
              arrangeAt={(panel, line) => {
                setFocusLine((previous) => ({ index: line, seq: (previous?.seq ?? 0) + 1 }));
                setLineArrangement((previous) => ({ panel, line, seq: (previous?.seq ?? 0) + 1 }));
              }}
              selectLine={(index) => setFocusLine((previous) => previous?.index === index
                ? previous : { index, seq: (previous?.seq ?? 0) + 1 })}
              revealLyricLine={setRevealLine}
              editLyric={(lineIndex, text) => mutate("edit_lyric", { lineIndex, text, alternate: null }, "已修改歌词。")}
              editAlternate={(index, verse, text) => {
                const line = current.score.Lines[index];
                const alternate = [...line.AltLyrics];
                if (text.trim()) alternate[verse - 1] = text;
                else alternate.splice(verse - 1, 1);
                return mutate("edit_lyric_structure", { edit: { kind: "updateStackedRows",
                  rows: [{ index, text: line.Text, alternate }] } }, "已保存叠行歌词。");
              }}
              splitLyric={async (index, text, position) => {
                const edited = await mutate("edit_lyric_structure", { edit: { kind: "split", index, text, position } }, "已断句。");
                if (edited) setRevealLine(index + 1);
                return edited;
              }}
              mergeLyric={async (index) => {
                const edited = await mutate("edit_lyric_structure", { edit: { kind: "mergeAdjacent", index } }, "已合并歌词。");
                if (edited) setRevealLine(index);
                return edited;
              }}
              editChord={(lineIndex, edit, onApplied) => mutate("edit_chord", { lineIndex, edit },
                edit.kind === "remove" ? "已删除和弦。" : edit.kind === "setVoicing" ? "已切换把位。"
                  : edit.kind === "pasteLine" ? (edit.wholePart ? "已粘贴和弦到本段全部句。" : `已粘贴和弦到第 ${lineIndex + 1} 句。`)
                  : edit.kind === "replaceAll" ? "已批量替换全曲和弦。"
                  : edit.kind === "clearAll" ? "已清空歌词和弦标记。" : "已保存和弦。", undefined, onApplied)}
              moveChord={(lineIndex, chordIndex, position, beforeChar, targetLineIndex) =>
                mutate("move_chord", { request: { lineIndex, chordIndex, position, beforeChar, targetLineIndex } }, "已移动和弦。")} />
          )}

          {layout && mode === "practice" && (
            <ScorePlayhead key={current.id} layout={layout} page={paged ? pageIndex : undefined}
              showPage={setPage} follow={!practiceScroll && tapMode === "off"}
              tapMode={canTapLoop ? tapMode : "off"} setTapMode={setTapMode} />
          )}
          {(() => {
            const activePreview = previewedTab?.id === current.id ? previewedTab : null;
            const seekablePracticeTab = mode === "practice" && !current.backing
              && (practiceTabActive ?? !current.score.Lines.length)
              && current.score.ShowTabSections !== false && Boolean(current.score.TabSections[tabSection]);
            if (!layout || tabTarget !== null || (!activePreview && !seekablePracticeTab)) return null;
            const section = activePreview ? activePreview.section : tabSection;
            return (
              <PaperTabPlayhead
                key={`${current.id}:${section}:${activePreview?.generation}`}
                generation={activePreview?.generation}
                layout={layout}
                page={paged ? pageIndex : undefined}
                section={section}
                active={Boolean(activePreview)}
                paused={Boolean(activePreview?.paused)}
                seekable={mode === "practice" && !current.backing}
                follow={!practiceScroll}
                showPage={setPage}
                onSeekBar={(bar) => onSeekPaperTabBar?.(section, bar)}
                onPositionChange={(pos) => onTabPositionChange?.(section, pos)}
                onStatusChange={onSyncPaperTabPaused}
                finished={clearPaperTabPreview}
              />
            );
          })()}
        </div>
      </div>
    </section>
  );
});
