import type { ReactNode } from "react";
import { Pause, Play, SkipBack, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { StudioSelect } from "@/components/studio-select";
import { ToneSelect } from "@/components/tone-select";
import { PracticeVolumeMixer } from "@/components/practice-volume-mixer";
import type { Message } from "@/session";
import { tabTitle, type TabSection } from "@/tab";
import { diagnosePracticeSegmentStatus, type PracticeSegment } from "@/practice-segments";
import { formatTime, type BackingFollow } from "./backing-utils";

export function BackingSpeedPanel({
  baseBpm,
  baseIsValid,
  effectiveBpm,
  speed,
  speedDraft,
  setSpeedDraft,
  tempoDraft,
  setTempoDraft,
  bpmBounds,
  mismatchedScoreBpm,
  disabled,
  applySpeed,
  applyTargetBpm,
  applyBaseBpm,
}: {
  baseBpm: number;
  baseIsValid: boolean;
  effectiveBpm: number | null;
  speed: number;
  speedDraft: string;
  setSpeedDraft: (value: string) => void;
  tempoDraft: string;
  setTempoDraft: (value: string) => void;
  bpmBounds: { min: number; max: number } | null;
  mismatchedScoreBpm: number | null;
  disabled: boolean;
  applySpeed: (value: number) => void;
  applyTargetBpm: (rawText: string, clearTempoDraft?: boolean) => boolean;
  applyBaseBpm: (nextBpm: number) => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">伴奏速度</strong>
        <small className="text-muted-foreground tabular-nums">
          原速 {baseIsValid ? baseBpm : "未设"} · 当前约 {effectiveBpm ?? "—"} BPM
        </small>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {[1, 0.9, 0.85, 0.8, 0.75, 0.7, 0.6, 0.5].map((value) => {
          const active = Math.abs(speed - value) < 0.001;
          return (
            <Button key={value} type="button" size="xs" variant={active ? "secondary" : "outline"}
              aria-pressed={active} disabled={disabled} onClick={() => applySpeed(value)}>
              {value.toFixed(2)}x
            </Button>
          );
        })}
      </div>
      <div className="flex items-center gap-1">
        <Button type="button" size="xs" variant="outline" disabled={disabled || speed <= 0.5}
          onClick={() => applySpeed(Math.max(0.5, speed - 0.05))}>−0.05x</Button>
        <Button type="button" size="xs" variant="outline" disabled={disabled || speed >= 1.5}
          onClick={() => applySpeed(Math.min(1.5, speed + 0.05))}>+0.05x</Button>
        <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(event) => { event.preventDefault(); applySpeed(Number(speedDraft)); }}>
          <Input aria-label="自定义伴奏倍率" className="h-7 min-w-0 flex-1 text-xs tabular-nums" type="number" min="0.5" max="1.5" step="0.001" required
            value={speedDraft} onChange={(event) => setSpeedDraft(event.currentTarget.value)} />
          <Button type="submit" size="xs" variant="outline" disabled={disabled}>应用</Button>
        </form>
      </div>
      <div className="w-full border-t border-border pt-2">
        <form className="flex items-center gap-1" noValidate onSubmit={(event) => {
          event.preventDefault();
          applyTargetBpm(tempoDraft || String(effectiveBpm ?? ""), true);
        }}>
          <Input aria-label="目标练习 BPM" className="h-7 text-xs tabular-nums" type="number" step="1"
            min={bpmBounds?.min}
            max={bpmBounds?.max}
            placeholder={bpmBounds ? `目标 BPM（${bpmBounds.min}–${bpmBounds.max}）` : String(effectiveBpm ?? "")}
            value={tempoDraft}
            onChange={(event) => setTempoDraft(event.currentTarget.value)}
            disabled={!baseIsValid} />
          <Button type="submit" size="xs" variant="outline" disabled={disabled || !tempoDraft.trim() || !baseIsValid}>按 BPM 变速</Button>
        </form>
        {mismatchedScoreBpm !== null && (
          <div className="mt-2 grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            <span className="text-foreground">伴奏原速（{baseBpm} BPM）与曲谱（{mismatchedScoreBpm} BPM）不一致</span>
            <Button type="button" size="xs" variant="outline" disabled={disabled}
              onClick={() => applyBaseBpm(mismatchedScoreBpm)}>
              按曲谱原速恢复（{mismatchedScoreBpm} BPM）
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

export function BackingExactLoopEditor({
  loop,
  setLoop,
  start,
  setStart,
  end,
  setEnd,
  duration,
  settingsDisabled,
  persistSettings,
}: {
  loop: boolean;
  setLoop: (value: boolean) => void;
  start: string;
  setStart: (value: string) => void;
  end: string;
  setEnd: (value: string) => void;
  duration?: number;
  settingsDisabled: boolean;
  persistSettings: () => void;
}) {
  return (
    <div className="grid gap-2 border-t border-border pt-2">
      <div className="flex items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <Switch id="backing-loop" checked={loop} disabled={settingsDisabled}
            onCheckedChange={(checked) => setLoop(checked)} />
          <span>精确 A/B 秒数</span>
        </label>
        <Button type="button" size="xs" variant="outline" disabled={settingsDisabled} onClick={persistSettings}>
          保存循环
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs">A（秒）
          <Input id="backing-a" className="h-7 text-xs tabular-nums" type="number" step="0.001" min="0" max={duration}
            value={start} disabled={settingsDisabled || !loop} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs">B（秒）
          <Input id="backing-b" className="h-7 text-xs tabular-nums" type="number" step="0.001" min="0" max={duration}
            value={end} disabled={settingsDisabled || !loop} onChange={(event) => setEnd(event.target.value)} />
        </label>
      </div>
    </div>
  );
}

export function BackingSegmentsPanel({
  androidPractice,
  segment,
  baseBpm,
  baseIsValid,
  effectiveBpm,
  goalMin,
  goalMax,
  segmentTarget,
  setSegmentTarget,
  savedSegment,
  practiceSegments,
  following,
  segmentScope,
  duration,
  status,
  disabled,
  savePracticeSegment,
  resumePracticeSegment,
  onEnableFollow,
  removePracticeSegment,
  exactLoopEditor,
}: {
  androidPractice: boolean;
  segment: { label: string; range: [number, number] } | null;
  baseBpm: number;
  baseIsValid: boolean;
  effectiveBpm: number | null;
  goalMin: number;
  goalMax: number;
  segmentTarget: string;
  setSegmentTarget: (value: string) => void;
  savedSegment?: PracticeSegment;
  practiceSegments: PracticeSegment[];
  following: boolean;
  segmentScope: string;
  duration?: number;
  status: "stopped" | "playing" | "paused";
  disabled: boolean;
  savePracticeSegment: () => void;
  resumePracticeSegment: (entry: PracticeSegment, allowRawRangeFallback?: boolean) => void;
  onEnableFollow?: () => void;
  removePracticeSegment: (entry: PracticeSegment) => void;
  exactLoopEditor: ReactNode;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">分段练习</strong>
        <small className="text-muted-foreground">仅本机</small>
      </div>
      {segment && baseIsValid ? (
        <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); savePracticeSegment(); }}>
          <div className="text-xs break-words">{segment.label} · 当前约 {effectiveBpm} BPM</div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex shrink-0 items-center gap-1.5 text-xs">目标 BPM
              <Input aria-label="分段目标 BPM" type="number" min={goalMin} max={goalMax} step={1}
                className="h-7 w-16 text-xs tabular-nums" value={segmentTarget}
                placeholder={String(savedSegment?.targetBpm ?? effectiveBpm ?? "")}
                onChange={(event) => setSegmentTarget(event.currentTarget.value)} />
            </label>
            <Button type="submit" size="xs" disabled={disabled}>{savedSegment ? "更新进度" : "保存当前段"}</Button>
          </div>
        </form>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          {androidPractice ? "点谱面上方的「选小节循环」，先点起点，再点终点，就能保存这一段。" : "在六线谱上拖选或 Shift＋点击圈出小节，再保存这一段。"}
        </p>
      )}
      {practiceSegments.length > 0 && (
        <ul className="m-0 grid list-none gap-1 border-t border-border p-0 pt-2">
          {practiceSegments.map((entry) => {
            const diagnosis = diagnosePracticeSegmentStatus(entry, { following, segmentScope, duration });
            return (
              <li key={entry.key} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded-md bg-secondary/70 px-2 py-1.5">
                <div className="min-w-0">
                  <div className="break-words text-xs font-medium">{entry.label}</div>
                  <small className="text-muted-foreground">
                    {diagnosis.status === "ready"
                      ? `当前 ${Math.round(baseBpm * entry.speed)} / 目标 ${entry.targetBpm} BPM`
                      : diagnosis.reason}
                  </small>
                </div>
                {diagnosis.status === "ready" ? (
                  <Button type="button" size="xs" variant="outline" disabled={status !== "stopped" || disabled}
                    title={status !== "stopped" ? "先停止伴奏再切换练习段" : undefined} onClick={() => resumePracticeSegment(entry)}>续练</Button>
                ) : diagnosis.status === "follow-off" && onEnableFollow ? (
                  <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={onEnableFollow}>开联动</Button>
                ) : diagnosis.status === "scope-changed" && diagnosis.canFallbackSeconds ? (
                  <Button type="button" size="xs" variant="outline" disabled={status !== "stopped" || disabled || !baseIsValid}
                    title={status !== "stopped" ? "先停止伴奏再恢复区间" : `仅恢复 ${formatTime(entry.range[0])}–${formatTime(entry.range[1])} 秒数循环与速度`}
                    onClick={() => resumePracticeSegment(entry, true)}>按原秒数</Button>
                ) : (
                  <Button type="button" size="xs" variant="outline" disabled>已失效</Button>
                )}
                <Button type="button" size="icon-xs" variant="ghost" aria-label={`移除练习段 ${entry.label}`}
                  onClick={() => removePracticeSegment(entry)}><X aria-hidden="true" /></Button>
              </li>
            );
          })}
        </ul>
      )}
      {exactLoopEditor}
    </>
  );
}

export function BackingSyncPanel({
  guideSections,
  following,
  follow,
  guideEnabled,
  guideFirstNote,
  previewOffset,
  disabled,
  updateFollow,
}: {
  guideSections: { section: TabSection; index: number }[];
  following: boolean;
  follow: BackingFollow;
  guideEnabled: boolean;
  guideFirstNote: number | null;
  previewOffset: number;
  disabled: boolean;
  updateFollow: (patch: Partial<BackingFollow>) => void;
}) {
  return (
    <div className="grid w-full gap-2.5">
      <strong className="text-xs font-semibold">谱面联动</strong>
      {guideSections.length > 0 ? (
        <label className="grid gap-1 text-xs">
          <span>联动六线谱段</span>
          <StudioSelect label="联动六线谱" value={following ? follow.section : "off"} disabled={disabled}
            options={[["off", "关闭联动"], ["all", "整份六线谱（按谱面顺序）"], ...guideSections.map(({ section, index }) => [index, tabTitle(section)] as const)]}
            onChange={(value) => updateFollow(value === "off" ? { enabled: false } : { enabled: true, section: value })} />
        </label>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">当前曲谱没有六线谱段落，可单独开启跟拍节拍器。</p>
      )}
      {follow.section === "all" && following && (
        <small className="text-muted-foreground">只串联六线谱；未标时值的歌词不计入联动。</small>
      )}
      {following && guideEnabled && guideFirstNote !== null && Number.isFinite(previewOffset) && (
        <small className="text-muted-foreground">
          首个合成音在伴奏 {formatTime(Math.max(0, guideFirstNote + previewOffset))} 附近（含谱头休止和对齐偏移）。
        </small>
      )}
    </div>
  );
}

export function BackingSoundPanel({
  hasGuideSections,
  follow,
  disabled,
  message,
  updateFollow,
  onOpenToneStudio,
}: {
  hasGuideSections: boolean;
  follow: BackingFollow;
  disabled: boolean;
  message: Message;
  updateFollow: (patch: Partial<BackingFollow>) => void;
  onOpenToneStudio?: () => void;
}) {
  return (
    <PracticeVolumeMixer
      showAudition={hasGuideSections}
      showBacking
      showMetronome
      disabled={disabled}
      message={message}
      extraControls={
        <>
          <label className="flex items-center justify-between gap-2 text-xs">
            <span>跟拍拍号</span>
            <StudioSelect label="跟拍拍号" value={follow.meter} disabled={disabled}
              options={[[2, "2/4"], [3, "3/4"], [4, "4/4"], [6, "6/8"]]}
              onChange={(value) => updateFollow({ meter: Number(value) })} />
          </label>
          {hasGuideSections && (
            <>
              <label className="flex items-center justify-between gap-2 text-xs">
                <span>合成吉他音色</span>
                <ToneSelect label="合成吉他音色" value={follow.tone} disabled={disabled}
                  onChange={(value) => updateFollow({ tone: value })} />
              </label>
              {onOpenToneStudio && (
                <Button type="button" size="xs" variant="outline" className="justify-start" disabled={disabled}
                  onClick={onOpenToneStudio}>
                  <SlidersHorizontal className="size-3.5 text-primary" aria-hidden="true" />打开音色中心与实时调音…
                </Button>
              )}
              <small className="text-muted-foreground">吉他调至 0% 静音后仍可跟随光标。</small>
            </>
          )}
        </>
      }
    />
  );
}

export function BackingAlignPanel({
  status,
  playing,
  disabled,
  settingsDisabled,
  guideFirstNote,
  committedOffset,
  offset,
  setOffset,
  bpmDraft,
  setBpmDraft,
  mismatchedScoreBpm,
  alignDirty,
  hasGuideSections,
  restartLoopHotkey,
  togglePlayback,
  alignToPosition,
  updateOffset,
  applyBaseBpm,
  persistAlignSettings,
  cancelAlignDraft,
  exactLoopEditor,
}: {
  status: "stopped" | "playing" | "paused";
  playing: boolean;
  disabled: boolean;
  settingsDisabled: boolean;
  guideFirstNote: number | null;
  committedOffset: number;
  offset: string;
  setOffset: (value: string) => void;
  bpmDraft: string;
  setBpmDraft: (value: string) => void;
  mismatchedScoreBpm: number | null;
  alignDirty: boolean;
  hasGuideSections: boolean;
  restartLoopHotkey: () => void;
  togglePlayback: () => void;
  alignToPosition: (firstNote: boolean) => void;
  updateOffset: (value: number) => void;
  applyBaseBpm: (nextBpm: number) => void;
  persistAlignSettings: () => void;
  cancelAlignDraft: () => void;
  exactLoopEditor: ReactNode;
}) {
  return (
    <div className="grid w-full gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">伴奏对齐与原速</strong>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon-xs" variant="outline" aria-label="回到起点"
            disabled={disabled || status === "stopped"} title="回到循环起点（R）"
            onClick={restartLoopHotkey}>
            <SkipBack className="size-3.5" aria-hidden="true" />
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={disabled}
            title="边播边对齐（空格）" onClick={togglePlayback}>
            {playing ? <Pause className="size-3" aria-hidden="true" /> : <Play className="size-3" aria-hidden="true" />}
            {playing ? "暂停" : "播放"}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="xs" variant="outline" disabled={disabled || status === "stopped"}
          onClick={() => alignToPosition(false)}>当前位置对齐首小节</Button>
        {guideFirstNote !== null && (
          <Button type="button" size="xs" variant="outline" disabled={disabled || status === "stopped"}
            onClick={() => alignToPosition(true)}>当前位置对齐首音</Button>
        )}
      </div>
      <div className="grid grid-cols-4 gap-1">
        <Button type="button" size="xs" variant="outline" disabled={disabled}
          onClick={() => updateOffset(committedOffset - 0.1)}>−0.10s</Button>
        <Button type="button" size="xs" variant="outline" disabled={disabled}
          onClick={() => updateOffset(committedOffset - 0.02)}>−0.02s</Button>
        <Button type="button" size="xs" variant="outline" disabled={disabled}
          onClick={() => updateOffset(committedOffset + 0.02)}>+0.02s</Button>
        <Button type="button" size="xs" variant="outline" disabled={disabled}
          onClick={() => updateOffset(committedOffset + 0.1)}>+0.10s</Button>
      </div>
      <form className="grid gap-2 border-t border-border pt-2" onSubmit={(event) => { event.preventDefault(); persistAlignSettings(); }}>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-xs">同步偏移（秒）
            <Input className="h-7 text-xs tabular-nums" type="number" min="-600" max="36000" step="0.001"
              value={offset} disabled={settingsDisabled} onChange={(event) => setOffset(event.target.value)} />
          </label>
          <label className="grid gap-1 text-xs">伴奏原速（1.00x BPM）
            <Input className="h-7 text-xs tabular-nums" type="number" min="24" max="240" step="1"
              value={bpmDraft} disabled={settingsDisabled} onChange={(event) => setBpmDraft(event.target.value)} />
          </label>
        </div>
        <small className="text-muted-foreground">
          仅当伴奏音频本身速度与曲谱不同时调整原速；停止后可手动修改并保存。
        </small>
        {mismatchedScoreBpm !== null && (
          <Button type="button" size="xs" variant="outline" disabled={disabled}
            onClick={() => applyBaseBpm(mismatchedScoreBpm)}>
            按曲谱原速恢复（{mismatchedScoreBpm} BPM）
          </Button>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {alignDirty ? (
            <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">有未保存更改（不会随变速写入）</span>
          ) : (
            <span className="text-[11px] text-muted-foreground">微调与一键对齐会自动保存</span>
          )}
          <div className="flex items-center gap-1.5">
            {alignDirty && (
              <Button variant="ghost" size="xs" type="button" disabled={settingsDisabled} onClick={cancelAlignDraft}>
                取消
              </Button>
            )}
            <Button variant={alignDirty ? "default" : "outline"} size="xs" type="submit" disabled={settingsDisabled}>
              保存对齐与原速
            </Button>
          </div>
        </div>
      </form>
      {!hasGuideSections && exactLoopEditor}
    </div>
  );
}
