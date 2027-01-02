import { useRef, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ChevronDown, Pause, Play, SlidersHorizontal, Square, Upload, Volume2, VolumeX } from "lucide-react";
import type { PracticePrimaryMode } from "@/api/studio-types";
import { PracticeVolumeMixer } from "@/components/practice-volume-mixer";
import { StudioSelect } from "@/components/studio-select";
import { ToneSelect } from "@/components/tone-select";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { GuitarTone, Message, OpenScore } from "@/session";
import { tabTitle, type TabSection } from "@/tab";

export function PracticePrimaryLeadControls({
  current,
  compactAndroid,
  compactDock,
  canChooseMixedMode,
  transportKind,
  practicePrimaryMode,
  setPracticePrimaryMode,
  practiceScroll,
  setPracticeScroll,
  practiceTab,
  tabSection,
  selectSection,
  previewing,
  previewPaused,
  tabPreparing,
  busy,
  toggleTab,
  stopTab,
  scrollSplitControl,
  metronomeNode,
}: {
  current: OpenScore | null;
  compactAndroid: boolean;
  compactDock: boolean;
  canChooseMixedMode: boolean;
  transportKind: "backing" | "tab" | "scroll";
  practicePrimaryMode: PracticePrimaryMode;
  setPracticePrimaryMode?: (mode: PracticePrimaryMode) => void;
  practiceScroll: boolean;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  practiceTab?: TabSection;
  tabSection: number;
  selectSection: (index: number) => void;
  previewing: boolean;
  previewPaused: boolean;
  tabPreparing: boolean;
  busy: boolean;
  toggleTab: () => void;
  stopTab?: () => void;
  scrollSplitControl: ReactNode;
  metronomeNode: ReactNode;
}) {
  const score = current?.score;
  return (
    <div className="practice-dock-lead">
      {!current && !compactAndroid && (
        <span className="practice-dock-caption" aria-label="独立练琴工具">独立工具</span>
      )}
      {current && canChooseMixedMode && setPracticePrimaryMode && (
        <div className="inline-flex shrink-0 items-center rounded-lg border border-[var(--dock-border)] bg-[var(--dock-surface)] p-0.5"
          role="group" aria-label="练琴主动作（空格与主按钮）">
          <Button type="button" size="xs" variant="ghost"
            className={`h-6 rounded-md px-2 text-[11.5px] font-medium ${
              practicePrimaryMode === "scroll"
                ? "bg-[var(--dock-control-bg)] text-[var(--dock-ink)] shadow-2xs hover:bg-[var(--dock-control-bg)] hover:text-[var(--dock-ink)]"
                : "text-[var(--dock-muted)] hover:bg-[var(--dock-control-bg)]/55 hover:text-[var(--dock-ink)]"
            }`}
            aria-pressed={practicePrimaryMode === "scroll"} title="主按钮与空格执行无声自动滚屏"
            onClick={() => { if (previewing && stopTab) stopTab(); setPracticePrimaryMode("scroll"); }}>
            滚屏
          </Button>
          <Button type="button" size="xs" variant="ghost"
            className={`h-6 rounded-md px-2 text-[11.5px] font-medium ${
              practicePrimaryMode === "tab"
                ? "bg-[var(--dock-control-bg)] text-[var(--dock-ink)] shadow-2xs hover:bg-[var(--dock-control-bg)] hover:text-[var(--dock-ink)]"
                : "text-[var(--dock-muted)] hover:bg-[var(--dock-control-bg)]/55 hover:text-[var(--dock-ink)]"
            }`}
            aria-pressed={practicePrimaryMode === "tab"} title="主按钮与空格试听六线谱段落音频"
            onClick={() => { if (practiceScroll) setPracticeScroll(false); setPracticePrimaryMode("tab"); }}>
            六线谱
          </Button>
        </div>
      )}
      {current && !compactAndroid && transportKind === "scroll" && scrollSplitControl}
      {current && practiceTab && score && (
        <>
          {score.TabSections.length > 1 ? (
            <StudioSelect label="练琴谱段" className="tab-section-select" value={tabSection}
              disabled={previewing || busy}
              options={score.TabSections.map((item, index) => [index, `${index + 1} · ${tabTitle(item)}`])}
              onChange={(value) => selectSection(Number(value))} />
          ) : !compactAndroid && !compactDock ? (
            <span className="practice-dock-target-badge" title={`当前试听谱段：${tabTitle(practiceTab)}`}>
              {tabTitle(practiceTab)}
            </span>
          ) : null}
          <div className="inline-flex items-center gap-1">
            <Button type="button" className="practice-dock-button practice-dock-play" disabled={busy}
              aria-pressed={previewing && !previewPaused} aria-keyshortcuts="Space"
              title={`${tabTitle(practiceTab)}（空格试听/暂停）`} onClick={toggleTab}>
              {tabPreparing ? (<><Play aria-hidden="true" />准备中…</>)
                : previewing && !previewPaused ? (<><Pause aria-hidden="true" />暂停试听</>)
                  : previewing && previewPaused ? (<><Play aria-hidden="true" />继续试听</>)
                    : (<><Play aria-hidden="true" />{compactAndroid ? "试听" : compactDock ? "试听谱段" : "试听六线谱"}</>)}
            </Button>
            {previewing && stopTab && (
              <Button type="button" size={compactAndroid ? undefined : "icon-xs"} variant="outline"
                className={compactAndroid ? "practice-dock-button practice-dock-stop-icon" : "practice-dock-button practice-dock-icon"}
                disabled={busy} aria-label="停止六线谱试听并回到开头" title="停止六线谱试听并回到开头（Esc）"
                onClick={stopTab}>
                <Square aria-hidden="true" />
              </Button>
            )}
          </div>
        </>
      )}
      {metronomeNode}
    </div>
  );
}

export function PracticeDesktopSecondaryControls({
  current,
  compactDock,
  busy,
  composeTone,
  onToneChange,
  onOpenToneStudio,
  practiceMixerOpen,
  setPracticeMixerOpen,
  standaloneMuted,
  standaloneSoundTooltip,
  onTriggerAttachBacking,
  desktopSceneControls,
  message,
}: {
  current: OpenScore | null;
  compactDock: boolean;
  busy: boolean;
  composeTone: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  onOpenToneStudio?: () => void;
  practiceMixerOpen: boolean;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  standaloneMuted: boolean;
  standaloneSoundTooltip: string;
  onTriggerAttachBacking: () => void;
  desktopSceneControls: ReactNode;
  message: Message;
}) {
  const mixerAnchorRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <span className="practice-dock-divider" aria-hidden="true" />
      <div className="practice-dock-secondary">
        <Popover open={practiceMixerOpen} onOpenChange={setPracticeMixerOpen}>
          <PopoverAnchor asChild>
            <div ref={mixerAnchorRef} className="inline-flex items-center">
              <Button type="button" size="xs"
                className={compactDock ? "practice-dock-button practice-dock-icon" : "practice-dock-button"}
                variant="outline" aria-label={compactDock ? `声音与混音（${standaloneSoundTooltip}）` : undefined}
                aria-expanded={practiceMixerOpen} title={standaloneSoundTooltip}
                onClick={() => setPracticeMixerOpen((open) => !open)}>
                {standaloneMuted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                {!compactDock && "声音"}
                {standaloneMuted && <span className="practice-status-dot practice-status-dot-muted" aria-hidden="true" />}
                {!compactDock && <ChevronDown className="size-3 opacity-75" aria-hidden="true" />}
              </Button>
            </div>
          </PopoverAnchor>
          <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
            onPointerDownOutside={(event) => { if (mixerAnchorRef.current?.contains(event.target as Node)) event.preventDefault(); }}
            className="w-[min(264px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl"
            aria-label="练琴声音">
            <PracticeVolumeMixer
              showAudition={Boolean(current)}
              showMetronome
              disabled={busy}
              message={message}
              extraControls={current ? (
                <>
                  {onToneChange && (
                    <label className="flex items-center justify-between gap-2 text-xs">
                      <span>合成吉他音色</span>
                      <ToneSelect label="合成吉他音色" value={composeTone} disabled={busy} onChange={onToneChange} />
                    </label>
                  )}
                  {onOpenToneStudio && (
                    <Button type="button" size="xs" variant="outline" className="justify-start" disabled={busy}
                      onClick={() => { setPracticeMixerOpen(false); onOpenToneStudio(); }}>
                      <SlidersHorizontal className="size-3.5 text-primary" aria-hidden="true" />打开音色中心与实时调音…
                    </Button>
                  )}
                </>
              ) : undefined}
            />
          </PopoverContent>
        </Popover>
        {current && !compactDock && (
          <Button type="button" size="xs" variant="outline" className="practice-dock-button" disabled={busy}
            onClick={onTriggerAttachBacking}>
            <Upload aria-hidden="true" />绑定伴奏
          </Button>
        )}
        {desktopSceneControls}
      </div>
    </>
  );
}
