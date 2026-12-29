import { useRef, useState } from "react";
import { PerfProfiler } from "@/components/perf-profiler";
import { Slider } from "@/components/ui/slider";
import { usePlaybackClock } from "@/session";
import { formatTime, seekableTime } from "./backing-utils";

export function BackingProgress({ canSeek, seek, loopRange, restrictLoop }: {
  canSeek: boolean;
  seek: (seconds: number) => Promise<void>;
  loopRange: [number, number] | null;
  restrictLoop: boolean;
}) {
  const seconds = usePlaybackClock((clock) => clock.seconds);
  const duration = usePlaybackClock((clock) => clock.duration);
  const [target, setTarget] = useState<number | null>(null);
  const pending = useRef<number | null>(null);
  const position = target ?? seconds ?? loopRange?.[0] ?? 0;
  const seekLimits = restrictLoop ? loopRange : null;

  function reset() {
    pending.current = null;
    setTarget(null);
  }
  function commit(fallback?: number) {
    const next = pending.current ?? fallback ?? null;
    reset();
    if (canSeek && next !== null) void seek(seekableTime(next, duration, seekLimits));
  }

  return (
    <PerfProfiler id="BackingProgress">
      <div className="practice-backing-progress">
        <div className="practice-backing-seek">
          <div className="practice-backing-track" aria-hidden="true">
            {duration > 0 && loopRange && (
              <span
                className="practice-backing-loop-span"
                style={{ left: `${100 * loopRange[0] / duration}%`, width: `${100 * (loopRange[1] - loopRange[0]) / duration}%` }}
              />
            )}
          </div>
          <Slider
            id="backing-seek"
            className="practice-backing-scrubber [&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-track]]:bg-transparent [&_[data-slot=slider-range]]:bg-emerald-400/75 [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-emerald-200 [&_[data-slot=slider-thumb]]:bg-emerald-50"
            aria-label={seekLimits ? "在 A–B 循环内定位" : "伴奏播放位置"}
            aria-valuetext={formatTime(position) + " / " + formatTime(duration)}
            title={seekLimits ? "松开定位到循环内" : "松开定位；也可用方向键调整"}
            step={0.01}
            min={0}
            max={duration || 1}
            value={[position]}
            disabled={!canSeek || duration <= 0}
            onValueChange={([next]) => {
              if (typeof next !== "number") return;
              pending.current = seekableTime(next, duration, seekLimits);
              setTarget(pending.current);
            }}
            onValueCommit={([next]) => commit(next)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && pending.current !== null) {
                event.stopPropagation();
                reset();
              }
            }}
          />
        </div>
        <output id="backing-position" aria-label="伴奏进度" aria-live="off">
          {formatTime(position)} / {formatTime(duration)}
        </output>
      </div>
    </PerfProfiler>
  );
}
