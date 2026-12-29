import type { ReactNode } from "react";
import { ArrowDownToLine, ChevronDown, Link2Off, Package, Pause, SkipBack, SlidersHorizontal, Square, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { rememberedCueByScore, type AndroidBackingTab, type BackingStatus } from "@/features/practice";

export interface BackingAndroidSheetProps {
  scoreId: string;
  androidPractice: boolean;
  androidTab: AndroidBackingTab | null;
  setAndroidTab: (next: AndroidBackingTab | null | ((prev: AndroidBackingTab | null) => AndroidBackingTab | null)) => void;
  speed: number;
  effectiveBpm: number | null;
  mismatchedScoreBpm: number | null;
  soundHasMuted: boolean;
  status: BackingStatus;
  playing: boolean;
  busy: boolean;
  exportDisabled: boolean;
  hasCued: boolean;
  hasGuideSections: boolean;
  segmentButtonLabel: string;
  practiceScroll: boolean;
  backgroundPlayback: boolean;
  onToggleBackgroundPlayback: () => void;
  onTogglePracticeScroll?: () => void;
  onResetSegmentTarget: () => void;
  onRestart: () => void;
  onStop: () => void;
  onReplaceBacking?: () => void;
  exportPack: () => void;
  onDetach: () => void;
  meterButton: ReactNode;
  loopButtons: ReactNode;
  speedPanelBody: ReactNode;
  segmentsPanelBody: ReactNode;
  exactLoopEditor: ReactNode;
  soundPanelBody: ReactNode;
  syncPanelBody: ReactNode;
  alignPanelBody: ReactNode;
  androidSceneTools?: ReactNode;
}

export function BackingAndroidSheet(props: BackingAndroidSheetProps) {
  const {
    scoreId, androidPractice, androidTab, setAndroidTab, speed, effectiveBpm,
    mismatchedScoreBpm, soundHasMuted, status, playing, busy, exportDisabled,
    hasCued, hasGuideSections, segmentButtonLabel, practiceScroll, backgroundPlayback,
    onToggleBackgroundPlayback, onTogglePracticeScroll, onResetSegmentTarget,
    onRestart, onStop, onReplaceBacking, exportPack, onDetach,
    meterButton, loopButtons, speedPanelBody, segmentsPanelBody, exactLoopEditor,
    soundPanelBody, syncPanelBody, alignPanelBody, androidSceneTools,
  } = props;
  const disabled = busy || exportDisabled;

  return (
    <>
      <div className="practice-android-strip" aria-label="常用练琴控制">
        <Button size="xs" variant="outline" type="button" id="backing-speed"
          className="practice-dock-button" aria-expanded={androidTab === "speed"} disabled={disabled}
          onClick={() => setAndroidTab((tab) => (tab === "speed" ? null : "speed"))}>
          <span className="tabular-nums">{speed.toFixed(2)}x{effectiveBpm !== null ? ` · ${effectiveBpm}` : ""}</span>
          {mismatchedScoreBpm !== null && <span className="practice-status-dot practice-status-dot-warn" aria-hidden="true" />}
          <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
        </Button>
        {meterButton}
        {onTogglePracticeScroll && (
          <Button type="button" size="xs" variant="outline" className="practice-dock-button"
            aria-pressed={practiceScroll} onClick={onTogglePracticeScroll}>
            {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
            {practiceScroll ? "暂停" : "滚屏"}
          </Button>
        )}
        {segmentButtonLabel === "保存练习段" && androidTab !== "speed" && (
          <Button type="button" size="xs" variant="outline" className="practice-dock-button whitespace-nowrap"
            disabled={disabled} onClick={() => { onResetSegmentTarget(); setAndroidTab("speed"); }}>
            保存练习段
          </Button>
        )}
        <Button type="button" size="xs" variant="outline" className="practice-dock-button android-backing-more whitespace-nowrap"
          aria-expanded={androidTab !== null} onClick={() => setAndroidTab((tab) => (tab ? null : "speed"))}>
          <SlidersHorizontal aria-hidden="true" />
          设置
        </Button>
      </div>

      {androidTab && (
        <div className="practice-android-sheet" data-dock-popover="nonmodal" aria-label="练琴控制面板">
          <div className="practice-android-tabs" role="tablist" aria-label="练琴设置分类">
            {([
              ["speed", "速度与循环"],
              ["sound", "声音与联动"],
              ["align", "对齐与伴奏"],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={androidTab === key}
                className="practice-android-tab" onClick={() => setAndroidTab(key)}>
                {label}
                {key === "speed" && mismatchedScoreBpm !== null && (
                  <span className="practice-status-dot practice-status-dot-warn" aria-hidden="true" />
                )}
                {key === "sound" && soundHasMuted && (
                  <span className="practice-status-dot practice-status-dot-muted" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          <div className="practice-android-tab-body">
            {androidTab === "speed" && (
              <div className="grid gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button type="button" size="xs" variant="outline" disabled={disabled || status === "stopped"}
                    onClick={onRestart}><SkipBack aria-hidden="true" />回到起点</Button>
                  <Button type="button" size="xs" variant="outline" disabled={!busy && status === "stopped" && !hasCued}
                    onClick={onStop}><Square aria-hidden="true" />停止伴奏</Button>
                  {loopButtons}
                </div>
                <div className="grid gap-2">{speedPanelBody}</div>
                {hasGuideSections && <div className="grid gap-2 border-t border-border pt-2.5">{segmentsPanelBody}</div>}
                {!hasGuideSections && exactLoopEditor}
              </div>
            )}
            {androidTab === "sound" && (
              <div className="grid gap-3">
                {soundPanelBody}
                {hasGuideSections && <div className="border-t border-border pt-2.5">{syncPanelBody}</div>}
              </div>
            )}
            {androidTab === "align" && (
              <div className="grid gap-3">
                {alignPanelBody}
                <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                  {androidPractice && (
                    <Button size="xs" type="button" variant="outline" className="practice-background-toggle"
                      aria-pressed={backgroundPlayback} disabled={busy || playing || exportDisabled}
                      title="开启后下一次播放可在锁屏或切到其他应用时继续" onClick={onToggleBackgroundPlayback}>
                      后台续播
                    </Button>
                  )}
                  {onReplaceBacking && (
                    <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={onReplaceBacking}>
                      <Upload aria-hidden="true" />更换伴奏
                    </Button>
                  )}
                  <Button type="button" size="xs" variant="outline" disabled={exportDisabled} onClick={exportPack}>
                    <Package aria-hidden="true" />导出练琴包
                  </Button>
                  <Button id="backing-detach" type="button" size="xs" variant="outline" disabled={disabled}
                    onClick={() => { rememberedCueByScore.delete(scoreId); onDetach(); }}>
                    <Link2Off aria-hidden="true" />解除绑定
                  </Button>
                </div>
                {androidSceneTools}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
