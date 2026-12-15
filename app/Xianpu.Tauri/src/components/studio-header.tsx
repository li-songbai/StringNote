import logo from "../../../../assets/icons/logo64.png";
import { usePlatform } from "@/platform";
import { invoke } from "@tauri-apps/api/core";
import { DropdownMenu } from "radix-ui";
import {
  PanelLeftClose, PanelLeftOpen, BookOpen, ChevronLeft, ChevronRight, Compass, Download, Ellipsis, Flame, FolderOpen, Guitar, Maximize2, Minimize2, Moon,
  Music, PenLine, Plus, Redo2, Search, Settings, Share2, Sparkles, Sun, Undo2, Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { ScoreArrangement } from "@/components/score-arrangement";
import type { LibraryAction } from "@/components/library-row-menu";
import type { DialogFeedback } from "@/components/studio-dialog";
import { printScore } from "@/print";
import type { Score, ScoreLayout } from "@/score";
import type { Message, OpenScore, ScoreState } from "@/session";
import { encodeShareToken } from "@/share-code";
import type { OverlayDrawer, StudioMode } from "@/api/studio-types";

export interface StudioHeaderProps {
  mode: StudioMode;
  practiceFullscreen: boolean;
  hiddenForSettings?: boolean;
  compactAndroid: boolean;
  sidebarOpen: boolean;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  libraryCount: number;
  current: OpenScore | null;
  busy: boolean;
  status: DialogFeedback;
  menu: "none" | "import" | "export";
  setMenu: Dispatch<SetStateAction<"none" | "import" | "export">>;
  drawer: OverlayDrawer;
  isDark: boolean;
  toggleTheme: () => void;

  toggleDrawer: (target: Exclude<OverlayDrawer, "none">) => void;
  onOpenCommandPalette: () => void;
  onTriggerImportFile: () => void;
  onTriggerLegacyDb: () => void;
  onOpenAiImport: () => void;
  onCreateBlank: () => void;
  onHistory: (action: "undo" | "redo") => void;
  onSaveCurrent: () => void;
  openedVersion: number;
  lineArrangement?: { panel: "insert" | "stack" | "order"; line: number; seq: number };
  setLineArrangement: Dispatch<SetStateAction<{ panel: "insert" | "stack" | "order"; line: number; seq: number } | undefined>>;
  focusLine?: { index: number; seq: number };
  setFocusLine: Dispatch<SetStateAction<{ index: number; seq: number } | undefined>>;
  setRevealLine: Dispatch<SetStateAction<number | undefined>>;
  setTabToolsOpen: Dispatch<SetStateAction<boolean>>;
  setTransposeOpen: Dispatch<SetStateAction<boolean>>;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  mutate: (
    command: string,
    args: Record<string, unknown>,
    feedback: string | ((edited: ScoreState) => string),
  ) => Promise<Score | undefined>;
  onLibraryAction: (id: string, action: LibraryAction) => void;
  onCompactLyrics: (target: OpenScore) => void;
  layout?: ScoreLayout;
  printLayout?: ScoreLayout;
  diagramsPending: boolean;
  onExportFile: (extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid") => void;
  canStepSong?: { prev: boolean; next: boolean };
  onStepSong?: (delta: -1 | 1) => void;
  message: Message;
}

export function StudioHeader({
  mode,
  practiceFullscreen,
  hiddenForSettings,
  compactAndroid,
  sidebarOpen,
  setSidebarOpen,
  libraryCount,
  current,
  busy,
  status,
  menu,
  setMenu,
  drawer,
  isDark,
  toggleTheme,
  toggleDrawer,
  onOpenCommandPalette,
  onTriggerImportFile,
  onTriggerLegacyDb,
  onOpenAiImport,
  onCreateBlank,
  onHistory,
  onSaveCurrent,
  openedVersion,
  lineArrangement,
  setLineArrangement,
  focusLine,
  setFocusLine,
  setRevealLine,
  setTabToolsOpen,
  setTransposeOpen,
  perform,
  mutate,
  onLibraryAction,
  onCompactLyrics,
  layout,
  printLayout,
  diagramsPending,
  onExportFile,
  canStepSong,
  onStepSong,
  message,
}: StudioHeaderProps) {
  const { androidPractice, macosShell } = usePlatform();
  const score = current?.score;
  const [mobileExport, setMobileExport] = useState(false);
  const mobileExportReturn = useRef<HTMLDivElement>(null);
  const mobileExportEntry = useRef<HTMLDivElement>(null);
  const shouldRestoreMenuFocus = useRef(false);
  useEffect(() => {
    if (!shouldRestoreMenuFocus.current) return;
    const id = requestAnimationFrame(() => {
      (mobileExport ? mobileExportReturn.current : mobileExportEntry.current)?.focus();
      shouldRestoreMenuFocus.current = false;
    });
    return () => cancelAnimationFrame(id);
  }, [mobileExport]);
  function showMobileExport(show: boolean) {
    shouldRestoreMenuFocus.current = true;
    setMobileExport(show);
  }
  const exportItems = current && (
      <>
        {mode === "compose" && (
          <>
            <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
              onSelect={() => { setMenu("none"); onLibraryAction(current.id, "shareCode"); }}>复制隐形分享口令</DropdownMenu.Item>
            <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
              onSelect={() => { setMenu("none"); onLibraryAction(current.id, "shareCard"); }}>生成二维码名片卡</DropdownMenu.Item>
            <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
              onSelect={() => {
                setMenu("none");
                void perform(async () => {
                  await navigator.clipboard.writeText(await encodeShareToken(current.score));
                  message("已复制纯文本备用口令。");
                });
              }}>复制纯文本备用口令</DropdownMenu.Item>
          </>
        )}
        <DropdownMenu.Item id="save-png" className="library-menu-item studio-file-menu-item"
          disabled={!layout?.fitsPng || diagramsPending} onSelect={() => onExportFile("png")}>导出高清 PNG</DropdownMenu.Item>
        <DropdownMenu.Item id="save-pdf" className="library-menu-item studio-file-menu-item"
          disabled={!layout || diagramsPending} onSelect={() => onExportFile("pdf")}>导出 A4 PDF</DropdownMenu.Item>
        {mode === "compose" && (
          <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
            disabled={!printLayout || diagramsPending || busy} onSelect={() => {
              if (!printLayout) return;
              setMenu("none");
              void perform(async () => printScore(printLayout));
            }}>打印 A4 谱面（矢量）…</DropdownMenu.Item>
        )}
        <DropdownMenu.Item id="save-midi" className="library-menu-item studio-file-menu-item"
          onSelect={() => onExportFile("mid")}>导出标准 MIDI</DropdownMenu.Item>
        <DropdownMenu.Item id="save-score" className="library-menu-item studio-file-menu-item"
          onSelect={() => onExportFile("xianpu.json")}>{macosShell ? "导出 .xianpu" : "导出 .xianpu.json"}</DropdownMenu.Item>
        {current.backing && (
          <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
            onSelect={() => onExportFile("xianpu.zip")}>{androidPractice ? "分享练琴包 (.zip)" : macosShell ? "导出练琴包 (.xianpupack)" : "导出练琴包 (.zip)"}</DropdownMenu.Item>
        )}
        <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
          onSelect={() => toggleDrawer("share")}>口令 / 二维码名片卡</DropdownMenu.Item>
      </>
    );

  return (
    <header className="studio-header" data-android-compact={compactAndroid || undefined} hidden={hiddenForSettings || (mode === "practice" && practiceFullscreen)}>
      <div className="studio-header-start">
        {!compactAndroid && <div className="studio-brand"><img src={logo} alt="" width="32" height="32" />弦笺</div>}
        <Button type="button" size="sm" variant="outline"
          className="h-8 rounded-lg border-border bg-secondary/80 px-3.5 text-[12.5px] font-semibold text-foreground hover:bg-accent"
          aria-controls="studio-library" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen((v) => !v)}>
          <BookOpen className="size-3.5 text-primary" />曲库 ({libraryCount})
        </Button>
        {mode === "practice" && score?.Title && (
          <div className="studio-song-switcher flex min-w-0 items-center gap-0.5 rounded-lg border border-border/80 bg-secondary/60 px-1 py-0.5">
            {onStepSong && (
              <Button type="button" size="sm" variant="ghost" className="h-6 w-6 rounded-lg p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !canStepSong?.prev} title="上一首（Alt+←）" aria-label="上一首"
                onClick={() => onStepSong(-1)}>
                <ChevronLeft className="size-3.5" />
              </Button>
            )}
            <span className="studio-header-song px-1" title={score.Title}>{score.Title}</span>
            {onStepSong && (
              <Button type="button" size="sm" variant="ghost" className="h-6 w-6 rounded-lg p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !canStepSong?.next} title="下一首（Alt+→）" aria-label="下一首"
                onClick={() => onStepSong(1)}>
                <ChevronRight className="size-3.5" />
              </Button>
            )}
          </div>
        )}
        {mode === "compose" && (
          <>
            <DropdownMenu.Root modal={false} open={menu === "import"} onOpenChange={(open) => {
              setMenu((prev) => open ? "import" : prev === "import" ? "none" : prev);
            }}>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="sm" variant="outline" disabled={busy}
                  className="h-8 rounded-lg border-[var(--tint-border)] bg-accent px-3.5 text-[12.5px] font-semibold text-accent-foreground hover:brightness-95">
                  <Plus className="size-3.5" />导入 ▾
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu studio-file-menu" align="start" sideOffset={5} collisionPadding={8}>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => { setMenu("none"); onTriggerImportFile(); }}>
                    <FolderOpen className="size-3.5 text-primary" />文件 (GP / LRC / JSON / PNG)
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={onOpenAiImport}>
                    <Sparkles className="size-3.5 text-primary" />AI 识谱与编排
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => toggleDrawer("share")}>
                    <Share2 className="size-3.5 text-primary" />{androidPractice ? "粘贴分享口令 / 扫名片" : "口令 / 二维码名片卡"}
                  </DropdownMenu.Item>
                  {!compactAndroid && <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => { setMenu("none"); onTriggerLegacyDb(); }}>
                    <Upload className="size-3.5 text-muted-foreground" />导入旧版曲库（.db / .json）
                  </DropdownMenu.Item>}
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    disabled={busy} onSelect={() => { setMenu("none"); onCreateBlank(); }}>
                    <Plus className="size-3.5 text-primary" />新建空白曲谱
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {!compactAndroid && <div className="inline-flex items-center rounded-lg border border-border/80 bg-secondary/50 p-0.5">
              <Button id="undo" type="button" size="sm" variant="ghost" className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !current?.history.canUndo}
                onClick={() => onHistory("undo")} title="撤销 (Ctrl/⌘+Z)"><Undo2 className="size-3.5" /></Button>
              <Button id="redo" type="button" size="sm" variant="ghost" className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !current?.history.canRedo}
                onClick={() => onHistory("redo")} title="重做 (Ctrl/⌘+Y)"><Redo2 className="size-3.5" /></Button>
            </div>}
          </>
        )}
      </div>

      <div className="studio-context">
        <strong>{workspaces[mode].label}</strong>
        {mode === "compose" && score?.Title && <span className="truncate" title={score.Title}>{score.Title}</span>}
      </div>
      {/* Right Tools & Export */}
      <div className="studio-header-actions">
        {current && mode === "compose" && (
          <ScoreArrangement key={`${openedVersion}-${lineArrangement?.seq ?? 0}`}
            score={current.score} busy={busy} feedback={status} initialPanel={lineArrangement?.panel}
            onPanelClose={() => setLineArrangement(undefined)}
            focusLine={lineArrangement?.line ?? focusLine?.index}
            previewEdits={(edits) => perform(() => invoke<Score>("preview_lyric_structure",
              { id: current.id, revision: current.revision, edits }))}
            edit={async (edit, reveal) => {
              const changed = await mutate("edit_lyric_structure", { edit }, edit.kind === "batch" ? "已应用段落编排。"
                : edit.kind === "insertPart" ? "已插入段落。"
                : edit.kind === "setPartRepeat" ? "已保存段落反复次数。"
                : edit.kind === "foldDuplicatePart" ? "已将重复段折为反复引用。"
                : edit.kind === "setPartTitle" ? (edit.title.trim() ? "已更新段落标题。" : "已并入上一段。")
                : edit.kind === "remove" ? "已移除反复引用行。"
                : edit.kind === "autoSegment" ? ({ score: nextScore }) => {
                  const count = nextScore.Lines.filter((line, index) => line.PartTitle !== current.score.Lines[index].PartTitle).length;
                  return count ? `已识别并标记 ${count} 处段落起点。` : "没有发现需要新增的段落起点。";
                }
                : edit.kind === "stackParts" || edit.kind === "stackSelectedParts" ? "已合并为叠行歌词。"
                : edit.kind === "copyPartChords" ? "已复制和弦到勾选段。"
                : edit.kind === "updateStackedRows" ? "已保存叠行歌词。"
                : edit.kind === "expandStacked" ? "已按遍次展开叠行歌词。" : "已调整段落顺序。");
              if (changed && reveal !== undefined) {
                setRevealLine(reveal);
                setFocusLine((previous) => ({ index: reveal, seq: (previous?.seq ?? 0) + 1 }));
              }
              return changed;
            }}
            action={(action) => {
              if (action === "batch") onLibraryAction(current.id, "lyrics");
              else if (action === "compact") onCompactLyrics(current);
              else if (action === "tab") setTabToolsOpen(true);
              else setTransposeOpen(true);
            }} />
        )}
        {compactAndroid ? (
          <DropdownMenu.Root modal={false} onOpenChange={(open) => {
            if (!open) { shouldRestoreMenuFocus.current = false; setMobileExport(false); }
          }}>
            <DropdownMenu.Trigger asChild>
              <Button type="button" size="icon" variant="outline" aria-label="更多操作">
                <Ellipsis className="size-5" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="library-menu studio-file-menu android-action-menu" align="end" sideOffset={6} collisionPadding={8} aria-label={mobileExport ? "导出与分享" : "更多操作"}
                onEscapeKeyDown={(event) => {
                  if (mobileExport) { event.preventDefault(); showMobileExport(false); }
                }}>
                {mobileExport ? <>
                  <DropdownMenu.Item ref={mobileExportReturn} className="library-menu-item studio-file-menu-item"
                    onSelect={(event) => { event.preventDefault(); showMobileExport(false); }}>
                    <ChevronLeft className="size-4" />返回更多操作
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="library-menu-separator" />
                  {exportItems}
                </> : <>
                {mode === "compose" && <>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy || !current} onSelect={onSaveCurrent}>保存曲谱</DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy || !current?.history.canUndo} onSelect={() => onHistory("undo")}>撤销</DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy || !current?.history.canRedo} onSelect={() => onHistory("redo")}>重做</DropdownMenu.Item>
                </>}
                {mode === "practice" && current && <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy} onSelect={() => toggleDrawer("harmony")}>选调 / 和声</DropdownMenu.Item>}
                {(mode === "compose" || mode === "practice") && <DropdownMenu.Item ref={mobileExportEntry} className="library-menu-item studio-file-menu-item" disabled={busy || !current}
                  onSelect={(event) => { event.preventDefault(); showMobileExport(true); }}>
                  <Download className="size-4" />导出与分享<ChevronRight className="ml-auto size-4" />
                </DropdownMenu.Item>}
                <DropdownMenu.Separator className="library-menu-separator" />
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={() => toggleDrawer("tuner")}><Guitar className="size-4" />调音器</DropdownMenu.Item>
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={onOpenCommandPalette}><Search className="size-4" />快捷命令</DropdownMenu.Item>
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={toggleTheme}>{isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}{isDark ? "切换浅色主题" : "切换深色主题"}</DropdownMenu.Item>
                </>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        ) : <>
        {current && mode === "compose" && (
          <Button type="button" size="sm" variant="ghost" className="h-8 rounded-lg px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground"
            disabled={busy} onClick={onSaveCurrent} title="保存到曲库（Ctrl+S）">保存</Button>
        )}
        {current && mode === "practice" && (
          <Button type="button" size="sm" variant={drawer === "harmony" ? "secondary" : "ghost"}
            className="h-8 rounded-lg px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground" disabled={busy}
            onClick={() => toggleDrawer("harmony")}>☆ 选调/和声</Button>
        )}
        {(mode === "compose" || mode === "practice") && (
          <DropdownMenu.Root modal={false} open={menu === "export"} onOpenChange={(open) => {
            setMenu((prev) => open ? "export" : prev === "export" ? "none" : prev);
          }}>
            <DropdownMenu.Trigger asChild>
              <Button type="button" size="sm" disabled={busy || !current}
                className="h-8 rounded-lg bg-primary px-3.5 text-[12.5px] font-semibold text-primary-foreground shadow-xs hover:bg-primary/90">
                <Download className="size-3.5" />导出 ▾
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="library-menu studio-file-menu" align="end" sideOffset={5} collisionPadding={8}>
                {exportItems}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
        <Button type="button" size="sm" variant="outline"
          className="h-8 gap-1.5 rounded-lg border-border bg-secondary/70 px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground"
          onClick={onOpenCommandPalette} title="打开快捷命令面板 (Ctrl/⌘+K) · 按 ? 查看快捷键">
          <Search className="size-3.5" />
          <span className="hidden 2xl:inline">快捷命令</span>
          <kbd className="rounded border border-border/80 bg-background px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-muted-foreground">Ctrl K</kbd>
        </Button>
        <Button type="button" size="sm" variant={drawer === "tuner" ? "secondary" : "ghost"}
          className="h-8 rounded-lg px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground"
          onClick={() => toggleDrawer("tuner")}>
          <Guitar className="size-3.5" />调音
        </Button>

        <Button type="button" size="sm" variant="ghost" className="h-8 w-8 rounded-lg p-0 text-muted-foreground hover:text-foreground"
          onClick={toggleTheme} aria-label={isDark ? "切换浅色工作室主题" : "切换夜间练琴深色主题"}
          title={isDark ? "切换浅色工作室主题" : "切换夜间练琴深色主题"}>
          {isDark ? <Sun className="size-3.5 text-amber-400" /> : <Moon className="size-3.5" />}
        </Button>
        <Button id="toggle-focus" type="button" size="sm" variant="ghost" className="h-8 w-8 rounded-lg p-0 text-muted-foreground hover:text-foreground"
          onClick={() => setSidebarOpen((v) => !v)} aria-pressed={!sidebarOpen} title={sidebarOpen ? "隐藏曲库，专注看谱" : "恢复曲库栏"}>
          {sidebarOpen ? <Maximize2 className="size-3.5" /> : <Minimize2 className="size-3.5" />}
        </Button>
        </>}
      </div>
    </header>
  );
}

const workspaces = {
  compose: { label: "写谱编曲", short: "写谱", icon: PenLine },
  practice: { label: "上琴练曲", short: "练琴", icon: Music },
  drill: { label: "每日练功", short: "练功", icon: Flame },
  theory: { label: "扒谱与指板", short: "指板", icon: Compass },
} satisfies Record<StudioMode, { label: string; short: string; icon: typeof Music }>;

export function WorkspaceNav({ mode, switchMode, openSettings, update, bottom = false, compactRail = false, settingsActive = false, inlineSettings = false }: {
  openSettings: () => void;
  update?: string;
  bottom?: boolean;
  compactRail?: boolean;
  settingsActive?: boolean;
  inlineSettings?: boolean;
  mode: StudioMode;
  switchMode: (next: StudioMode) => void;
}) {
  const [compact, setCompact] = useState(() => localStorage.getItem("stringnote.compactNav") === "1");
  const iconOnly = compact || compactRail;
  const Toggle = compact ? PanelLeftOpen : PanelLeftClose;
  const action = compact ? "展开模式栏" : "收起模式栏";
  return (
    <nav aria-label="工作区模式" className={bottom ? "android-bottom-nav" : "studio-modes"} data-compact={!bottom && iconOnly || undefined}>
      {!bottom && !compactRail && <button className="mode-toggle" type="button" aria-label={action} aria-expanded={!compact} title={action}
        onClick={() => {
          localStorage.setItem("stringnote.compactNav", compact ? "0" : "1");
          setCompact(!compact);
        }}><Toggle size={17} /></button>}
      {(Object.keys(workspaces) as StudioMode[]).map(id => {
        const { label, short, icon: Icon } = workspaces[id];
        return (
          <button key={id} type="button" aria-pressed={!settingsActive && mode === id} aria-label={label}
            title={label} onClick={() => switchMode(id)}>
            <Icon aria-hidden="true" size={20} strokeWidth={1.75} />
            {(bottom || !iconOnly) && <span>{short}</span>}
          </button>
        );
      })}
      <button id="open-settings" aria-label="设置" type="button" className={bottom ? undefined : "mt-auto"} aria-haspopup={inlineSettings ? undefined : "dialog"} aria-pressed={inlineSettings ? settingsActive : undefined}
        title={update ? "设置 · 发现新版本 v" + update : "设置与曲库备份"} onClick={openSettings}>
        <Settings size={19} strokeWidth={1.75} />{(bottom || !iconOnly) && <span>设置</span>}
        {update && <span className="absolute right-2 top-1 size-2 rounded-full bg-primary" aria-label="有可用更新" />}
      </button>
    </nav>
  );
}
