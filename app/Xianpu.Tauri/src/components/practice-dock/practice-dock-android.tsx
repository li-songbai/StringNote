import type { Dispatch, ReactNode, SetStateAction } from "react";
import { ArrowDownToLine, AudioLines, LogOut, Pause, Pencil, SlidersHorizontal, Upload } from "lucide-react";
import { PracticeVolumeMixer } from "@/components/practice-volume-mixer";
import { ToneSelect } from "@/components/tone-select";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { ReadingMode } from "@/reading-mode";
import type { GuitarTone, Message, OpenScore } from "@/session";
import { SCROLL_SPEED_OPTIONS } from "./practice-dock-controls";

export function PracticeAndroidScrollSettings({
  current,
  hasTabAutoFollow,
  readingMode,
  onChangeReadingMode,
  practiceScroll,
  setPracticeScroll,
  practiceScrollSpeed,
  setPracticeScrollSpeed,
}: {
  current: OpenScore | null;
  hasTabAutoFollow: boolean;
  readingMode: ReadingMode;
  onChangeReadingMode?: (mode: ReadingMode) => void;
  practiceScroll: boolean;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  practiceScrollSpeed: number;
  setPracticeScrollSpeed: Dispatch<SetStateAction<number>>;
}) {
  return (
    <div className="grid gap-2">
      {onChangeReadingMode && current && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>阅读视图</span>
          <div className="inline-flex rounded-md border border-border bg-secondary/75 p-0.5" role="group" aria-label="练琴阅读视图">
            <Button type="button" size="xs" variant={readingMode === "reflow" ? "secondary" : "ghost"}
              className="h-6 rounded-sm px-2 text-[11.5px]" aria-pressed={readingMode === "reflow"}
              onClick={() => onChangeReadingMode("reflow")}>随屏阅读</Button>
            <Button type="button" size="xs" variant={readingMode === "original" ? "secondary" : "ghost"}
              className="h-6 rounded-sm px-2 text-[11.5px]" aria-pressed={readingMode === "original"}
              onClick={() => onChangeReadingMode("original")}>原版预览</Button>
          </div>
        </div>
      )}
      {hasTabAutoFollow && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>定时滚屏（无声看谱）</span>
          <Button type="button" size="xs" variant={practiceScroll ? "secondary" : "outline"}
            disabled={!current} aria-pressed={practiceScroll}
            onClick={() => setPracticeScroll((active) => !active)}>
            {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
            {practiceScroll ? "暂停滚屏" : "开启滚屏"}
          </Button>
        </div>
      )}
      <label className="flex items-center justify-between gap-2 text-xs">
        <span>自动滚屏速度</span>
        <NativeSelect size="sm" aria-label="自动滚屏速度" value={practiceScrollSpeed}
          onChange={(event) => setPracticeScrollSpeed(Number(event.currentTarget.value))}>
          {SCROLL_SPEED_OPTIONS.map(([speed, label]) => (
            <NativeSelectOption key={speed} value={speed}>{label}</NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
    </div>
  );
}

export function PracticeAndroidBackingTools({
  scrollSettings,
  pageControls,
  zoomControls,
  rehearsalControls,
  current,
  busy,
  onEditFromPractice,
  onCloseSheet,
  onOpenTuner,
  onExitPractice,
}: {
  scrollSettings: ReactNode;
  pageControls?: ReactNode;
  zoomControls?: ReactNode;
  rehearsalControls?: ReactNode;
  current: OpenScore | null;
  busy: boolean;
  onEditFromPractice?: () => void;
  onCloseSheet: () => void;
  onOpenTuner: () => void;
  onExitPractice: () => void;
}) {
  return (
    <div className="grid gap-2.5 border-t border-border pt-2.5">
      {scrollSettings}
      {pageControls && <div className="flex items-center justify-between gap-2 text-xs"><span>多页翻页</span>{pageControls}</div>}
      {zoomControls && <div className="android-practice-zoom">{zoomControls}</div>}
      <div className="flex flex-wrap items-center gap-1.5">
        {rehearsalControls}
        {current && onEditFromPractice && (
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => { onCloseSheet(); onEditFromPractice(); }}>
            <Pencil aria-hidden="true" />改谱
          </Button>
        )}
        <Button type="button" size="xs" variant="outline" onClick={onOpenTuner}><AudioLines aria-hidden="true" />调音</Button>
        <Button type="button" size="xs" variant="outline" onClick={onExitPractice}><LogOut aria-hidden="true" />退出练琴</Button>
      </div>
    </div>
  );
}

export function PracticeAndroidStandaloneControls({
  current,
  showPrimaryScroll,
  isPrimaryScrollTransport,
  practiceScroll,
  androidSheetOpen,
  setAndroidSheetOpen,
  busy,
  composeTone,
  onToneChange,
  onOpenToneStudio,
  scrollSettings,
  pageControls,
  zoomControls,
  rehearsalControls,
  onTogglePrimaryScroll,
  onEditFromPractice,
  onTriggerAttachBacking,
  onOpenTuner,
  onExitPractice,
  message,
}: {
  current: OpenScore | null;
  showPrimaryScroll: boolean;
  isPrimaryScrollTransport: boolean;
  practiceScroll: boolean;
  androidSheetOpen: boolean;
  setAndroidSheetOpen: Dispatch<SetStateAction<boolean>>;
  busy: boolean;
  composeTone?: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  onOpenToneStudio?: () => void;
  scrollSettings: ReactNode;
  pageControls?: ReactNode;
  zoomControls?: ReactNode;
  rehearsalControls?: ReactNode;
  onTogglePrimaryScroll: () => void;
  onEditFromPractice?: () => void;
  onTriggerAttachBacking: () => void;
  onOpenTuner: () => void;
  onExitPractice: () => void;
  message: Message;
}) {
  return (
    <>
      {current && showPrimaryScroll && (
        <Button type="button" className="practice-dock-button"
          variant={isPrimaryScrollTransport && !practiceScroll ? "default" : "outline"}
          disabled={!current} aria-pressed={practiceScroll}
          aria-keyshortcuts={isPrimaryScrollTransport ? "Space" : undefined} onClick={onTogglePrimaryScroll}>
          {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
          {practiceScroll ? "暂停" : "滚屏"}
        </Button>
      )}
      {current ? (
        <Button type="button" className="practice-dock-button android-practice-more" variant="outline"
          aria-expanded={androidSheetOpen} onClick={() => setAndroidSheetOpen((open) => !open)}>
          <SlidersHorizontal aria-hidden="true" />设置
        </Button>
      ) : (
        <Button type="button" className="practice-dock-button" variant="outline" onClick={onOpenTuner}>
          <AudioLines aria-hidden="true" />调音
        </Button>
      )}
      <Button type="button" className="practice-dock-button" variant="outline" onClick={onExitPractice}>
        <LogOut aria-hidden="true" />退出
      </Button>
      {androidSheetOpen && (
        <div className="practice-android-sheet" data-dock-popover="nonmodal" aria-label="练琴设置">
          <div className="grid gap-3">
            <PracticeVolumeMixer
              showAudition
              showMetronome
              disabled={busy}
              message={message}
              extraControls={current && (onToneChange || onOpenToneStudio) ? (
                <>
                  {onToneChange && composeTone && (
                    <label className="flex items-center justify-between gap-2 text-xs">
                      <span>合成吉他音色</span>
                      <ToneSelect label="合成吉他音色" value={composeTone} disabled={busy} onChange={onToneChange} />
                    </label>
                  )}
                  {onOpenToneStudio && (
                    <Button type="button" size="xs" variant="outline" className="justify-start" disabled={busy}
                      onClick={() => { setAndroidSheetOpen(false); onOpenToneStudio(); }}>
                      <SlidersHorizontal className="size-3.5 text-primary" aria-hidden="true" />打开音色中心与实时调音…
                    </Button>
                  )}
                </>
              ) : undefined}
            />
            <div className="grid gap-2 border-t border-border pt-2.5">
              {scrollSettings}
              {pageControls && <div className="flex items-center justify-between gap-2 text-xs"><span>多页翻页</span>{pageControls}</div>}
              {zoomControls && <div className="android-practice-zoom">{zoomControls}</div>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
              {rehearsalControls}
              {current && onEditFromPractice && (
                <Button type="button" size="xs" variant="outline" disabled={busy}
                  onClick={() => { setAndroidSheetOpen(false); onEditFromPractice(); }}>
                  <Pencil aria-hidden="true" />改谱
                </Button>
              )}
              {current && (
                <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onTriggerAttachBacking}>
                  <Upload aria-hidden="true" />绑定伴奏
                </Button>
              )}
              <Button type="button" size="xs" variant="outline" onClick={onOpenTuner}>
                <AudioLines aria-hidden="true" />调音
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
