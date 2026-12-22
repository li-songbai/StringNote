import { useRef, type ReactNode } from "react";
import { RotateCcw, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  practiceVolumeDefaults,
  savePracticeVolume,
  usePracticeVolumes,
  type Message,
} from "@/session";

export interface PracticeVolumeMixerProps {
  showAudition?: boolean;
  showBacking?: boolean;
  showMetronome?: boolean;
  disabled?: boolean;
  extraControls?: ReactNode;
  message?: Message;
}

export function PracticeVolumeMixer({
  showAudition = true,
  showBacking = false,
  showMetronome = true,
  disabled = false,
  extraControls,
  message,
}: PracticeVolumeMixerProps) {
  const volumes = usePracticeVolumes();
  const prev = useRef({
    audition: volumes.audition || practiceVolumeDefaults.audition,
    backing: volumes.backing || practiceVolumeDefaults.backing,
    metronome: volumes.metronome || practiceVolumeDefaults.metronome,
  });

  function toggleChannel(channel: "audition" | "backing" | "metronome") {
    const current = volumes[channel];
    if (current > 0) {
      prev.current[channel] = current;
      savePracticeVolume(channel, 0);
    } else {
      savePracticeVolume(channel, prev.current[channel] || practiceVolumeDefaults[channel]);
    }
  }

  function changeChannel(channel: "audition" | "backing" | "metronome", next: number | undefined) {
    if (typeof next !== "number") return;
    if (next > 0) prev.current[channel] = next;
    savePracticeVolume(channel, next);
  }

  return (
    <div className="grid gap-2.5">
      {showAudition && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-6 w-6 shrink-0 p-0"
            disabled={disabled}
            aria-label={volumes.audition === 0 ? "取消吉他静音" : "静音吉他"}
            onClick={() => toggleChannel("audition")}
          >
            {volumes.audition === 0 ? (
              <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Volume2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          <span className="w-10 shrink-0">吉他</span>
          <Slider
            className="w-24 flex-1"
            aria-label="吉他音量"
            min={0}
            max={100}
            value={[volumes.audition]}
            disabled={disabled}
            onValueChange={([next]) => changeChannel("audition", next)}
          />
          <output className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
            {volumes.audition}%
          </output>
        </div>
      )}

      {showBacking && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-6 w-6 shrink-0 p-0"
            disabled={disabled}
            aria-label={volumes.backing === 0 ? "取消伴奏静音" : "静音伴奏"}
            onClick={() => toggleChannel("backing")}
          >
            {volumes.backing === 0 ? (
              <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Volume2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          <span className="w-10 shrink-0">伴奏</span>
          <Slider
            id="backing-volume"
            className="w-24 flex-1"
            aria-label="伴奏音量"
            min={0}
            max={100}
            value={[volumes.backing]}
            disabled={disabled}
            onValueChange={([next]) => changeChannel("backing", next)}
          />
          <output className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
            {volumes.backing}%
          </output>
        </div>
      )}

      {showMetronome && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-6 w-6 shrink-0 p-0"
            disabled={disabled}
            aria-label={volumes.metronome === 0 ? "取消节拍器静音" : "静音节拍器"}
            onClick={() => toggleChannel("metronome")}
          >
            {volumes.metronome === 0 ? (
              <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Volume2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          <span className="w-10 shrink-0">节拍器</span>
          <Slider
            id="backing-meter-volume"
            className="w-24 flex-1"
            aria-label="节拍器音量"
            min={0}
            max={100}
            value={[volumes.metronome]}
            disabled={disabled}
            onValueChange={([next]) => changeChannel("metronome", next)}
          />
          <output className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
            {volumes.metronome}%
          </output>
        </div>
      )}

      {extraControls && (
        <div className="grid gap-2 border-t border-border pt-2">{extraControls}</div>
      )}

      <div className="flex justify-end border-t border-border pt-1.5">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-[11px] text-muted-foreground"
          disabled={disabled}
          onClick={() => {
            savePracticeVolume("audition", practiceVolumeDefaults.audition);
            savePracticeVolume("backing", practiceVolumeDefaults.backing);
            savePracticeVolume("metronome", practiceVolumeDefaults.metronome);
            message?.("已恢复默认音量配比。");
          }}
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          重置默认音量
        </Button>
      </div>
    </div>
  );
}
