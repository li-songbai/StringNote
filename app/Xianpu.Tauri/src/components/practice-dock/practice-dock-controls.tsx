import { useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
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
  SlidersHorizontal,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { ReadingMode } from "@/reading-mode";
import type { OpenScore } from "@/session";

export const SCROLL_SPEED_OPTIONS = [
  [14, "极慢"],
  [24, "慢速"],
  [38, "中速"],
  [54, "较快"],
  [74, "快速"],
] as const;

export function PracticeScrollSplitControl({
  current,
  hasBacking,
  hasPracticeTab,
  isPrimaryScrollTransport,
  compactDock,
  practiceScroll,
  practiceScrollSpeed,
  setPracticeScrollSpeed,
  onTogglePrimaryScroll,
}: {
  current: OpenScore | null;
  hasBacking: boolean;
  hasPracticeTab: boolean;
  isPrimaryScrollTransport: boolean;
  compactDock: boolean;
  practiceScroll: boolean;
  practiceScrollSpeed: number;
  setPracticeScrollSpeed: Dispatch<SetStateAction<number>>;
  onTogglePrimaryScroll: () => void;
}) {
  const [scrollMenuOpen, setScrollMenuOpen] = useState(false);
  const scrollAnchorRef = useRef<HTMLDivElement>(null);
  const scrollSpeedLabel = SCROLL_SPEED_OPTIONS.find(([speed]) => speed === practiceScrollSpeed)?.[1] ?? "中速";

  return (
    <Popover open={scrollMenuOpen} onOpenChange={setScrollMenuOpen}>
      <PopoverAnchor asChild>
        <div ref={scrollAnchorRef} className="practice-scene-item inline-flex items-center gap-0.5">
          <Button
            type="button"
            size="xs"
            className={hasPracticeTab || hasBacking ? "practice-dock-button" : "practice-dock-button practice-dock-scroll"}
            variant={isPrimaryScrollTransport && !practiceScroll ? "default" : "outline"}
            disabled={!current}
            aria-pressed={practiceScroll}
            aria-keyshortcuts={isPrimaryScrollTransport ? "Space" : undefined}
            title={`${practiceScroll ? "暂停" : "开始"}无声自动滚屏（速度：${scrollSpeedLabel}${isPrimaryScrollTransport ? " · 空格" : ""}）`}
            onClick={onTogglePrimaryScroll}
          >
            {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
            {practiceScroll
              ? "暂停滚屏"
              : hasPracticeTab || hasBacking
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
            <Button key={speed} type="button" size="xs"
              variant={practiceScrollSpeed === speed ? "secondary" : "outline"}
              aria-pressed={practiceScrollSpeed === speed}
              onClick={() => { setPracticeScrollSpeed(speed); setScrollMenuOpen(false); }}>
              {label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function PracticeOverflowMenu({
  current,
  hasBacking,
  hasTabAutoFollow,
  busy,
  practiceScroll,
  scrollSpeedLabel,
  readingMode,
  onTriggerAttachBacking,
  onExportPack,
  onDetachBacking,
  onToggleScroll,
  onOpenTuner,
  onEditFromPractice,
  onChangeReadingMode,
  onCollapseDock,
  onOpenShortcuts,
}: {
  current: OpenScore | null;
  hasBacking: boolean;
  hasTabAutoFollow: boolean;
  busy: boolean;
  practiceScroll: boolean;
  scrollSpeedLabel: string;
  readingMode: ReadingMode;
  onTriggerAttachBacking: () => void;
  onExportPack: () => void;
  onDetachBacking: () => void;
  onToggleScroll: () => void;
  onOpenTuner: () => void;
  onEditFromPractice?: () => void;
  onChangeReadingMode?: (mode: ReadingMode) => void;
  onCollapseDock?: () => void;
  onOpenShortcuts?: () => void;
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="icon-xs" variant="outline" className="practice-dock-button practice-dock-icon"
          aria-label="更多练琴与伴奏操作" title="更多练琴与伴奏操作" disabled={busy}>
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="end" sideOffset={8} collisionPadding={12} className="library-menu studio-file-menu z-50 min-w-44">
          {current && hasBacking && (
            <>
              <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy} onSelect={onTriggerAttachBacking}>
                <Upload className="size-3.5 text-primary" aria-hidden="true" />更换伴奏
              </DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy} onSelect={onExportPack}>
                <Package className="size-3.5 text-primary" aria-hidden="true" />导出练琴包 (.zip)
              </DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item studio-file-menu-item text-destructive" disabled={busy} onSelect={onDetachBacking}>
                <Link2Off className="size-3.5" aria-hidden="true" />解除伴奏绑定
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          {current && !hasBacking && (
            <>
              <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy} onSelect={onTriggerAttachBacking}>
                <Upload className="size-3.5 text-primary" aria-hidden="true" />绑定伴奏
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          {hasTabAutoFollow && current && (
            <>
              <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={onToggleScroll}>
                {practiceScroll ? <Pause className="size-3.5 text-primary" aria-hidden="true" /> : <ArrowDownToLine className="size-3.5 text-primary" aria-hidden="true" />}
                {practiceScroll ? `暂停定时滚屏（${scrollSpeedLabel}）` : `定时滚屏 · 无声看谱（${scrollSpeedLabel}）`}
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={onOpenTuner}>
            <AudioLines className="size-3.5 text-primary" aria-hidden="true" />调音器
          </DropdownMenu.Item>
          {current && onEditFromPractice && (
            <DropdownMenu.Item className="library-menu-item studio-file-menu-item" disabled={busy} onSelect={onEditFromPractice}>
              <Pencil className="size-3.5 text-primary" aria-hidden="true" />编辑当前处 / 改谱 (E)
            </DropdownMenu.Item>
          )}
          {onChangeReadingMode && current && (
            <>
              <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                onSelect={() => onChangeReadingMode(readingMode === "reflow" ? "original" : "reflow")}>
                <SlidersHorizontal className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {readingMode === "reflow" ? "切回原版预览（840px）" : "开启随屏阅读（单栏重排）"}
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
            </>
          )}
          {onCollapseDock && (
            <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={onCollapseDock}>
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />收起练琴底栏
            </DropdownMenu.Item>
          )}
          {onOpenShortcuts && (
            <DropdownMenu.Item className="library-menu-item studio-file-menu-item" onSelect={onOpenShortcuts}>
              <Keyboard className="size-3.5 text-muted-foreground" aria-hidden="true" />快捷键速查 (?)
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function PracticeDesktopSceneControls({
  current,
  hasBacking,
  showScrollInScene,
  scrollSplitControl,
  rehearsalControls,
  practiceFullscreen,
  canPracticeFullscreen,
  compactDock,
  busy,
  overflowMenu,
  onOpenTuner,
  onChangeFullscreen,
  onCollapseDock,
  onEditFromPractice,
  onOpenShortcuts,
  onExitPractice,
}: {
  current: OpenScore | null;
  hasBacking: boolean;
  showScrollInScene: boolean;
  scrollSplitControl: ReactNode;
  rehearsalControls?: ReactNode;
  practiceFullscreen: boolean;
  canPracticeFullscreen: boolean;
  compactDock: boolean;
  busy: boolean;
  overflowMenu: ReactNode;
  onOpenTuner: () => void;
  onChangeFullscreen: (enabled: boolean) => void;
  onCollapseDock?: () => void;
  onEditFromPractice?: () => void;
  onOpenShortcuts?: () => void;
  onExitPractice: () => void;
}) {
  return (
    <div className="practice-scene-group">
      {current && showScrollInScene && scrollSplitControl}
      {current && rehearsalControls && <div className="practice-scene-item">{rehearsalControls}</div>}
      {(practiceFullscreen || !current) && (
        <Button type="button" size="xs" variant="outline" className="practice-dock-button" title="打开调音器" onClick={onOpenTuner}>
          <AudioLines aria-hidden="true" />调音
        </Button>
      )}
      {current && canPracticeFullscreen && (
        <Button type="button" size="icon-xs" variant="outline" className="practice-dock-button practice-dock-icon"
          aria-pressed={practiceFullscreen} aria-label={practiceFullscreen ? "退出全屏" : "全屏看谱"}
          title={practiceFullscreen ? "退出全屏（F11 / Esc）" : "全屏看谱（F11）"}
          onClick={() => onChangeFullscreen(!practiceFullscreen)}>
          {practiceFullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        </Button>
      )}
      {onCollapseDock && !compactDock && (
        <Button type="button" size="icon-xs" variant="outline" className="practice-dock-button practice-dock-icon"
          aria-label="收起练琴底栏" title="收起练琴底栏（保持播放、循环与速度）"
          onClick={onCollapseDock}>
          <ChevronDown aria-hidden="true" />
        </Button>
      )}
      {current && overflowMenu}
      {current && !compactDock && onEditFromPractice && (
        <Button type="button" size="icon-xs" variant="outline" className="practice-dock-button practice-dock-icon"
          disabled={busy} aria-label="编辑当前处 / 改谱" title="改谱 / 编辑当前小节（E）" onClick={onEditFromPractice}>
          <Pencil aria-hidden="true" />
        </Button>
      )}
      {!current && onOpenShortcuts && (
        <Button type="button" size="icon-xs" variant="outline" className="practice-dock-button practice-dock-icon"
          aria-label="快捷键速查" title="快捷键速查 (?)" onClick={onOpenShortcuts}>
          <Keyboard aria-hidden="true" />
        </Button>
      )}
      <Button type="button" size="xs" variant="outline" className="practice-dock-button"
        title={hasBacking ? "回到写谱编曲（F5）" : "回到写谱编曲（F5）"} onClick={onExitPractice}>
        <LogOut aria-hidden="true" />退出
      </Button>
    </div>
  );
}
