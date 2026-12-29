import { Pause, Play, Repeat2, SkipBack, Square, X } from "lucide-react";
import { BeatStrip } from "@/components/metronome";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { BackingProgress } from "@/components/backing/backing-progress";
import {
  formatCompactLoopTime,
  formatTime,
  type BackingFollow,
  type BackingStatus,
} from "@/features/practice";
import { usePlaybackClock } from "@/session";

export function BackingTransportHeader({
  status,
  playing,
  busy,
  exportDisabled,
  hasCued,
  playLabel,
  shownLoop,
  onRestart,
  onToggle,
  onStop,
  onSeek,
}: {
  status: BackingStatus;
  playing: boolean;
  busy: boolean;
  exportDisabled: boolean;
  hasCued: boolean;
  playLabel: string;
  shownLoop: [number, number] | null;
  onRestart: () => void;
  onToggle: () => void;
  onStop: () => void;
  onSeek: (seconds: number) => Promise<void>;
}) {
  return (
    <div className="practice-backing-main">
      <div className="practice-transport" role="group" aria-label="伴奏播放">
        <Button id="backing-restart" type="button" size="icon-xs" aria-label="回到起点" variant="outline"
          disabled={busy || exportDisabled || status === "stopped"} title="R / Home 回到循环起点"
          onClick={onRestart}>
          <SkipBack aria-hidden="true" />
        </Button>
        <Button id="backing-play" size="xs" type="button" disabled={busy || exportDisabled}
          aria-pressed={playing} data-playing={playing || undefined}
          onClick={onToggle} title={playLabel + "伴奏（空格）"}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {busy && status === "stopped"
            ? "准备中…"
            : playing
              ? "暂停伴奏"
              : status === "paused" || hasCued
                ? "继续伴奏"
                : "播放伴奏"}
        </Button>
        <Button id="backing-stop" type="button" size="icon-xs" variant="outline"
          disabled={!busy && status === "stopped" && !hasCued}
          title="停止伴奏并回到起点" aria-label="停止伴奏" onClick={onStop}>
          <Square aria-hidden="true" />
        </Button>
      </div>
      <BackingProgress
        canSeek={!busy && !exportDisabled}
        loopRange={shownLoop}
        restrictLoop={status !== "stopped"}
        seek={onSeek}
      />
    </div>
  );
}

export function BackingLoopButtons({
  start,
  end,
  loop,
  shownLoop,
  status,
  duration,
  disabled,
  onMark,
  onClear,
}: {
  start: string;
  end: string;
  loop: boolean;
  shownLoop: [number, number] | null;
  status: BackingStatus;
  duration?: number;
  disabled: boolean;
  onMark: (point: "A" | "B") => void;
  onClear: () => void;
}) {
  return (
    <div className="practice-backing-loop" data-loop-active={shownLoop ? "" : undefined}>
      <ButtonGroup aria-label="设置 A–B 循环">
        <Button size="xs" variant="outline" type="button" disabled={disabled || !duration}
          aria-label={start ? `设置 A 点，当前 ${formatTime(Number(start))}` : "设置循环起点 A"}
          title={start ? `循环起点 A：${formatTime(Number(start))}（快捷键 [）` : "将当前位置设为循环起点（快捷键 [）"}
          onClick={() => onMark("A")}>
          <Repeat2 className="size-3 opacity-75" aria-hidden="true" />
          <span className="tabular-nums">{start ? `A ${formatCompactLoopTime(Number(start))}` : "设 A"}</span>
        </Button>
        <Button size="xs" variant="outline" type="button" disabled={disabled || !duration || (status === "stopped" && !start.trim())}
          aria-label={end ? `设置 B 点，当前 ${formatTime(Number(end))}` : "设置循环终点 B"}
          title={end
            ? `循环终点 B：${formatTime(Number(end))}（快捷键 ]）`
            : status === "stopped" ? "设置 B 点，等按播放后再循环（快捷键 ]）" : "将当前位置设为 B 点并立即循环（快捷键 ]）"}
          onClick={() => onMark("B")}>
          <span className="tabular-nums">{end ? `B ${formatCompactLoopTime(Number(end))}` : "设 B"}</span>
        </Button>
        <Button size="icon-xs" variant="outline" type="button" aria-label="清除 A–B 循环" title="清除 A–B 循环（快捷键 \）"
          disabled={disabled || !(start !== "" || end !== "" || loop || shownLoop)}
          onClick={onClear}>
          <X aria-hidden="true" />
        </Button>
      </ButtonGroup>
    </div>
  );
}

export function BackingMeterButton({
  follow,
  status,
  baseBpm,
  committedOffset,
  disabled,
  onToggleClick,
}: {
  follow: BackingFollow;
  status: BackingStatus;
  baseBpm: number;
  committedOffset: number;
  disabled: boolean;
  onToggleClick: () => void;
}) {
  return (
    <Button type="button" size="xs" className="practice-dock-button" aria-pressed={follow.click} variant="outline"
      disabled={disabled} onClick={onToggleClick}
      title={`伴奏同步跟拍（${follow.meter === 6 ? "6/8" : `${follow.meter}/4`}），暂停和循环与伴奏同步`}>
      {follow.click && status === "playing" && <BackingBeat beats={follow.meter} bpm={baseBpm} offset={committedOffset} />}
      <span>{follow.click ? (status === "playing" ? `${follow.meter === 6 ? "6/8" : `${follow.meter}/4`}` : "跟拍 ✓") : "节拍器"}</span>
    </Button>
  );
}

function BackingBeat({ beats, bpm, offset }: { beats: number; bpm: number; offset: number }) {
  const active = usePlaybackClock(({ seconds }) =>
    seconds === null || seconds < offset ? -1 : Math.floor((seconds - offset) * bpm / (beats === 6 ? 30 : 60)) % beats,
  );
  return <BeatStrip active={active} beats={beats} />;
}
