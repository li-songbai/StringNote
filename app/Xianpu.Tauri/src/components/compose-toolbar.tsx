import { Suspense, lazy } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { Music, Pencil, Play, Plus, Sparkles, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StudioSelect } from "@/components/studio-select";
import { dragChord } from "@/components/paper-editor";
import { ScoreEditor } from "@/components/score-editor";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import { selectedVoicing, type CustomPaletteChord, type Voicings } from "@/chord-diagram";
import type { Score, ScoreLayout } from "@/score";
import { guitarTones, type GuitarTone, type OpenScore, type ScoreState, type TabPlacement } from "@/session";
import { tabKind, tabTitle } from "@/tab";
import type { ComposeTab } from "@/api/studio-types";

const ScoreDetails = lazy(() => import("@/components/score-details").then((m) => ({ default: m.ScoreDetails })));
const lazyFallback = <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">正在加载模块…</div>;

export interface ComposeToolbarProps {
  current: OpenScore;
  busy: boolean;
  status: DialogFeedback;
  openedVersion: number;
  stamp: boolean;
  setStamp: Dispatch<SetStateAction<boolean>>;
  lyricTool: boolean;
  setLyricTool: Dispatch<SetStateAction<boolean>>;
  pickedChord: string;
  setPickedChord: Dispatch<SetStateAction<string>>;
  paletteLabel: string;
  customKey: string;
  palette: string[];
  customChords: CustomPaletteChord[];
  composeVoicings: Voicings;
  setEditingPaletteChord: Dispatch<SetStateAction<CustomPaletteChord | undefined>>;
  onRemoveCustomChord: (key: string, name: string) => Promise<boolean>;
  setAddingChord: Dispatch<SetStateAction<boolean>>;
  columnMode: 0 | 1 | 2;
  chordDisplay: "name" | "diagram" | "first-diagram" | "degree";
  overview: boolean;
  composeTone: GuitarTone;
  setComposeTone: Dispatch<SetStateAction<GuitarTone>>;
  onOptimizeVoicings: (score: Score) => void;
  setChordToolbar: Dispatch<SetStateAction<HTMLDivElement | null>>;
  tabToolsOpen: boolean;
  setTabToolsOpen: Dispatch<SetStateAction<boolean>>;
  focusLine?: { index: number; seq: number };
  previewedTab: { id: string; section: number } | null;
  onInsertTabSection: (placement: TabPlacement) => Promise<void>;
  onOpenSongGroove: () => void;
  onOpenAiSolo: () => void;
  onTogglePaperTabPreview: (section: number) => Promise<void>;
  onSelectTabTarget: (section: number) => void;
  composeTab: ComposeTab;
  setComposeTab: Dispatch<SetStateAction<ComposeTab>>;
  layout?: ScoreLayout;
  paged: boolean;
  a4: boolean;
  setA4: Dispatch<SetStateAction<boolean>>;
  pageIndex: number;
  onTurnScorePage: (nextPage: number) => void;
  mutate: (
    command: string,
    args: Record<string, unknown>,
    feedback: string | ((edited: ScoreState) => string),
  ) => Promise<Score | undefined>;
}

export function ComposeToolbar({
  current,
  busy,
  status,
  openedVersion,
  stamp,
  setStamp,
  lyricTool,
  setLyricTool,
  pickedChord,
  setPickedChord,
  paletteLabel,
  customKey,
  palette,
  customChords,
  composeVoicings,
  setEditingPaletteChord,
  onRemoveCustomChord,
  setAddingChord,
  columnMode,
  chordDisplay,
  overview,
  composeTone,
  setComposeTone,
  onOptimizeVoicings,
  setChordToolbar,
  tabToolsOpen,
  setTabToolsOpen,
  focusLine,
  previewedTab,
  onInsertTabSection,
  onOpenSongGroove,
  onOpenAiSolo,
  onTogglePaperTabPreview,
  onSelectTabTarget,
  composeTab,
  setComposeTab,
  layout,
  paged,
  a4,
  setA4,
  pageIndex,
  onTurnScorePage,
  mutate,
}: ComposeToolbarProps) {
  const isTabOnly = current.score.Lines.length === 0 && current.score.TabSections.length > 0;
  const tabCount = current.score.TabSections.length;

  return (
    <Card className="compose-toolbar gap-0 border-border" aria-label="写谱工具栏">
      {isTabOnly ? (
        <div className="compose-palette" aria-label="六线谱快捷操作">
          <div className="compose-palette-mode">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2 py-1 text-xs font-semibold text-accent-foreground">
              <Music className="size-3.5" aria-hidden="true" />纯六线谱模式
            </span>
          </div>
          <div className="compose-palette-chords flex-1">
            {current.score.TabSections.map((section, index) => {
              const isPlaying = previewedTab?.id === current.id && previewedTab.section === index;
              return (
                <div key={index} className="inline-flex items-center gap-1 rounded-lg border border-border bg-secondary/70 p-0.5 pl-2 text-xs">
                  <button
                    type="button"
                    disabled={busy}
                    className="cursor-pointer font-semibold text-foreground hover:text-primary"
                    title="点击进入六线谱编辑器"
                    onClick={() => onSelectTabTarget(index)}
                  >
                    {tabTitle(section)}
                    <span className="ml-1 font-normal text-muted-foreground">({section.Bars.length} 小节)</span>
                  </button>
                  <Button type="button" size="xs" variant={isPlaying ? "default" : "ghost"} className="h-6 px-2 text-[11px]"
                    disabled={busy || current.score.ShowTabSections === false}
                    onClick={() => void onTogglePaperTabPreview(index)}>
                    {isPlaying ? <><Square className="size-3" />停止</> : <><Play className="size-3" />试听</>}
                  </Button>
                  <Button type="button" size="xs" variant="ghost" className="h-6 px-2 text-[11px]"
                    disabled={busy} onClick={() => onSelectTabTarget(index)}>
                    <Pencil className="size-3" />编辑
                  </Button>
                </div>
              );
            })}
            <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg border-[var(--tint-border)] bg-accent text-accent-foreground"
              disabled={busy} onClick={() => void onInsertTabSection({ kind: "outro" })}>
              <Plus className="size-3" />加谱段
            </Button>
            <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg"
              disabled={busy} onClick={onOpenAiSolo}>
              <Sparkles className="size-3 text-primary" />AI 编 Solo
            </Button>
            <Button type="button" size="xs" variant="ghost" className="ml-auto h-7 text-xs text-muted-foreground"
              disabled={busy} onClick={() => setComposeTab("score")}>
              ＋ 添加歌词转为弹唱
            </Button>
          </div>
        </div>
      ) : (
      <div className="compose-palette" aria-label="常用和弦与编辑方式">
        <div className="compose-palette-mode">
          <Button type="button" size="sm" variant={stamp ? "default" : "outline"} aria-pressed={stamp}
            disabled={busy || current.score.Lines.length === 0}
            title="持续在歌词字位放置当前和弦，Esc 退出"
            onClick={() => {
              setLyricTool(false);
              if (!pickedChord) setPickedChord(palette[0]);
              setStamp((active) => !active);
            }}>{stamp ? `连点 ${pickedChord}` : "连点"}</Button>
          <Button type="button" size="sm" variant={lyricTool ? "default" : "outline"}
            disabled={busy || current.score.Lines.length === 0} aria-pressed={lyricTool}
            onClick={() => { setStamp(false); setLyricTool((active) => !active); }}
            title="点击后，在谱面点一行即可改词">{lyricTool ? "点歌词改词" : "改词"}</Button>
          <span className="compose-palette-label">{paletteLabel} 调常用和弦：</span>
        </div>
        <div className="compose-palette-chords">
          {palette.map((chord) => {
            const custom = customChords.find((entry) => entry.key.toLowerCase() === customKey.toLowerCase() &&
              entry.name.toLowerCase() === chord.toLowerCase());
            return (
              <ContextMenu.Root key={chord}>
                <ContextMenu.Trigger asChild disabled={busy}>
                  <Button type="button" size="sm" variant={pickedChord === chord ? "default" : "outline"}
                    className={`rounded-lg px-2.5 text-[13px] font-semibold ${pickedChord === chord ? "" : "bg-secondary/75 hover:bg-accent"}`}
                    draggable={!busy} disabled={busy} aria-pressed={pickedChord === chord}
                    title={`拖到歌词插入 ${chord}，或选中后点字填入（右键可自定义按法）`}
                    onDragStart={(event) => dragChord(event, { name: chord })}
                    onClick={() => {
                      setLyricTool(false);
                      setPickedChord((picked) => !stamp && picked === chord ? "" : chord);
                    }}>{chord}</Button>
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content className="library-menu" collisionPadding={8}>
                    <ContextMenu.Item className="library-menu-item" onSelect={() => setEditingPaletteChord(custom ?? {
                      name: chord, key: customKey,
                      frets: selectedVoicing(composeVoicings[chord])?.frets ?? null,
                      fingers: selectedVoicing(composeVoicings[chord])?.fingers ?? null,
                    })}>自定义「{chord}」左手按法…</ContextMenu.Item>
                    {custom && (
                      <ContextMenu.Item className="library-menu-item" onSelect={async () => {
                        if (await onRemoveCustomChord(customKey, chord)) {
                          setPickedChord((prev) => prev === chord ? "" : prev);
                        }
                      }}>从 {customKey} 调移除「{chord}」</ContextMenu.Item>
                    )}
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            );
          })}
          <Button type="button" size="xs" variant="outline" className="rounded-lg border-[var(--tint-border)] bg-accent font-semibold text-accent-foreground"
            disabled={busy} onClick={() => setAddingChord(true)}>＋ 加和弦</Button>
        </div>
      </div>
      )}

      <div className="compose-tools">
        <label className="flex items-center gap-1 text-muted-foreground">
          排版
          <StudioSelect label="谱面排版" value={columnMode} disabled={busy}
            options={[[0, "合行紧凑"], [1, "逐句单行"], [2, "双栏对照"]]}
            onChange={(value) => void mutate("set_score_column_mode", { mode: Number(value) }, "已保存谱面排版。")} />
        </label>
        <label className="flex items-center gap-1 text-muted-foreground">显示
          <StudioSelect label="和弦显示" value={chordDisplay} disabled={busy}
            options={[["name", "和弦名"], ["diagram", "指法图"], ["first-diagram", "首现指法图"], ["degree", "级数"]]}
            onChange={(nextMode) => void mutate("set_score_chord_presentation", { mode: nextMode, overview }, "已保存和弦显示方式。")} />
        </label>
        <Button type="button" size="sm" variant={overview ? "default" : "outline"} aria-pressed={overview} disabled={busy}
          onClick={() => void mutate("set_score_chord_presentation", { mode: chordDisplay, overview: !overview },
            overview ? "已隐藏谱首和弦图。" : "已显示谱首和弦图。")}>谱首和弦图</Button>
        <label className="flex items-center gap-1 text-muted-foreground">
          音色
          <StudioSelect label="写谱试听音色" value={composeTone}
            options={guitarTones.map(({ value, label }) => [value, label])}
            onChange={(value) => {
              const tone = value as GuitarTone;
              setComposeTone(tone);
              localStorage.setItem("stringnote.composeTone", tone);
            }} />
        </label>
        <span className="compose-toolbar-divider" aria-hidden="true" />
        <Button type="button" size="sm" variant="outline"
          disabled={busy || !current.score.Lines.some((line) => line.Chords.length)}
          onClick={() => onOptimizeVoicings(current.score)}>顺畅把位</Button>
        <div ref={setChordToolbar} />
        <DropdownMenu.Root open={tabToolsOpen} onOpenChange={setTabToolsOpen}>
          <DropdownMenu.Trigger asChild>
            <Button type="button" size="sm" variant="outline" disabled={busy} className="compose-add-tab" title="添加或编辑六线谱">
              {tabCount > 0 ? `六线谱 (${tabCount})` : "＋ 六线谱"}
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="library-menu" align="start" sideOffset={4} collisionPadding={8}>
              <DropdownMenu.Item className="library-menu-item"
                onSelect={() => void onInsertTabSection({ kind: "intro" })}>添加前奏六线谱…</DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item" disabled={!current.score.Lines.length}
                onSelect={() => {
                  const count = current.score.Lines.length;
                  const index = focusLine?.index;
                  const afterLine = index !== undefined && index >= 0 && index < count
                    ? index : Math.max(0, Math.floor(count / 2) - 1);
                  void onInsertTabSection({ kind: "interlude", afterLine });
                }}>添加间奏六线谱…</DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item"
                onSelect={() => void onInsertTabSection({ kind: "outro" })}>添加尾奏六线谱…</DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
              <DropdownMenu.Item className="library-menu-item"
                disabled={!current.score.Lines.some((line) => !line.IsReferenceLine && line.Chords.some((chord) => chord.Name.trim()))}
                onSelect={onOpenSongGroove}>用本曲和弦生成伴奏六线谱…</DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item"
                onSelect={onOpenAiSolo}>
                AI 按本曲和弦编间奏 Solo…
              </DropdownMenu.Item>
              {current.score.TabSections.length > 0 && (
                <>
                  <DropdownMenu.Separator className="library-menu-separator" />
                  <DropdownMenu.CheckboxItem className="library-menu-item" checked={current.score.ShowTabSections !== false}
                    onCheckedChange={(visible) => void mutate("edit_tab", { edit: { kind: "setVisibility", visible } },
                      visible ? "已显示谱面的六线谱。" : "已隐藏谱面的六线谱。")}>
                    <DropdownMenu.ItemIndicator>✓ </DropdownMenu.ItemIndicator>在谱面上显示六线谱
                  </DropdownMenu.CheckboxItem>
                  {current.score.TabSections.map((section, index) => {
                    const kind = tabKind(section);
                    const anchor = section.InsertAfterLineIndex ?? -1;
                    const position = kind === "intro" ? "开头" : kind === "outro" ? "结尾"
                      : anchor >= 0 ? `第 ${anchor + 1} 句后` : "句间";
                    return (
                      <DropdownMenu.Group key={index}>
                        <DropdownMenu.Separator className="library-menu-separator" />
                        <DropdownMenu.Item className="library-menu-item" disabled={current.score.ShowTabSections === false}
                          onSelect={() => void onTogglePaperTabPreview(index)}>
                          {previewedTab?.id === current.id && previewedTab.section === index ? "停止试听" : "试听"}「{tabTitle(section)}」
                        </DropdownMenu.Item>
                        <DropdownMenu.Item className="library-menu-item" onSelect={() => onSelectTabTarget(index)}>
                          编辑「{tabTitle(section)}」（{position} · {section.Bars.length} 小节）
                        </DropdownMenu.Item>
                      </DropdownMenu.Group>
                    );
                  })}
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        <div className="compose-document-tools" aria-label="编辑与页面">
          <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={busy}
            onClick={() => setComposeTab("score")}>词与和弦编辑</Button>
          <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={busy}
            onClick={() => setComposeTab("details")}>曲谱信息</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || !layout?.fitsPng}
            aria-pressed={paged} onClick={() => setA4(!a4)}>{paged ? "连续预览" : "A4 分页"}</Button>
        </div>
        {paged && (
          <nav id="a4-controls" aria-label="A4 分页">
            <Button id="a4-previous" type="button" size="sm" variant="outline" disabled={pageIndex === 0}
              onClick={() => onTurnScorePage(pageIndex - 1)}>上一页</Button>
            <output id="a4-page" aria-live="polite">{layout ? `${pageIndex + 1} / ${layout.pages.length}` : ""}</output>
            <Button id="a4-next" type="button" size="sm" variant="outline"
              disabled={!layout || pageIndex >= layout.pages.length - 1}
              onClick={() => onTurnScorePage(pageIndex + 1)}>下一页</Button>
          </nav>
        )}
      </div>

      {composeTab === "details" && (
        <StudioDialog key={`details-${openedVersion}`} label="曲谱信息" returnToScore editor={{ busy: false, feedback: status }}
          close={() => setComposeTab("none")}>
          <Suspense fallback={lazyFallback}>
            <ScoreDetails score={current.score} busy={busy}
              saveDetails={(details) => void mutate("edit_score_details", { details }, "已保存曲谱信息。")} />
          </Suspense>
        </StudioDialog>
      )}
      {composeTab === "score" && (
        <StudioDialog key={`score-${openedVersion}`} label="词与和弦编辑" returnToScore editor={{ busy: false, feedback: status }}
          close={() => setComposeTab("none")}>
          <ScoreEditor score={current.score} busy={busy} focusLine={focusLine}
            editLyric={(lineIndex, text, alternate) => void mutate("edit_lyric", { lineIndex, text, alternate }, "已修改歌词。")}
            editStructure={(edit) => mutate("edit_lyric_structure", { edit }, {
              insert: "已插入歌词行。", remove: "已删除歌词行。", setPartTitle: "已更新段落标题。",
              swapParts: "已调整段落顺序。", split: "已断句。", insertPart: "已插入段落。",
              replaceAllLyrics: "已保存整首歌词。", compactLayout: "已整理歌词排版。",
              setPartRepeat: "已保存段落反复次数。",
              stackParts: "已合并为叠行歌词。",
              stackSelectedParts: "已合并为叠行歌词。",
              expandStacked: "已按遍次展开叠行歌词。",
              copyPartChords: "已复制和弦到勾选段。",
              updateStackedRows: "已保存叠行歌词。",
              batch: "已应用段落编排。",
              autoSegment: "已自动识别段落。",
              foldDuplicatePart: "已将重复段折为反复引用。",
            }[edit.kind])}
            editChord={(lineIndex, edit) => void mutate("edit_chord", { lineIndex, edit },
              edit.kind === "remove" ? "已删除和弦。" : "已保存和弦。")}
            moveChord={(lineIndex, chordIndex, position, beforeChar) =>
              void mutate("move_chord", { request: { lineIndex, chordIndex, position, beforeChar } }, "已移动和弦。")}
            transpose={(edit) => void mutate("transpose_score", { edit }, ({ score: edited }) =>
              `已移调至 ${edited.SelectedKey}。`)} />
        </StudioDialog>
      )}
    </Card>
  );
}
