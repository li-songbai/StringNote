import type { PracticeSettings } from "@/api/score-types";
import { useEffect, useRef, useState } from "react";
import { LazyModuleBoundary, lazyWithRetry } from "@/components/lazy-module-boundary";
import type { ChangeEvent, Dispatch, ReactNode, SetStateAction } from "react";
import { DropdownMenu } from "radix-ui";
import {
  ArrowDownToLine,
  AudioLines,
  ChevronDown,
  Ellipsis,
  Keyboard,
  Link2Off,
  LogOut,
  Maximize2,
  Minimize2,
  Package,
  Pause,
  Pencil,
  Play,
  SlidersHorizontal,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { StudioSelect } from "@/components/studio-select";
import { tabTitle } from "@/tab";
import { Metronome } from "@/components/metronome";
import { PracticeVolumeMixer } from "@/components/practice-volume-mixer";
import {
  formatPracticeVolumeSummary,
  hasMutedPracticeChannel,
  resolvePracticeTransportKind,
} from "@/backing-tempo";
import {
  usePracticeVolumes,
  type GuitarTone,
  type Message,
  type OpenScore,
} from "@/session";
import type { LibrarySummary, PracticePrimaryMode } from "@/api/studio-types";
import type { ReadingMode } from "@/reading-mode";

const Backing = lazyWithRetry(() => import("@/components/backing").then((m) => ({ default: m.Backing })));

const SCROLL_SPEED_OPTIONS = [
  [14, "极慢"],
  [24, "慢速"],
  [38, "中速"],
  [54, "较快"],
  [74, "快速"],
] as const;

export interface PracticeDockProps {
  compactAndroid?: boolean;
  rehearsalControls?: ReactNode;
  zoomControls?: ReactNode;
  pageControls?: ReactNode;
  tabSection: number;
  selectSection: (index: number) => void;
  previewing: boolean;
  previewPaused?: boolean;
  tabPreparing?: boolean;
  toggleTab: () => void;
  stopTab?: () => void;
  current: OpenScore | null;
  rows: LibrarySummary[];
  busy: boolean;
  openedVersion: number;
  composeTone: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  autoTabClick: boolean;
  practicePrimaryMode?: PracticePrimaryMode;
  setPracticePrimaryMode?: (mode: PracticePrimaryMode) => void;
  onTogglePrimaryScroll?: () => void;
  practiceScroll: boolean;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  practiceScrollSpeed: number;
  setPracticeScrollSpeed: Dispatch<SetStateAction<number>>;
  practiceMixerOpen: boolean;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  canPracticeFullscreen: boolean;
  practiceFullscreen: boolean;
  onChangeFullscreen: (enabled: boolean) => void;
  readingMode?: ReadingMode;
  onChangeReadingMode?: (mode: ReadingMode) => void;
  onOpenTuner: () => void;
  onSyncScoreBpm?: (bpm: number) => void;
  onOpenShortcuts?: () => void;
  onEditFromPractice?: () => void;
  onPrepareAttachBacking?: (target: OpenScore) => void;
  onAttachBacking: (event: ChangeEvent<HTMLInputElement>) => void;
  onDetachBacking: () => void;
  onExportPack: () => void;
  onExitPractice: () => void;
  savePracticeSettings: (base: OpenScore, settings: PracticeSettings) => Promise<void>;
  message: Message;
}

export function PracticeDock({
  compactAndroid = false,
  rehearsalControls,
  zoomControls,
  pageControls,
  tabSection,
  selectSection,
  previewing,
  previewPaused = false,
  tabPreparing = false,
  toggleTab,
  stopTab,
  current,
  rows,
  busy,
  openedVersion,
  composeTone,
  onToneChange,
  autoTabClick,
  practicePrimaryMode = "scroll",
  setPracticePrimaryMode,
  onTogglePrimaryScroll,
  practiceScroll,
  setPracticeScroll,
  practiceScrollSpeed,
  setPracticeScrollSpeed,
  practiceMixerOpen,
  setPracticeMixerOpen,
  canPracticeFullscreen,
  practiceFullscreen,
  onChangeFullscreen,
  readingMode = "original",
  onChangeReadingMode,
  onOpenTuner,
  onSyncScoreBpm,
  onOpenShortcuts,
  onEditFromPractice,
  onPrepareAttachBacking,
  onAttachBacking,
  onDetachBacking,
  onExportPack,
  onExitPractice,
  savePracticeSettings,
  message,
}: PracticeDockProps) {
  const [androidSheetOpen, setAndroidSheetOpen] = useState(false);
  const [scrollMenuOpen, setScrollMenuOpen] = useState(false);
  const [dockWidth, setDockWidth] = useState(0);
  const scrollAnchorRef = useRef<HTMLDivElement>(null);
  const mixerAnchorRef = useRef<HTMLDivElement>(null);
  const backingPickerRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = dockRef.current;
    if (!el || compactAndroid) return;
    const measure = () => {
      if (el.clientWidth > 0) setDockWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [compactAndroid]);
  const compactDock = !compactAndroid && dockWidth > 0 && dockWidth < 920;
  const volumes = usePracticeVolumes();
  const score = current?.score;
  const hasBacking = Boolean(current?.backing);
  const hasLyricContent = Boolean(
    score && score.Lines.some((line) => line.Text.trim().length > 0 || line.Chords.length > 0 || Boolean(line.PartTitle?.trim())),
  );
  const hasVisibleTabs = Boolean(score && score.ShowTabSections !== false && score.TabSections.length > 0);
  const transport = resolvePracticeTransportKind({
    hasBacking,
    hasLyricContent,
    hasVisibleTabs,
    preferredMixedMode: practicePrimaryMode,
  });
  const practiceTab = transport.kind === "tab" && score
    ? score.TabSections[tabSection]
    : undefined;
  const hasTabAutoFollow = Boolean(
    practiceTab || (hasBacking && hasVisibleTabs),
  );
  const showPrimaryScroll = transport.kind === "scroll" || practiceScroll;
  const togglePrimaryScroll = () => {
    if (onTogglePrimaryScroll) onTogglePrimaryScroll();
    else setPracticeScroll((active) => !active);
  };

  useEffect(() => {
    if (!compactAndroid || !androidSheetOpen || hasBacking) return;
    function close() {
      setAndroidSheetOpen(false);
      setPracticeMixerOpen(false);
    }
    function pointer(event: PointerEvent) {
      if (
        event.target instanceof Element &&
        !dockRef.current?.contains(event.target) &&
        !event.target.closest("[data-radix-popper-content-wrapper], [role=listbox]")
      ) {
        close();
      }
    }
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("[role=listbox]")) return;
      event.preventDefault();
      close();
    }
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", pointer);
      document.removeEventListener("keydown", key);
    };
  }, [compactAndroid, androidSheetOpen, hasBacking, setPracticeMixerOpen]);

  function triggerAttachBacking() {
    if (busy || !current) return;
    onPrepareAttachBacking?.(current);
    backingPickerRef.current?.click();
  }

  const scrollSpeedLabel =
    SCROLL_SPEED_OPTIONS.find(([speed]) => speed === practiceScrollSpeed)?.[1] ?? "中速";

  const scrollSplitControl = (
    <Popover open={scrollMenuOpen} onOpenChange={setScrollMenuOpen}>
      <PopoverAnchor asChild>
        <div ref={scrollAnchorRef} className="practice-scene-item inline-flex items-center gap-0.5">
          <Button
            type="button"
            size="xs"
            className={practiceTab || hasBacking ? "practice-dock-button" : "practice-dock-button practice-dock-scroll"}
            variant={transport.kind === "scroll" && !practiceScroll ? "default" : "outline"}
            disabled={!current}
            aria-pressed={practiceScroll}
            aria-keyshortcuts={transport.kind === "scroll" ? "Space" : undefined}
            title={`${practiceScroll ? "暂停" : "开始"}无声自动滚屏（速度：${scrollSpeedLabel}${transport.kind === "scroll" ? " · 空格" : ""}）`}
            onClick={togglePrimaryScroll}
          >
            {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
            {practiceScroll
              ? "暂停滚屏"
              : practiceTab || hasBacking
                ? "无声滚屏"
                : compactDock
                  ? "开始滚屏"
                  : `开始滚屏 · ${scrollSpeedLabel}`}
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="outline"
            className="practice-dock-button practice-dock-chevron"
            aria-label={`自动滚屏速度（当前 ${scrollSpeedLabel}）`}
            aria-expanded={scrollMenuOpen}
            disabled={!current}
            title={`自动滚屏速度：${scrollSpeedLabel}`}
            onClick={() => setScrollMenuOpen((open) => !open)}
          >
            <ChevronDown aria-hidden="true" />
          </Button>
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        data-dock-popover="nonmodal"
        onPointerDownOutside={(event) => {
          if (scrollAnchorRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
        className="grid w-44 gap-2 rounded-xl border-border bg-popover p-2.5 text-popover-foreground shadow-xl"
      >
        <strong className="text-xs font-semibold">自动滚屏速度</strong>
        <div className="grid grid-cols-3 gap-1">
          {SCROLL_SPEED_OPTIONS.map(([speed, label]) => (
            <Button
              key={speed}
              type="button"
              size="xs"
              variant={practiceScrollSpeed === speed ? "secondary" : "outline"}
              aria-pressed={practiceScrollSpeed === speed}
              onClick={() => {
                setPracticeScrollSpeed(speed);
                setScrollMenuOpen(false);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );

  const overflowMenu = (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          className="practice-dock-button practice-dock-icon"
          aria-label="更多练琴与伴奏操作"
          title="更多练琴与伴奏操作"
          disabled={busy}
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="library-menu studio-file-menu z-50 min-w-44"
        >
          {current && hasBacking && (
            <>
              <DropdownMenu.Item
                className="library-menu-item studio-file-menu-item"
                disabled={busy}
                onSelect={() => triggerAttachBacking()}
              >
                <Upload className="size-3.5 text-primary" aria-hidden="true" />
                更换伴奏
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="library-menu-item studio-file-menu-item"
                disabled={busy}
                onSelect={() => onExportPack()}
              >
                <Package className="size-3.5 text-primary" aria-hidden="true" />
                导出练琴包 (.zip)
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="library-menu-item studio-file-menu-item text-destructive"
                disabled={busy}
                onSelect={() => onDetachBacking()}
              >
                <Link2Off className="size-3.5" aria-hidden="true" />
                解除伴奏绑定
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          {current && !hasBacking && (
            <>
              <DropdownMenu.Item
                className="library-menu-item studio-file-menu-item"
                disabled={busy}
                onSelect={() => triggerAttachBacking()}
              >
                <Upload className="size-3.5 text-primary" aria-hidden="true" />
                绑定伴奏
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          {hasTabAutoFollow && current && (
            <>
              <DropdownMenu.Item
                className="library-menu-item studio-file-menu-item"
                onSelect={() => setPracticeScroll((active) => !active)}
              >
                {practiceScroll ? <Pause className="size-3.5 text-primary" aria-hidden="true" /> : <ArrowDownToLine className="size-3.5 text-primary" aria-hidden="true" />}
                {practiceScroll ? `暂停定时滚屏（${scrollSpeedLabel}）` : `定时滚屏 · 无声看谱（${scrollSpeedLabel}）`}
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          <DropdownMenu.Item
            className="library-menu-item studio-file-menu-item"
            onSelect={() => onOpenTuner()}
          >
            <AudioLines className="size-3.5 text-primary" aria-hidden="true" />
            调音器
          </DropdownMenu.Item>
          {current && onEditFromPractice && (
            <DropdownMenu.Item
              className="library-menu-item studio-file-menu-item"
              disabled={busy}
              onSelect={() => onEditFromPractice()}
            >
              <Pencil className="size-3.5 text-primary" aria-hidden="true" />
              编辑当前处 / 改谱 (E)
            </DropdownMenu.Item>
          )}
          {onChangeReadingMode && current && (
            <>
              <DropdownMenu.Item
                className="library-menu-item studio-file-menu-item"
                onSelect={() => onChangeReadingMode(readingMode === "reflow" ? "original" : "reflow")}
              >
                <SlidersHorizontal className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {readingMode === "reflow" ? "切回原版预览（840px）" : "开启随屏阅读（单栏重排）"}
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          {onOpenShortcuts && (
            <DropdownMenu.Item
              className="library-menu-item studio-file-menu-item"
              onSelect={() => onOpenShortcuts()}
            >
              <Keyboard className="size-3.5 text-muted-foreground" aria-hidden="true" />
              快捷键速查 (?)
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );

  const desktopSceneControls = (
    <div className="practice-scene-group">
      {current && hasBacking && showPrimaryScroll && scrollSplitControl}
      {current && !hasBacking && transport.kind === "tab" && practiceScroll && scrollSplitControl}
      {current && rehearsalControls && <div className="practice-scene-item">{rehearsalControls}</div>}
      {(practiceFullscreen || !current) && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="practice-dock-button"
          title="打开调音器"
          onClick={onOpenTuner}
        >
          <AudioLines aria-hidden="true" />
          调音
        </Button>
      )}
      {current && canPracticeFullscreen && (
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          className="practice-dock-button practice-dock-icon"
          aria-pressed={practiceFullscreen}
          aria-label={practiceFullscreen ? "退出全屏" : "全屏看谱"}
          title={practiceFullscreen ? "退出全屏（F11 / Esc）" : "全屏看谱（F11）"}
          onClick={() => onChangeFullscreen(!practiceFullscreen)}
        >
          {practiceFullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        </Button>
      )}
      {current && overflowMenu}
      {current && !compactDock && onEditFromPractice && (
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          className="practice-dock-button practice-dock-icon"
          disabled={busy}
          aria-label="编辑当前处 / 改谱"
          title="改谱 / 编辑当前小节（E）"
          onClick={onEditFromPractice}
        >
          <Pencil aria-hidden="true" />
        </Button>
      )}
      {!current && onOpenShortcuts && (
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          className="practice-dock-button practice-dock-icon"
          aria-label="快捷键速查"
          title="快捷键速查 (?)"
          onClick={onOpenShortcuts}
        >
          <Keyboard aria-hidden="true" />
        </Button>
      )}
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="practice-dock-button"
        title="回到写谱编曲（F5）"
        onClick={onExitPractice}
      >
        <LogOut aria-hidden="true" />
        退出
      </Button>
    </div>
  );

  const standaloneMuted = hasMutedPracticeChannel(volumes, { audition: Boolean(current), metronome: true });
  const standaloneSoundTooltip = formatPracticeVolumeSummary(volumes, { audition: Boolean(current), metronome: true });

  const androidScrollSpeedRow = (
    <div className="grid gap-2">
      {onChangeReadingMode && current && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>阅读视图</span>
          <div className="inline-flex rounded-md border border-border bg-secondary/75 p-0.5" role="group" aria-label="练琴阅读视图">
            <Button
              type="button"
              size="xs"
              variant={readingMode === "reflow" ? "secondary" : "ghost"}
              className="h-6 rounded-sm px-2 text-[11.5px]"
              aria-pressed={readingMode === "reflow"}
              onClick={() => onChangeReadingMode("reflow")}
            >
              随屏阅读
            </Button>
            <Button
              type="button"
              size="xs"
              variant={readingMode === "original" ? "secondary" : "ghost"}
              className="h-6 rounded-sm px-2 text-[11.5px]"
              aria-pressed={readingMode === "original"}
              onClick={() => onChangeReadingMode("original")}
            >
              原版预览
            </Button>
          </div>
        </div>
      )}
      {hasTabAutoFollow && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>定时滚屏（无声看谱）</span>
          <Button
            type="button"
            size="xs"
            variant={practiceScroll ? "secondary" : "outline"}
            disabled={!current}
            aria-pressed={practiceScroll}
            onClick={() => setPracticeScroll((active) => !active)}
          >
            {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
            {practiceScroll ? "暂停滚屏" : "开启滚屏"}
          </Button>
        </div>
      )}
      <label className="flex items-center justify-between gap-2 text-xs">
        <span>自动滚屏速度</span>
        <NativeSelect
          size="sm"
          aria-label="自动滚屏速度"
          value={practiceScrollSpeed}
          onChange={(event) => setPracticeScrollSpeed(Number(event.currentTarget.value))}
        >
          {SCROLL_SPEED_OPTIONS.map(([speed, label]) => (
            <NativeSelectOption key={speed} value={speed}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
    </div>
  );

  return (
    <section
      ref={dockRef}
      className="practice-dock"
      data-android-dock={compactAndroid || undefined}
      data-compact-dock={compactDock || undefined}
      data-has-backing={hasBacking || undefined}
      data-practice-transport={current ? transport.kind : "standalone"}
      aria-label="练琴专注模式"
    >
      {/* Keep the file picker mounted outside menus so closing DropdownMenu never drops onChange. */}
      <input
        ref={backingPickerRef}
        type="file"
        hidden
        accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4"
        disabled={busy || !current}
        onChange={onAttachBacking}
      />

      {current?.backing ? (
        <LazyModuleBoundary label="伴奏控制" fallback={null}>
          <Backing
            key={openedVersion}
            compactAndroid={compactAndroid}
            info={current.backing}
            scoreBpm={current.score.Bpm}
            message={message}
            scoreId={current.id}
            revision={current.revision}
            sections={current.score.ShowTabSections === false ? [] : current.score.TabSections}
            songTitle={current.score.Title.trim() || rows.find((row) => row.id === current.id)?.title}
            defaultTone={composeTone}
            onToneChange={onToneChange}
            mixerOpen={practiceMixerOpen}
            onMixerOpenChange={setPracticeMixerOpen}
            sceneControls={desktopSceneControls}
            practiceScroll={practiceScroll}
            onTogglePracticeScroll={showPrimaryScroll ? () => setPracticeScroll((active) => !active) : undefined}
            androidSceneTools={
              compactAndroid ? (
                <div className="grid gap-2.5 border-t border-border pt-2.5">
                  {androidScrollSpeedRow}
                  {pageControls && <div className="flex items-center justify-between gap-2 text-xs"><span>多页翻页</span>{pageControls}</div>}
                  {zoomControls && <div className="android-practice-zoom">{zoomControls}</div>}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {rehearsalControls}
                    {current && onEditFromPractice && (
                      <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => { setAndroidSheetOpen(false); onEditFromPractice(); }}>
                        <Pencil aria-hidden="true" />
                        改谱
                      </Button>
                    )}
                    <Button type="button" size="xs" variant="outline" onClick={onOpenTuner}>
                      <AudioLines aria-hidden="true" />
                      调音
                    </Button>
                    <Button type="button" size="xs" variant="outline" onClick={onExitPractice}>
                      <LogOut aria-hidden="true" />
                      退出练琴
                    </Button>
                  </div>
                </div>
              ) : undefined
            }
            onReplaceBacking={triggerAttachBacking}
            onDetach={onDetachBacking}
            autoClick={autoTabClick}
            saveSettings={(bpm, syncOffset, loopRange, speedRatio) =>
              savePracticeSettings(current, { bpm, syncOffset, loopRange, speedRatio })}
            exportPack={onExportPack}
            exportDisabled={busy}
          />
        </LazyModuleBoundary>
      ) : (
        <div className="practice-dock-primary" data-standalone={!current || undefined}>
          <div className="practice-dock-lead">
          {!current && !compactAndroid && (
            <span className="practice-dock-caption" aria-label="独立练琴工具">
              独立工具
            </span>
          )}
          {current && transport.canChooseMixedMode && setPracticePrimaryMode && (
            <div
              className="inline-flex shrink-0 items-center rounded-lg border border-[var(--dock-border)] bg-[var(--dock-surface)] p-0.5"
              role="group"
              aria-label="练琴主动作（空格与主按钮）"
            >
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className={`h-6 rounded-md px-2 text-[11.5px] font-medium ${
                  practicePrimaryMode === "scroll"
                    ? "bg-[var(--dock-control-bg)] text-[var(--dock-ink)] shadow-2xs hover:bg-[var(--dock-control-bg)] hover:text-[var(--dock-ink)]"
                    : "text-[var(--dock-muted)] hover:bg-[var(--dock-control-bg)]/55 hover:text-[var(--dock-ink)]"
                }`}
                aria-pressed={practicePrimaryMode === "scroll"}
                title="主按钮与空格执行无声自动滚屏"
                onClick={() => {
                  if (previewing && stopTab) stopTab();
                  setPracticePrimaryMode("scroll");
                }}
              >
                滚屏
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className={`h-6 rounded-md px-2 text-[11.5px] font-medium ${
                  practicePrimaryMode === "tab"
                    ? "bg-[var(--dock-control-bg)] text-[var(--dock-ink)] shadow-2xs hover:bg-[var(--dock-control-bg)] hover:text-[var(--dock-ink)]"
                    : "text-[var(--dock-muted)] hover:bg-[var(--dock-control-bg)]/55 hover:text-[var(--dock-ink)]"
                }`}
                aria-pressed={practicePrimaryMode === "tab"}
                title="主按钮与空格试听六线谱段落音频"
                onClick={() => {
                  if (practiceScroll) setPracticeScroll(false);
                  setPracticePrimaryMode("tab");
                }}
              >
                六线谱
              </Button>
            </div>
          )}
          {current && !compactAndroid && transport.kind === "scroll" && scrollSplitControl}
          {current && practiceTab && score && (
            <>
              {score.TabSections.length > 1 ? (
                <StudioSelect
                  label="练琴谱段"
                  className="tab-section-select"
                  value={tabSection}
                  disabled={previewing || busy}
                  options={score.TabSections.map((item, index) => [index, `${index + 1} · ${tabTitle(item)}`])}
                  onChange={(value) => selectSection(Number(value))}
                />
              ) : !compactAndroid && !compactDock ? (
                <span className="practice-dock-target-badge" title={`当前试听谱段：${tabTitle(practiceTab)}`}>
                  {tabTitle(practiceTab)}
                </span>
              ) : null}
              <div className="inline-flex items-center gap-1">
                <Button
                  type="button"
                  className="practice-dock-button practice-dock-play"
                  disabled={busy}
                  aria-pressed={previewing && !previewPaused}
                  aria-keyshortcuts="Space"
                  title={`${tabTitle(practiceTab)}（空格试听/暂停）`}
                  onClick={toggleTab}
                >
                  {tabPreparing ? (
                    <>
                      <Play aria-hidden="true" />
                      准备中…
                    </>
                  ) : previewing && !previewPaused ? (
                    <>
                      <Pause aria-hidden="true" />
                      暂停试听
                    </>
                  ) : previewing && previewPaused ? (
                    <>
                      <Play aria-hidden="true" />
                      继续试听
                    </>
                  ) : (
                    <>
                      <Play aria-hidden="true" />
                      {compactAndroid ? "试听" : compactDock ? "试听谱段" : "试听六线谱"}
                    </>
                  )}
                </Button>
                {previewing && stopTab && (
                  <Button
                    type="button"
                    size={compactAndroid ? undefined : "icon-xs"}
                    variant="outline"
                    className={compactAndroid ? "practice-dock-button practice-dock-stop-icon" : "practice-dock-button practice-dock-icon"}
                    disabled={busy}
                    aria-label="停止六线谱试听并回到开头"
                    title="停止六线谱试听并回到开头（Esc）"
                    onClick={stopTab}
                  >
                    <Square aria-hidden="true" />
                  </Button>
                )}
              </div>
            </>
          )}

          <Metronome
            key={current ? openedVersion : "standalone"}
            scoreBpm={score?.Bpm}
            compact={compactAndroid}
            onSyncScoreBpm={current ? onSyncScoreBpm : undefined}
            message={message}
          />
          </div>

          {!compactAndroid && (
            <>
              <span className="practice-dock-divider" aria-hidden="true" />
              <div className="practice-dock-secondary">
              <Popover open={practiceMixerOpen} onOpenChange={setPracticeMixerOpen}>
                <PopoverAnchor asChild>
                  <div ref={mixerAnchorRef} className="inline-flex items-center">
                    <Button
                      type="button"
                      size="xs"
                      className={compactDock ? "practice-dock-button practice-dock-icon" : "practice-dock-button"}
                      variant="outline"
                      aria-label={compactDock ? `声音与混音（${standaloneSoundTooltip}）` : undefined}
                      aria-expanded={practiceMixerOpen}
                      title={standaloneSoundTooltip}
                      onClick={() => setPracticeMixerOpen((open) => !open)}
                    >
                      {standaloneMuted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                      {!compactDock && "声音"}
                      {standaloneMuted && <span className="practice-status-dot practice-status-dot-muted" aria-hidden="true" />}
                      {!compactDock && <ChevronDown className="size-3 opacity-75" aria-hidden="true" />}
                    </Button>
                  </div>
                </PopoverAnchor>
                <PopoverContent
                  side="top"
                  align="center"
                  sideOffset={8}
                  collisionPadding={12}
                  data-dock-popover="nonmodal"
                  onPointerDownOutside={(event) => {
                    if (mixerAnchorRef.current?.contains(event.target as Node)) event.preventDefault();
                  }}
                  className="w-[min(264px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl"
                  aria-label="练琴声音"
                >
                  <PracticeVolumeMixer showAudition={Boolean(current)} showMetronome disabled={busy} message={message} />
                </PopoverContent>
              </Popover>

              {current && !compactDock && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="practice-dock-button"
                  disabled={busy}
                  onClick={triggerAttachBacking}
                >
                  <Upload aria-hidden="true" />
                  绑定伴奏
                </Button>
              )}

              {desktopSceneControls}
              </div>
            </>
          )}

          {compactAndroid && (
            <>
              {current && showPrimaryScroll && (
                <Button
                  type="button"
                  className="practice-dock-button"
                  variant={transport.kind === "scroll" && !practiceScroll ? "default" : "outline"}
                  disabled={!current}
                  aria-pressed={practiceScroll}
                  aria-keyshortcuts={transport.kind === "scroll" ? "Space" : undefined}
                  onClick={togglePrimaryScroll}
                >
                  {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
                  {practiceScroll ? "暂停" : "滚屏"}
                </Button>
              )}
              {current ? (
                <Button
                  type="button"
                  className="practice-dock-button android-practice-more"
                  variant="outline"
                  aria-expanded={androidSheetOpen}
                  onClick={() => setAndroidSheetOpen((open) => !open)}
                >
                  <SlidersHorizontal aria-hidden="true" />
                  设置
                </Button>
              ) : (
                <Button
                  type="button"
                  className="practice-dock-button"
                  variant="outline"
                  onClick={onOpenTuner}
                >
                  <AudioLines aria-hidden="true" />
                  调音
                </Button>
              )}
              <Button
                type="button"
                className="practice-dock-button"
                variant="outline"
                onClick={onExitPractice}
              >
                <LogOut aria-hidden="true" />
                退出
              </Button>
              {androidSheetOpen && (
                <div className="practice-android-sheet" data-dock-popover="nonmodal" aria-label="练琴设置">
                  <div className="grid gap-3">
                    <PracticeVolumeMixer showAudition showMetronome disabled={busy} message={message} />
                    <div className="grid gap-2 border-t border-border pt-2.5">
                      {androidScrollSpeedRow}
                      {pageControls && <div className="flex items-center justify-between gap-2 text-xs"><span>多页翻页</span>{pageControls}</div>}
                      {zoomControls && <div className="android-practice-zoom">{zoomControls}</div>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                      {rehearsalControls}
                      {current && onEditFromPractice && (
                        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => { setAndroidSheetOpen(false); onEditFromPractice(); }}>
                          <Pencil aria-hidden="true" />
                          改谱
                        </Button>
                      )}
                      {current && (
                        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={triggerAttachBacking}>
                          <Upload aria-hidden="true" />
                          绑定伴奏
                        </Button>
                      )}
                      <Button type="button" size="xs" variant="outline" onClick={onOpenTuner}>
                        <AudioLines aria-hidden="true" />
                        调音
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
