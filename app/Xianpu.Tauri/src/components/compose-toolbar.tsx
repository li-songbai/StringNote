import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { ChevronDown, ChevronLeft, ChevronRight, FileSliders, FileText, Headphones, MousePointerClick, Music, PanelsTopLeft, Pencil, Play, SlidersHorizontal, Sparkles, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  compactAndroid?: boolean;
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
  tabSection: number;
  selectSection: (index: number) => void;
  previewedTab: { id: string; section: number } | null;
  onInsertTabSection: (placement: TabPlacement) => Promise<void>;
  onOpenSongGroove: () => void;
  onOpenAiSolo: () => void;
  onTogglePaperTabPreview: (section: number) => Promise<void>;
  onSelectTabTarget: (section: number) => void;
  onOpenBulkLyrics?: () => void;
  onEnterPractice?: () => void;
  composeTab: ComposeTab;
  setComposeTab: Dispatch<SetStateAction<ComposeTab>>;
  layout?: ScoreLayout;
  paged: boolean;
  a4: boolean;
  setA4: Dispatch<SetStateAction<boolean>>;
  pageIndex: number;
  onTurnScorePage: (nextPage: number) => void;
  arrangementControl?: ReactNode;
  mutate: (
    command: string,
    args: Record<string, unknown>,
    feedback: string | ((edited: ScoreState) => string),
  ) => Promise<Score | undefined>;
}

export function ComposeToolbar({
  compactAndroid = false,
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
  tabSection,
  selectSection,
  previewedTab,
  onInsertTabSection,
  onOpenSongGroove,
  onOpenAiSolo,
  onTogglePaperTabPreview,
  onSelectTabTarget,
  onOpenBulkLyrics,
  onEnterPractice,
  composeTab,
  setComposeTab,
  layout,
  paged,
  a4,
  setA4,
  pageIndex,
  onTurnScorePage,
  arrangementControl,
  mutate,
}: ComposeToolbarProps) {
  const [showLayout, setShowLayout] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const chordStripRef = useRef<HTMLDivElement>(null);
  const [chordScroll, setChordScroll] = useState({ left: false, right: false });
  const updateChordScroll = useCallback(() => {
    const el = chordStripRef.current;
    if (!el) {
      setChordScroll({ left: false, right: false });
      return;
    }
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setChordScroll((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  useEffect(() => {
    updateChordScroll();
    const el = chordStripRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateChordScroll);
    observer.observe(el);
    return () => observer.disconnect();
  }, [palette, updateChordScroll]);
  const nudgeChordStrip = (delta: number) => {
    chordStripRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  };
  const isTabOnly = current.score.Lines.length === 0 && current.score.TabSections.length > 0;
  const tabCount = current.score.TabSections.length;
  const playing = previewedTab?.id === current.id ? previewedTab.section : undefined;
  const selected = playing ?? tabSection;
  const section = current.score.TabSections[selected];
  void onOptimizeVoicings;
  const keyCustomChords = customChords.filter((entry) => entry.key.toLowerCase() === customKey.toLowerCase());

  return (
    <Card className="compose-toolbar gap-0 border-border" data-tab-only={isTabOnly || undefined} aria-label="写谱工具栏">
      <div className="compose-tools">
        {isTabOnly && section ? (
          <div className="tab-transport" role="group" aria-label="六线谱快捷操作">
            {tabCount === 1 ? (
              <span className="tab-section-name" title={tabTitle(section)}>
                <Music size={15} aria-hidden="true" />
                <strong className="truncate">{tabTitle(section)}</strong>
                <span>{section.Bars.length} 小节</span>
              </span>
            ) : (
              <StudioSelect label="当前六线谱段" className="tab-section-select" value={selected}
                disabled={busy || playing !== undefined}
                options={current.score.TabSections.map((item, index) => [index, (index + 1) + " · " + tabTitle(item) + " · " + item.Bars.length + " 小节"])}
                onChange={value => selectSection(Number(value))} />
            )}
            <Button type="button" size="sm" disabled={busy || current.score.ShowTabSections === false}
              onClick={() => void onTogglePaperTabPreview(selected)}>
              {playing !== undefined ? <><Square />停止</> : <><Play />试听</>}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onSelectTabTarget(selected)}>
              <Pencil />编辑
            </Button>
          </div>

                ) : (
        <div className="compose-palette-mode">
          <Button type="button" size="sm" variant={stamp ? "default" : "outline"} aria-pressed={stamp}
            disabled={busy || current.score.Lines.length === 0}
            title="持续在歌词字位放置当前和弦，Esc 退出"
            onClick={() => {
              setLyricTool(false);
              if (!pickedChord) setPickedChord(palette[0]);
              setStamp((active) => !active);
            }}><MousePointerClick aria-hidden="true" />{stamp ? `连点 ${pickedChord}` : "连点和弦"}</Button>
          <Button type="button" size="sm" variant={lyricTool ? "default" : "outline"}
            disabled={busy || current.score.Lines.length === 0} aria-pressed={lyricTool}
            onClick={() => { setStamp(false); setLyricTool((active) => !active); }}
            title="点击后，在谱面点一行即可改词"><Pencil aria-hidden="true" />{lyricTool ? "点行改词" : "改词"}</Button>
        </div>
        )}
        {!isTabOnly && <>
        <span className="compose-toolbar-divider" aria-hidden="true" />
        <div ref={setChordToolbar} />
        </>}
        <DropdownMenu.Root open={tabToolsOpen} onOpenChange={setTabToolsOpen}>
          <DropdownMenu.Trigger asChild>
            <Button type="button" size="sm" variant="outline" disabled={busy} className="compose-add-tab" title="添加或编辑六线谱">
              {isTabOnly ? "谱段" : tabCount > 0 ? `六线谱 (${tabCount})` : "六线谱"}<ChevronDown />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="library-menu" align="start" sideOffset={4} collisionPadding={8}>
              <DropdownMenu.Item className="library-menu-item"
                onSelect={() => void onInsertTabSection({ kind: "intro" })}>添加前奏六线谱…</DropdownMenu.Item>
              {!isTabOnly && <DropdownMenu.Item className="library-menu-item" disabled={!current.score.Lines.length}
                onSelect={() => {
                  const count = current.score.Lines.length;
                  const index = focusLine?.index;
                  const afterLine = index !== undefined && index >= 0 && index < count
                    ? index : Math.max(0, Math.floor(count / 2) - 1);
                  void onInsertTabSection({ kind: "interlude", afterLine });
                }}>添加间奏六线谱…</DropdownMenu.Item>}
              <DropdownMenu.Item className="library-menu-item"
                onSelect={() => void onInsertTabSection({ kind: "outro" })}>添加尾奏六线谱…</DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
              {!isTabOnly && <DropdownMenu.Item className="library-menu-item"
                disabled={!current.score.Lines.some((line) => !line.IsReferenceLine && line.Chords.some((chord) => chord.Name.trim()))}
                onSelect={onOpenSongGroove}>用本曲和弦生成伴奏六线谱…</DropdownMenu.Item>}
              <DropdownMenu.Item className="library-menu-item"
                onSelect={onOpenAiSolo}>
                <Sparkles className="mr-1 inline size-3.5" />AI 编 Solo…
              </DropdownMenu.Item>
              {isTabOnly && <DropdownMenu.Item className="library-menu-item" onSelect={() => setComposeTab("score")}>添加歌词转为弹唱…</DropdownMenu.Item>}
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
          {arrangementControl}
          {compactAndroid && !isTabOnly && (
            <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={busy}
              onClick={() => setComposeTab("score")}><Music aria-hidden="true" />词与和弦</Button>
          )}
          {compactAndroid && (
            <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={busy}
              onClick={() => setComposeTab("details")}><FileSliders aria-hidden="true" />曲谱信息</Button>
          )}
          <Popover open={showLayout} onOpenChange={setShowLayout}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant={showLayout || paged ? "secondary" : "outline"} aria-expanded={showLayout}
                aria-controls="compose-layout">
                <PanelsTopLeft aria-hidden="true" />{paged ? "排版 · A4" : "排版"}<ChevronDown className={showLayout ? "rotate-180" : ""} aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent id="compose-layout" side="bottom" align="end" sideOffset={6} collisionPadding={12}
              className="grid w-64 gap-2.5 rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
              <strong className="text-xs font-semibold">谱面排版与分页预览</strong>
              {!isTabOnly && (
                <>
                  <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>版式</span>
                    <StudioSelect label="谱面排版" value={columnMode} disabled={busy}
                      options={[[0, "合行紧凑"], [1, "逐句单行"], [2, "双栏对照"]]}
                      onChange={(value) => void mutate("set_score_column_mode", { mode: Number(value) }, "已保存谱面排版。")} />
                  </label>
                  <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>和弦</span>
                    <StudioSelect label="和弦显示" value={chordDisplay} disabled={busy}
                      options={[["name", "和弦名"], ["diagram", "指法图"], ["first-diagram", "首现指法图"], ["degree", "级数"]]}
                      onChange={(nextMode) => void mutate("set_score_chord_presentation", { mode: nextMode, overview }, "已保存和弦显示方式。")} />
                  </label>
                  <Button type="button" size="sm" variant={overview ? "default" : "outline"} aria-pressed={overview} disabled={busy}
                    onClick={() => void mutate("set_score_chord_presentation", { mode: chordDisplay, overview: !overview },
                      overview ? "已隐藏谱首和弦图。" : "已显示谱首和弦图。")}>
                    {overview ? "已显示谱首和弦图" : "显示谱首和弦图"}
                  </Button>
                </>
              )}
              <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-xs">
                <span className="text-muted-foreground">页面视图</span>
                <Button type="button" size="xs" variant={paged ? "secondary" : "outline"} disabled={busy || !layout?.fitsPng}
                  aria-pressed={paged} title="切换连续长卷与 A4 分页预览"
                  onClick={() => setA4(!a4)}>{paged ? "已开 A4 分页" : "开启 A4 分页"}</Button>
              </div>
            </PopoverContent>
          </Popover>

          <Popover open={showMore} onOpenChange={setShowMore}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant={showMore ? "secondary" : "outline"} aria-expanded={showMore}
                aria-controls="compose-more-tools" title="试听音色、批量改词与曲谱详情">
                {compactAndroid ? <Volume2 aria-hidden="true" /> : <SlidersHorizontal aria-hidden="true" />}
                {compactAndroid ? "试听设置" : "更多"}
                <ChevronDown className={showMore ? "rotate-180" : ""} aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent id="compose-more-tools" side="bottom" align="end" sideOffset={6} collisionPadding={12}
              className="grid w-60 gap-2 rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
              <strong className="text-xs font-semibold">试听与批量编辑</strong>
              <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>吉他音色</span>
                <StudioSelect label="写谱试听音色" value={composeTone}
                  options={guitarTones.map(({ value, label }) => [value, label])}
                  onChange={(value) => {
                    const tone = value as GuitarTone;
                    setComposeTone(tone);
                    localStorage.setItem("stringnote.composeTone", tone);
                  }} />
              </label>
              {(!compactAndroid || onOpenBulkLyrics) && (
                <div className="grid gap-1.5 border-t border-border pt-2">
                  {!compactAndroid && !isTabOnly && (
                    <Button type="button" size="sm" variant="outline" className="justify-start" disabled={busy}
                      onClick={() => { setShowMore(false); setComposeTab("score"); }}>
                      <Music className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />词与和弦（逐句编辑）
                    </Button>
                  )}
                  {onOpenBulkLyrics && !isTabOnly && (
                    <Button type="button" size="sm" variant="outline" className="justify-start" disabled={busy}
                      onClick={() => { setShowMore(false); onOpenBulkLyrics(); }}>
                      <FileText className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />批量粘贴 / 编辑歌词
                    </Button>
                  )}
                  {!compactAndroid && (
                    <Button type="button" size="sm" variant="outline" className="justify-start" disabled={busy}
                      onClick={() => { setShowMore(false); setComposeTab("details"); }}>
                      <FileSliders className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />曲谱信息（分类 / 简介）
                    </Button>
                  )}
                </div>
              )}
            </PopoverContent>
          </Popover>

          {onEnterPractice && (
            <Button type="button" size="sm" variant="default" disabled={busy}
              className="font-semibold"
              title={current.backing
                ? `已绑伴奏：${current.backing.trackName}（原速 ${current.backing.bpm} BPM · 偏移 ${current.backing.syncOffset.toFixed(2)}s）· 点击进入练琴 (F5)`
                : "进入上琴练曲模式 (F5)"}
              onClick={onEnterPractice}>
              {current.backing ? <Headphones className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
              {current.backing && !compactAndroid ? `${current.backing.bpm} BPM · 练琴` : "练琴"}
            </Button>
          )}
        </div>
      </div>
      {!isTabOnly && (
      <div className="compose-palette" aria-label="常用和弦与编辑方式">
          <span className="compose-palette-label">{paletteLabel} 调</span>

        <div className="compose-palette-scroller"
          data-overflow-left={chordScroll.left || undefined}
          data-overflow-right={chordScroll.right || undefined}>
          {chordScroll.left && (
            <button type="button" tabIndex={-1} className="compose-palette-nudge compose-palette-nudge-left"
              aria-label="向左查看更多和弦" title="向左查看更多和弦"
              onClick={() => nudgeChordStrip(-180)}>
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            </button>
          )}
        <div ref={chordStripRef} className="compose-palette-chords" onScroll={updateChordScroll}>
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
                    onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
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
                      <ContextMenu.Item className="library-menu-item text-destructive focus:text-destructive" onSelect={async () => {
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
        </div>
          {chordScroll.right && (
            <button type="button" tabIndex={-1} className="compose-palette-nudge compose-palette-nudge-right"
              aria-label="向右查看更多和弦" title="向右查看更多和弦"
              onClick={() => nudgeChordStrip(180)}>
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="compose-palette-actions flex shrink-0 items-center gap-1">
          <Button type="button" size="xs" variant="outline" className="rounded-lg border-[var(--tint-border)] bg-accent font-semibold text-accent-foreground"
            disabled={busy} onClick={() => setAddingChord(true)}>＋ 加和弦</Button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button type="button" size="xs" variant="ghost"
                className="rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                disabled={busy} aria-label={`管理 ${paletteLabel} 调和弦按法`}>
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />按法
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="library-menu max-h-[60dvh] overflow-auto" align="end" sideOffset={4} collisionPadding={8}>
                {pickedChord && (
                  <>
                    <DropdownMenu.Item className="library-menu-item font-medium" onSelect={() => {
                      const custom = keyCustomChords.find((entry) => entry.name.toLowerCase() === pickedChord.toLowerCase());
                      setEditingPaletteChord(custom ?? {
                        name: pickedChord, key: customKey,
                        frets: selectedVoicing(composeVoicings[pickedChord])?.frets ?? null,
                        fingers: selectedVoicing(composeVoicings[pickedChord])?.fingers ?? null,
                      });
                    }}>编辑「{pickedChord}」左手按法…</DropdownMenu.Item>
                    <DropdownMenu.Separator className="library-menu-separator" />
                  </>
                )}
                {keyCustomChords.length > 0 ? keyCustomChords.map((entry) => (
                  <div key={entry.name} className="flex items-center gap-1">
                    <DropdownMenu.Item className="library-menu-item flex-1"
                      onSelect={() => setEditingPaletteChord(entry)}>
                      修改「{entry.name}」按法…
                    </DropdownMenu.Item>
                    <DropdownMenu.Item className="library-menu-item shrink-0 text-destructive focus:text-destructive"
                      onSelect={async () => {
                        if (await onRemoveCustomChord(customKey, entry.name)) {
                          setPickedChord((prev) => prev === entry.name ? "" : prev);
                        }
                      }}>移除</DropdownMenu.Item>
                  </div>
                )) : (
                  <DropdownMenu.Item className="library-menu-item" disabled>
                    {paletteLabel} 调暂无自定义和弦，可点「＋ 加和弦」或先选中和弦再编辑
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
      )}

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

      {composeTab === "details" && (
        <StudioDialog key={`details-${openedVersion}`} label="曲谱信息" returnToScore editor={{ busy, feedback: status }}
          close={() => { if (!busy) setComposeTab("none"); }}>
          <Suspense fallback={lazyFallback}>
            <ScoreDetails score={current.score} busy={busy} close={() => setComposeTab("none")}
              saveDetails={(details) => void mutate("edit_score_details", { details }, "已保存曲谱信息。")} />
          </Suspense>
        </StudioDialog>
      )}
      {composeTab === "score" && (
        <StudioDialog key={`score-${openedVersion}`} label="词与和弦编辑" returnToScore editor={{ busy, feedback: status }}
          close={() => { if (!busy) setComposeTab("none"); }}>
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
