import logo from "../../../../assets/icons/logo64.png";
import { usePlatform } from "@/platform";
import { DropdownMenu } from "radix-ui";
import {
  AlertCircle, Check, ChevronDown, ChevronLeft, ChevronRight, Compass, Download, Ellipsis, Flame, FolderOpen, Guitar, HelpCircle, Moon,
  Music, PanelLeftClose, PanelLeftOpen, PenLine, Plus, Redo2, Search, Settings, Share2, Sparkles, Sun, Undo2, Upload, X,
} from "lucide-react";
import { composeSaveBadgeLabel, type ComposeSaveStatus, type SongNavigationScopeInfo } from "@/lyric-draft";
import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { retryDynamicImport } from "@/services/lazy-module";
import type { ScoreLayout } from "@/score";
import type { OpenScore } from "@/session";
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
  menu: "none" | "import" | "export";
  setMenu: Dispatch<SetStateAction<"none" | "import" | "export">>;
  drawer: OverlayDrawer;
  isDark: boolean;
  toggleTheme: () => void;

  toggleDrawer: (target: Exclude<OverlayDrawer, "none">, shareTab?: "export" | "import") => void;
  onOpenCommandPalette: () => void;
  onTriggerImportFile: () => void;
  onTriggerLegacyDb: () => void;
  onOpenAiImport: () => void;
  onCreateBlank: () => void;
  onHistory: (action: "undo" | "redo") => void;
  undoLabel?: string;
  redoLabel?: string;
  saveStatus?: ComposeSaveStatus;
  onSaveCurrent: () => void;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  layout?: ScoreLayout;
  printLayout?: ScoreLayout;
  diagramsPending: boolean;
  onExportFile: (extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid") => void;
  canStepSong?: { prev: boolean; next: boolean };
  onStepSong?: (delta: -1 | 1) => void;
  songScope?: SongNavigationScopeInfo;
  onClearSongFilters?: () => void;
  onOpenRehearsalSetlist?: () => void;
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
  undoLabel,
  redoLabel,
  saveStatus = "saved",
  onSaveCurrent,
  perform,
  layout,
  printLayout,
  diagramsPending,
  onExportFile,
  canStepSong,
  onStepSong,
  songScope,
  onClearSongFilters,
  onOpenRehearsalSetlist,
}: StudioHeaderProps) {
  const { androidPractice, macosShell } = usePlatform();
  const modKey = macosShell ? "⌘" : "Ctrl ";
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
        <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
          onSelect={() => toggleDrawer("share", "export")}>
          <Share2 className="size-3.5 text-primary" aria-hidden="true" />分享曲谱
        </DropdownMenu.Item>
        <DropdownMenu.Item id="save-png" className="library-menu-item studio-file-menu-item"
          disabled={!(printLayout ?? layout)?.fitsPng || diagramsPending} onSelect={() => onExportFile("png")}>导出高清 PNG</DropdownMenu.Item>
        <DropdownMenu.Item id="save-pdf" className="library-menu-item studio-file-menu-item"
          disabled={!(printLayout ?? layout) || diagramsPending} onSelect={() => onExportFile("pdf")}>导出 A4 PDF</DropdownMenu.Item>
        {mode === "compose" && (
          <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
            disabled={!printLayout || diagramsPending || busy || saveStatus !== "saved"} onSelect={() => {
              if (!printLayout || saveStatus !== "saved") return;
              setMenu("none");
              void perform(async () => {
                const { printScore } = await retryDynamicImport(() => import("@/print"));
                printScore(printLayout);
              });
            }}>{saveStatus === "dirty" || saveStatus === "error" ? "打印 A4 谱面（请先保存歌词）" : "打印 A4 谱面（矢量）…"}</DropdownMenu.Item>
        )}
        <DropdownMenu.Item id="save-midi" className="library-menu-item studio-file-menu-item"
          onSelect={() => onExportFile("mid")}>导出标准 MIDI</DropdownMenu.Item>
        <DropdownMenu.Item id="save-score" className="library-menu-item studio-file-menu-item"
          onSelect={() => onExportFile("xianpu.json")}>{macosShell ? "导出 .xianpu" : "导出 .xianpu.json"}</DropdownMenu.Item>
        {current.backing && (
          <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
            onSelect={() => onExportFile("xianpu.zip")}>{androidPractice ? "分享练琴包 (.zip)" : macosShell ? "导出练琴包 (.xianpupack)" : "导出练琴包 (.zip)"}</DropdownMenu.Item>
        )}
      </>
    );

  return (
    <header className="studio-header" data-android-compact={compactAndroid || undefined} hidden={hiddenForSettings || (mode === "practice" && practiceFullscreen)}>
      <div className="studio-header-start">
        {!compactAndroid && <div className="studio-brand"><img src={logo} alt="" width="26" height="26" />弦笺</div>}
        <Button type="button" size="sm" variant="ghost"
          className="h-8 rounded-md bg-secondary/75 px-2.5 text-[12.5px] font-semibold text-foreground hover:bg-accent"
          aria-controls="studio-library" aria-expanded={sidebarOpen}
          title={sidebarOpen ? "收起曲库侧栏" : "展开曲库侧栏"}
          onClick={() => setSidebarOpen((v) => !v)}>
          {sidebarOpen
            ? <PanelLeftClose className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
            : <PanelLeftOpen className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />}
          <span className="studio-header-lib-label">曲库 ({libraryCount})</span>
        </Button>
        {mode === "practice" && score?.Title && (
          <div className="studio-song-switcher flex min-w-0 items-center gap-0.5 rounded-lg border border-border/80 bg-secondary/60 px-1 py-0.5">
            {onStepSong && (
              <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !canStepSong?.prev} title={canStepSong?.prev ? (songScope?.prevHint ?? "上一首（Alt+←）") : "已是当前范围第一首"} aria-label="上一首"
                onClick={() => onStepSong(-1)}>
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </Button>
            )}
            <span className="studio-header-song truncate px-1" title={score.Title}>{score.Title}</span>
            {songScope && (
              songScope.scopeName === "曲单" && onOpenRehearsalSetlist ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onOpenRehearsalSetlist}
                  title="查看或编辑排练曲单"
                  className={`studio-song-scope-badge inline-flex h-6 shrink-0 cursor-pointer items-center rounded px-1.5 text-[11.5px] font-medium tabular-nums outline-none transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 ${
                    songScope.outsideScope ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-background/80 text-muted-foreground"
                  }`}
                >
                  {songScope.badge}
                </button>
              ) : (
                <span
                  title={songScope.outsideScope ? songScope.prevHint : `当前切歌范围：${songScope.badge}`}
                  className={`studio-song-scope-badge inline-flex h-6 shrink-0 items-center rounded px-1.5 text-[11.5px] font-medium tabular-nums ${
                    songScope.outsideScope ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-background/80 text-muted-foreground"
                  }`}
                >
                  {songScope.badge}
                </span>
              )
            )}
            {songScope?.filtered && onClearSongFilters && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={onClearSongFilters}
                title="清除曲库筛选，恢复在全部曲谱中切歌"
                aria-label="清除曲库筛选"
                className="h-6 min-w-6 shrink-0 gap-0.5 rounded px-1.5 text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
                {!compactAndroid && "全部"}
              </Button>
            )}
            {onStepSong && (
              <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 rounded-md p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !canStepSong?.next} title={canStepSong?.next ? (songScope?.nextHint ?? "下一首（Alt+→）") : "已是当前范围最后一首"} aria-label="下一首"
                onClick={() => onStepSong(1)}>
                <ChevronRight className="size-3.5" aria-hidden="true" />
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
                  className="h-8 rounded-lg border-[var(--tint-border)] bg-accent px-3 text-[12.5px] font-semibold text-accent-foreground hover:brightness-95">
                  <Plus className="size-3.5" aria-hidden="true" />导入<ChevronDown className="size-3.5 opacity-70" aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu studio-file-menu" align="start" sideOffset={5} collisionPadding={8}>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => { setMenu("none"); onTriggerImportFile(); }}>
                    <FolderOpen className="size-3.5 text-primary" aria-hidden="true" />文件 (GP / LRC / JSON / PNG)
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={onOpenAiImport}>
                    <Sparkles className="size-3.5 text-primary" aria-hidden="true" />AI 识谱与编排
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => toggleDrawer("share", "import")}>
                    <Share2 className="size-3.5 text-primary" aria-hidden="true" />导入好友分享
                  </DropdownMenu.Item>
                  {!compactAndroid && <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => { setMenu("none"); onTriggerLegacyDb(); }}>
                    <Upload className="size-3.5 text-muted-foreground" aria-hidden="true" />导入旧版曲库（.db / .json）
                  </DropdownMenu.Item>}
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    disabled={busy} onSelect={() => { setMenu("none"); onCreateBlank(); }}>
                    <Plus className="size-3.5 text-primary" aria-hidden="true" />新建空白曲谱
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {!compactAndroid && <div className="studio-header-history inline-flex h-8 items-center gap-0.5" role="group" aria-label="撤销与重做">
              <Button id="undo" type="button" size="sm" variant="ghost" className="h-7 w-7 rounded-md p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !current?.history.canUndo}
                aria-label={undoLabel ? `撤销：${undoLabel}` : "撤销"}
                onClick={() => onHistory("undo")}
                title={
                  !current
                    ? "请先打开曲谱后再撤销"
                    : !current.history.canUndo
                      ? `暂无可撤销操作 (${macosShell ? "⌘Z" : "Ctrl+Z"})`
                      : undoLabel
                        ? `撤销：${undoLabel} (${macosShell ? "⌘Z" : "Ctrl+Z"})`
                        : `撤销 (${macosShell ? "⌘Z" : "Ctrl+Z"})`
                }>
                <Undo2 className="size-3.5" aria-hidden="true" />
              </Button>
              <Button id="redo" type="button" size="sm" variant="ghost" className="h-7 w-7 rounded-md p-0 text-muted-foreground hover:text-foreground"
                disabled={busy || !current?.history.canRedo}
                aria-label={redoLabel ? `重做：${redoLabel}` : "重做"}
                onClick={() => onHistory("redo")}
                title={
                  !current
                    ? "请先打开曲谱后再重做"
                    : !current.history.canRedo
                      ? `暂无可重做操作 (${macosShell ? "⌘Y" : "Ctrl+Y"})`
                      : redoLabel
                        ? `重做：${redoLabel} (${macosShell ? "⌘Y" : "Ctrl+Y"})`
                        : `重做 (${macosShell ? "⌘Y" : "Ctrl+Y"})`
                }>
                <Redo2 className="size-3.5" aria-hidden="true" />
              </Button>
            </div>}
          </>
        )}
      </div>

      <div className="studio-context">
        <strong className="studio-context-mode">{workspaces[mode].label}</strong>
        {mode === "compose" && score?.Title && <span className="studio-context-title truncate" title={score.Title}>{score.Title}</span>}
      </div>
      {/* Right Tools & Export */}
      <div className="studio-header-actions">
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
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy || !current} onSelect={onSaveCurrent}>
                    {saveStatus === "dirty" ? "保存当前歌词草稿" : saveStatus === "error" ? "重试保存歌词" : "保存曲谱"}
                  </DropdownMenu.Item>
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
          <Button type="button" size="sm"
            variant={saveStatus === "dirty" || saveStatus === "error" ? "outline" : "ghost"}
            data-save-status={saveStatus}
            className={`studio-header-save h-8 rounded-md px-2 text-[12px] font-medium ${
              saveStatus === "error"
                ? "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15"
                : saveStatus === "dirty"
                  ? "border-amber-500/45 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            }`}
            disabled={busy} onClick={onSaveCurrent}
            title={
              saveStatus === "error"
                ? `歌词保存失败，草稿仍保留在输入框 · 点击或按 ${macosShell ? "⌘S" : "Ctrl+S"} 重试`
                : saveStatus === "dirty"
                  ? `原位歌词尚未提交 · 点击或按 ${macosShell ? "⌘S" : "Ctrl+S"} 保存`
                  : `编辑已保存至本地曲库 · 点击或按 ${macosShell ? "⌘S" : "Ctrl+S"} 校验同步`
            }>
            {saveStatus === "error" ? (
              <AlertCircle className="size-3.5 text-destructive" aria-hidden="true" />
            ) : saveStatus === "dirty" ? (
              <PenLine className="size-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            ) : (
              <Check className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
            )}
            <span className="studio-header-save-label">{composeSaveBadgeLabel(saveStatus)}</span>
          </Button>
        )}
        {current && mode === "practice" && (
          <Button type="button" size="sm" variant={drawer === "harmony" ? "secondary" : "ghost"}
            className="studio-header-harmony-btn h-8 rounded-md px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground" disabled={busy}
            onClick={() => toggleDrawer("harmony")}>
            <Sparkles className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" /><span className="studio-header-action-label">选调/和声</span>
          </Button>
        )}
        {(mode === "compose" || mode === "practice") && (
          <DropdownMenu.Root modal={false} open={menu === "export"} onOpenChange={(open) => {
            setMenu((prev) => open ? "export" : prev === "export" ? "none" : prev);
          }}>
            <DropdownMenu.Trigger asChild>
              <Button type="button" size="sm" disabled={busy || !current}
                title={!current ? "请先打开曲谱后再导出或分享" : "导出谱面或分享曲谱"}
                className="h-8 rounded-lg bg-primary px-3 text-[12.5px] font-semibold text-primary-foreground shadow-xs hover:bg-primary/90">
                <Download className="size-3.5" aria-hidden="true" />导出<ChevronDown className="size-3.5 opacity-80" aria-hidden="true" />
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
          onClick={onOpenCommandPalette} aria-label={`打开快捷命令面板 (${modKey}K)`} title={`打开快捷命令面板 (${modKey}K) · 按 ? 查看快捷键`}>
          <Search className="size-3.5" aria-hidden="true" />
          <span className="studio-header-cmd-label">快捷命令</span>
          <kbd className="rounded border border-border/80 bg-background px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-muted-foreground">{modKey}K</kbd>
        </Button>
        <Button type="button" size="sm" variant={drawer === "tuner" ? "secondary" : "ghost"}
          aria-pressed={drawer === "tuner"}
          aria-label="吉他实时调音器"
          className="h-8 rounded-md px-2 text-[12.5px] text-muted-foreground hover:text-foreground"
          title="吉他实时调音器"
          onClick={() => toggleDrawer("tuner")}>
          <Guitar className="size-3.5" aria-hidden="true" /><span className="studio-header-action-label">调音</span>
        </Button>

        <Button type="button" size="sm" variant="ghost" className="h-8 w-8 rounded-lg p-0 text-muted-foreground hover:text-foreground"
          onClick={toggleTheme} aria-label={isDark ? "切换浅色工作室主题" : "切换夜间练琴深色主题"}
          title={isDark ? "切换浅色工作室主题" : "切换夜间练琴深色主题"}>
          {isDark ? <Sun className="size-3.5 text-amber-400" aria-hidden="true" /> : <Moon className="size-3.5" aria-hidden="true" />}
        </Button>
        </>}
      </div>
    </header>
  );
}

const workspaces = {
  compose: { label: "写谱编曲", short: "写谱", icon: PenLine, toggleKey: "" },
  practice: { label: "上琴练曲", short: "练琴", icon: Music, toggleKey: "F5" },
  drill: { label: "每日练功", short: "练功", icon: Flame, toggleKey: "F7" },
  theory: { label: "扒谱与指板", short: "指板", icon: Compass, toggleKey: "F6" },
} satisfies Record<StudioMode, { label: string; short: string; icon: typeof Music; toggleKey: string }>;

export function WorkspaceNav({ mode, switchMode, openSettings, openShortcuts, update, bottom = false, compactRail = false, settingsActive = false, inlineSettings = false }: {
  openSettings: () => void;
  openShortcuts?: () => void;
  update?: string;
  bottom?: boolean;
  compactRail?: boolean;
  settingsActive?: boolean;
  inlineSettings?: boolean;
  mode: StudioMode;
  switchMode: (next: StudioMode) => void;
}) {
  const { macosShell } = usePlatform();
  const mod = macosShell ? "⌘" : "Ctrl+";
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
        }}><Toggle size={17} aria-hidden="true" /></button>}
      {(Object.keys(workspaces) as StudioMode[]).map((id, idx) => {
        const { label, short, icon: Icon, toggleKey } = workspaces[id];
        const shortcutHint = toggleKey ? `${mod}${idx + 1} · 单键 ${toggleKey} 进出` : `${mod}${idx + 1}`;
        return (
          <button key={id} type="button" aria-pressed={!settingsActive && mode === id} aria-label={label}
            title={`${label} (${shortcutHint})`} onClick={() => switchMode(id)}>
            <Icon aria-hidden="true" size={20} strokeWidth={1.75} />
            {(bottom || !iconOnly) && <span>{short}</span>}
          </button>
        );
      })}
      {!bottom && openShortcuts && (
        <button type="button" className="mt-auto mode-help" aria-label="快捷键速查 (?)" title="快捷键速查 (?)" onClick={openShortcuts}>
          <HelpCircle size={18} strokeWidth={1.75} aria-hidden="true" />
          {!iconOnly && <span>快捷键</span>}
        </button>
      )}
      <button id="open-settings" aria-label="设置" type="button" className={bottom ? undefined : openShortcuts ? undefined : "mt-auto"} aria-haspopup={inlineSettings ? undefined : "dialog"} aria-pressed={inlineSettings ? settingsActive : undefined}
        title={update ? "设置 · 发现新版本 v" + update : "设置与曲库备份"} onClick={openSettings}>
        <Settings size={19} strokeWidth={1.75} aria-hidden="true" />{(bottom || !iconOnly) && <span>设置</span>}
        {update && <span className="absolute right-2 top-1 size-2 rounded-full bg-primary" aria-label="有可用更新" />}
      </button>
    </nav>
  );
}
