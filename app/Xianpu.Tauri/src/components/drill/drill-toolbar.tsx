import {
  AudioLines, Check, ChevronDown, ChevronUp, Download, Metronome, Minus, Music2,
  Play, Plus, Repeat2, RotateCcw, Sparkles, Square, Star, TimerReset, TrendingUp,
  Trophy, Volume2, VolumeX,
} from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Toggle } from "@/components/ui/toggle";
import {
  normalizeDrillBpm,
  type DrillBackingBar,
  type DrillPartProgressSummary,
  type DrillPreset,
  type WorkoutPlan,
  type WorkoutState,
} from "@/features/theory";
import { practiceVolumeDefaults, resetPracticeVolumes, savePracticeVolume } from "@/session";
import { pitchNames, scales } from "@/theory";

export interface DrillPrimaryTransportProps {
  focusMode: boolean;
  mobileLearning: boolean;
  running: boolean;
  workout: WorkoutState | null;
  validBpm: boolean;
  hasDrillSteps: boolean;
  presetTitle: string;
  presetBpm: number;
  bpm: number;
  onChangeBpm: (next: number) => void;
  onTogglePractice: () => void;
}

export function DrillPrimaryTransport({
  focusMode, mobileLearning, running, workout, validBpm, hasDrillSteps,
  presetTitle, presetBpm, bpm, onChangeBpm, onTogglePractice,
}: DrillPrimaryTransportProps) {
  return (
    <div className="daily-gym-transport-primary">
      <Button type="button" disabled={!focusMode && (!validBpm || !hasDrillSteps)}
        className="daily-gym-start"
        aria-keyshortcuts={workout ? "Escape" : running ? "Space Escape" : "Space"}
        title={workout ? "结束日课（Esc）" : running ? "停止跟练（空格 / Esc）" : "空格：开始跟练"}
        onClick={onTogglePractice}>
        {focusMode ? <><Square aria-hidden="true" /> {workout ? "结束日课" : "停止跟练"}</> : <><Play aria-hidden="true" /> 开始跟练</>}
      </Button>
      {focusMode && !mobileLearning ? (
        <div className="daily-gym-focus-summary">
          <strong className="daily-gym-focus-title">{workout?.phase === "rest" ? "站间休息" : presetTitle}</strong>
          {workout?.phase !== "rest" && <span className="daily-gym-focus-bpm">{bpm} BPM</span>}
          <span className="daily-gym-focus-hint">按 <kbd>Esc</kbd>{!workout && <> 或 <kbd>Space</kbd></>} 停止</span>
        </div>
      ) : (
        <ButtonGroup className="daily-gym-bpm" aria-label="跟练速度">
          <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm <= 30}
            aria-label="降低 5 BPM" onClick={() => onChangeBpm(normalizeDrillBpm(normalizeDrillBpm(bpm, presetBpm) - 5, presetBpm))}>
            <Minus aria-hidden="true" />
          </Button>
          <Input aria-label="练习速度 BPM" type="number" min={30} max={240} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
            className="h-6 w-14 border-0 p-0 text-center text-xs font-semibold shadow-none"
            onChange={(event) => onChangeBpm(event.target.valueAsNumber)}
            onBlur={(event) => onChangeBpm(normalizeDrillBpm(event.currentTarget.valueAsNumber, presetBpm))} />
          <ButtonGroupText className="px-1.5 text-[11px] text-muted-foreground">BPM</ButtonGroupText>
          <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm >= 240}
            aria-label="增加 5 BPM" onClick={() => onChangeBpm(normalizeDrillBpm(normalizeDrillBpm(bpm, presetBpm) + 5, presetBpm))}>
            <Plus aria-hidden="true" />
          </Button>
        </ButtonGroup>
      )}
    </div>
  );
}

export interface DrillSessionHeaderProps {
  preset: DrillPreset;
  root: number;
  adaptsToBoardScale: boolean;
  isLick: boolean;
  hasBacking: boolean;
  backingBars: DrillBackingBar[];
  bestBpm: number;
  currentPartMeta?: DrillPartProgressSummary;
  currentPartLick?: DrillPreset;
  practicedIds: Set<string>;
  running: boolean;
  workout: WorkoutState | null;
  progressReady: boolean;
  validBpm: boolean;
  hasDrillSteps: boolean;
  exporting: boolean;
  workbookIds: string[];
  canInsertToScore: boolean;
  onSelectPreset: (entry: DrillPreset) => void;
  onStamp: () => void;
  onOpenWorkbook: () => void;
  onAddToWorkbook: () => void;
  onExportWorkbookPdf: () => void;
  onExportDrillPng: () => void;
  onInsertToScore: () => void;
  onSaveAsScore: () => void;
  onClearWorkbook: () => void;
}

export function DrillSessionHeader({
  preset, root, adaptsToBoardScale, isLick, hasBacking, backingBars, bestBpm,
  currentPartMeta, currentPartLick, practicedIds, running, workout, progressReady,
  validBpm, hasDrillSteps, exporting, workbookIds, canInsertToScore, onSelectPreset,
  onStamp, onOpenWorkbook, onAddToWorkbook, onExportWorkbookPdf, onExportDrillPng,
  onInsertToScore, onSaveAsScore, onClearWorkbook,
}: DrillSessionHeaderProps) {
  return (
    <div className="daily-gym-session-heading">
      <div className="daily-gym-heading-copy">
        <div className="flex flex-wrap items-center gap-2">
          {isLick && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/14 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
              <Trophy className="size-3" aria-hidden="true" />结业实战乐句
            </span>
          )}
          <h3>{preset.title}</h3>
          {adaptsToBoardScale && (
            <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
              {pitchNames[root]} · {scales[preset.scale].label}
            </span>
          )}
          <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            建议 {preset.bpm} BPM
          </span>
          {bestBpm > 0 && (
            <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
              ★ 最高 {bestBpm} BPM
            </span>
          )}
        </div>
        <p className="mt-0.5">{preset.tip}</p>
        {isLick && (hasBacking || (currentPartMeta && (currentPartMeta.licks.length > 1 || currentPartMeta.doneDrills < currentPartMeta.drills.length))) && (
          <div className="daily-gym-lick-strip">
            {currentPartMeta && currentPartMeta.licks.length > 1 && (
              <div className="inline-flex flex-wrap items-center gap-1" role="group" aria-label="切换本单元实战乐句">
                <span className="mr-0.5 text-[11px] font-semibold text-muted-foreground">本单元乐句：</span>
                {currentPartMeta.licks.map((entry, idx) => {
                  const selected = entry.id === preset.id;
                  const done = practicedIds.has(entry.id.toLowerCase());
                  return (
                    <button key={entry.id} type="button" disabled={running || !!workout} aria-pressed={selected} title={entry.title}
                      onClick={() => onSelectPreset(entry)}
                      className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${
                        selected ? "border-amber-600 bg-amber-600 text-white" : "border-amber-500/35 bg-background/80 text-amber-800 hover:bg-amber-500/12 dark:text-amber-300"
                      }`}>
                      <span>乐句 {idx + 1}</span>
                      {done && <Check className="size-3" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
            {hasBacking && (
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <Music2 className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
                伴奏进行：<strong>{backingBars.map((b) => b.chordName).join(" → ")}</strong>
              </span>
            )}
            {currentPartMeta && currentPartMeta.doneDrills < currentPartMeta.drills.length && (
              <span className="inline-flex flex-wrap items-center gap-1.5 text-muted-foreground">
                <span>前置基本功已练 {currentPartMeta.doneDrills}/{currentPartMeta.drills.length}（可直接挑战）</span>
                {currentPartMeta.nextUnpracticed && (
                  <button type="button" className="cursor-pointer font-semibold text-[var(--brand-ink)] underline-offset-2 hover:underline"
                    onClick={() => onSelectPreset(currentPartMeta.nextUnpracticed!)}>
                    先热身「{currentPartMeta.nextUnpracticed.title}」→
                  </button>
                )}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="daily-gym-heading-actions">
        {!isLick && currentPartLick && (
          <Button type="button" size="sm" variant="outline" disabled={running || !!workout}
            className="border-amber-500/40 bg-amber-500/[0.08] text-amber-800 hover:bg-amber-500/16 dark:text-amber-300"
            title={`练完基本功后，挑战「${currentPartLick.title}」`} onClick={() => onSelectPreset(currentPartLick)}>
            <Sparkles aria-hidden="true" /> 挑战本单元乐句 ({currentPartMeta?.licks.length ?? 1})
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={!progressReady || !validBpm || !hasDrillSteps} onClick={onStamp}>
          <Star aria-hidden="true" /> 打卡当前速度
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="outline">
              <Download aria-hidden="true" /> {exporting ? "生成中…" : "导出"} <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-44" align="end" sideOffset={6} collisionPadding={8}>
            <DropdownMenuItem disabled={running} onSelect={onOpenWorkbook}>指板练习册（A4 打印 / PDF / 长图）…</DropdownMenuItem>
            <DropdownMenuItem disabled={running} onSelect={onAddToWorkbook}>
              {workbookIds.includes(preset.id) ? "✓ 已入练习册" : "+ 加入练习册"}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={exporting || !workbookIds.length} onSelect={onExportWorkbookPdf}>
              {exporting ? "生成中…" : `快捷导出 PDF (${workbookIds.length} 课)`}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={exporting || running || !!workout || !hasDrillSteps || !validBpm} onSelect={onExportDrillPng}>
              导出练习 PNG
            </DropdownMenuItem>
            {canInsertToScore && (
              <DropdownMenuItem disabled={running || !!workout || !hasDrillSteps || !validBpm} onSelect={onInsertToScore}>
                插入当前曲谱
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={running || !!workout || !hasDrillSteps || !validBpm} onSelect={onSaveAsScore}>
              另存为曲谱
            </DropdownMenuItem>
            {workbookIds.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={exporting} onSelect={onClearWorkbook}>清空练习册</DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function DrillWorkoutBanner({
  plan, workout, timeLeft, countBeat, mobileLearning, onAdvance, onStop,
}: {
  plan: WorkoutPlan;
  workout: WorkoutState;
  timeLeft: number;
  countBeat: number;
  mobileLearning: boolean;
  onAdvance: () => void;
  onStop: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tint-border)] bg-accent p-2.5 text-xs">
      <span className="font-semibold text-accent-foreground">
        {plan.title} · 第 {workout.index + 1}/{plan.stations.length} 站 ·{" "}
        {workout.phase === "rest"
          ? `放松手腕 ${timeLeft} 秒`
          : workout.phase === "preparing"
            ? (countBeat ? `预备拍 ${countBeat}/4` : "准备开练…")
            : `剩余 ${Math.floor(timeLeft / 60)}:${String(timeLeft % 60).padStart(2, "0")}`}
      </span>
      <div className="flex gap-1">
        <Button type="button" size="xs" variant="outline" onClick={onAdvance}>
          {workout.phase === "rest" ? "继续开练" : "下一站 →"}
        </Button>
        {mobileLearning && <Button type="button" size="xs" variant="outline" onClick={onStop}>结束日课</Button>}
      </div>
    </div>
  );
}

export function DrillTransportBar({
  landscapeLearning, primaryTransport, focusMode, running, workout,
  demo, onDemoChange, hasBacking, backingOn, onBackingChange, metro, onMetroChange,
  volumeOpen, onVolumeOpenChange, demoVolume, backingVolume, metroVolume,
  boardVisible, onToggleBoard, preRoll, onPreRollChange, speedLadder, onSpeedLadderChange,
  loop, onLoopChange,
}: {
  landscapeLearning: boolean;
  primaryTransport: React.ReactNode;
  focusMode: boolean;
  running: boolean;
  workout: WorkoutState | null;
  demo: boolean;
  onDemoChange: (v: boolean) => void;
  hasBacking: boolean;
  backingOn: boolean;
  onBackingChange: (v: boolean) => void;
  metro: boolean;
  onMetroChange: (v: boolean) => void;
  volumeOpen: boolean;
  onVolumeOpenChange: (v: boolean) => void;
  demoVolume: number;
  backingVolume: number;
  metroVolume: number;
  boardVisible: boolean;
  onToggleBoard?: () => void;
  preRoll: boolean;
  onPreRollChange: (v: boolean) => void;
  speedLadder: boolean;
  onSpeedLadderChange: (v: boolean) => void;
  loop: boolean;
  onLoopChange: (v: boolean) => void;
}) {
  const prevLevels = useRef<{ audition: number; metronome: number; backing: number }>({
    audition: practiceVolumeDefaults.audition,
    metronome: practiceVolumeDefaults.metronome,
    backing: practiceVolumeDefaults.backing,
  });

  return (
    <div className="daily-gym-transport" aria-label="练习控制" data-running={running || undefined}>
      {!landscapeLearning && primaryTransport}
      <div className="daily-gym-transport-tools">
        <div className="daily-gym-control-group" role="group" aria-label="声音">
          {!focusMode && (
            <>
              <Toggle type="button" size="sm" className="daily-gym-control" pressed={demo} disabled={running} onPressedChange={onDemoChange}>
                <AudioLines aria-hidden="true" />示范音
              </Toggle>
              {hasBacking && (
                <Toggle type="button" size="sm" className="daily-gym-control" pressed={backingOn} disabled={running}
                  title="同步播放鼓、贝斯和节奏吉他" onPressedChange={onBackingChange}>
                  <Music2 aria-hidden="true" />乐队伴奏
                </Toggle>
              )}
              <Toggle type="button" size="sm" className="daily-gym-control" pressed={metro} disabled={running} onPressedChange={onMetroChange}>
                <Metronome aria-hidden="true" />节拍器
              </Toggle>
            </>
          )}
          <Popover open={volumeOpen} onOpenChange={onVolumeOpenChange}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="daily-gym-control"><Volume2 aria-hidden="true" />音量</Button>
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={8} collisionPadding={12} aria-label="跟练音量" className="daily-gym-volume-popover">
              <PopoverHeader>
                <PopoverTitle>跟练音量</PopoverTitle>
                <PopoverDescription>与练琴和设置混音台实时联动</PopoverDescription>
              </PopoverHeader>
              {([
                ["audition", "示范音", demoVolume],
                ...(hasBacking ? [["backing", "乐队伴奏", backingVolume] as const] : []),
                ["metronome", "节拍器", metroVolume],
              ] as const).map(([channel, label, value]) => (
                <div key={channel} className="daily-gym-volume-row">
                  <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
                    aria-label={value === 0 ? `取消${label}静音` : `静音${label}`}
                    onClick={() => {
                      if (value > 0) {
                        prevLevels.current[channel] = value;
                        savePracticeVolume(channel, 0);
                      } else {
                        savePracticeVolume(channel, prevLevels.current[channel] || practiceVolumeDefaults[channel]);
                      }
                    }}>
                    {value === 0 ? <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
                  </Button>
                  <span>{label}</span>
                  <Slider aria-label={`${label}音量`} min={0} max={100} value={[value]}
                    onValueChange={([next]) => {
                      if (typeof next !== "number") return;
                      if (next > 0) prevLevels.current[channel] = next;
                      savePracticeVolume(channel, next);
                    }} />
                  <output>{value}%</output>
                </div>
              ))}
              <div className="flex justify-end border-t border-border pt-1.5">
                <Button type="button" size="xs" variant="ghost" className="text-[11px] text-muted-foreground"
                  onClick={() => resetPracticeVolumes(hasBacking ? ["audition", "backing", "metronome"] : ["audition", "metronome"])}>
                  <RotateCcw className="size-3" aria-hidden="true" />重置默认音量
                </Button>
              </div>
            </PopoverContent>
          </Popover>
          {focusMode && onToggleBoard && (
            <Button type="button" size="sm" variant="ghost" className="daily-gym-control" aria-pressed={boardVisible}
              title={boardVisible ? "收起指板，谱面全屏显示" : "展开紧凑指板"} onClick={onToggleBoard}>
              {boardVisible ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
              {boardVisible ? "收起指板" : "显示指板"}
            </Button>
          )}
        </div>
        {!focusMode && (
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="daily-gym-control-group" role="group" aria-label="跟练方式">
              <Toggle type="button" size="sm" className="daily-gym-control" pressed={preRoll} disabled={running}
                title="开启后先数四拍，再进入第一个示范音" onPressedChange={onPreRollChange}>
                <TimerReset aria-hidden="true" />{preRoll ? "预备 4 拍" : "预备拍已关"}
              </Toggle>
              <Toggle type="button" size="sm" className="daily-gym-control" pressed={speedLadder}
                title="每完整一轮增加 4 BPM，最高提到 160 BPM" disabled={running || !!workout} onPressedChange={onSpeedLadderChange}>
                <TrendingUp aria-hidden="true" />阶梯提速
              </Toggle>
              <label className="daily-gym-switch-label" title="循环跟练">
                <Repeat2 aria-hidden="true" />
                <span>循环</span>
                <Switch type="button" size="sm" checked={loop} disabled={running} onCheckedChange={onLoopChange} aria-label="循环跟练" />
              </label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
