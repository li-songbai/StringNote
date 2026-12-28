import { acquireAndroidAudio, releaseAndroidAudio } from "@/platform/android";
import type { MetronomeStatus } from "@/api/ipc-types";
import {
  metronomeStatusCommand,
  releaseScoreMetronomeCommand,
  startMetronomeCommand,
  stopMetronomeCommand,
} from "@/api/score-commands";
import { metronomeBeatIndex } from "@/audio-output-clock";
import { listen } from "@tauri-apps/api/event";
import { ChevronDown, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { usePracticeVolumes, volumePercentToGain, type Message } from "@/session";

export function Metronome({ scoreBpm, compact = false, onSyncScoreBpm, message }: {
  scoreBpm?: number;
  compact?: boolean;
  onSyncScoreBpm?: (bpm: number) => void;
  message: Message;
}) {
  const normalizedScoreBpm = scoreBpm && scoreBpm >= 30 && scoreBpm <= 240 ? Math.round(scoreBpm) : undefined;
  const [bpm, setBpm] = useState(String(normalizedScoreBpm ?? 80));
  const [beats, setBeats] = useState(4);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const volume = usePracticeVolumes((value) => value.metronome);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeBeat, setActiveBeat] = useState(0);
  const startedAt = useRef<number>(0);
  const activeConfig = useRef<{ bpm: number; beats: number }>({ bpm: 80, beats: 4 });
  const tempo = Number(bpm);
  const validTempo = Number.isInteger(tempo) && tempo >= 30 && tempo <= 240;

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;
    function apply(status: MetronomeStatus) {
      if (cancelled) return;
      setPlaying(status.playing);
      if (status.playing) {
        if (activeConfig.current.bpm !== status.bpm || activeConfig.current.beats !== status.beats || startedAt.current === 0) {
          activeConfig.current = { bpm: status.bpm, beats: status.beats };
          startedAt.current = performance.now();
          setActiveBeat(0);
        }
      } else {
        startedAt.current = 0;
        setActiveBeat(0);
      }
      if (status.playing || status.tray_preset) {
        setBpm(String(status.bpm));
        setBeats(status.beats);
      }
    }
    void listen<MetronomeStatus>("stringnote-metronome-changed", ({ payload }) => apply(payload)).then(async (unlisten) => {
      if (cancelled) { unlisten(); return; }
      dispose = unlisten;
      apply(await metronomeStatusCommand());
    }).catch(() => { void metronomeStatusCommand().then(apply).catch(() => undefined); });
    return () => {
      cancelled = true;
      dispose?.();
      void releaseScoreMetronomeCommand().catch(() => undefined).finally(() => releaseAndroidAudio("metronome"));
    };
  }, []);

  // Visual beat pulse synced to active BPM & beats
  useEffect(() => {
    if (!playing) return;
    if (startedAt.current === 0) startedAt.current = performance.now();
    const timer = window.setInterval(() => {
      const { bpm, beats } = activeConfig.current;
      setActiveBeat(metronomeBeatIndex(performance.now() - startedAt.current, bpm, beats));
    }, 30);
    return () => window.clearInterval(timer);
  }, [playing]);

  // Live update BPM or time signature while running (debounced for numeric typing)
  useEffect(() => {
    if (!playing || !validTempo) return;
    if (activeConfig.current.bpm === tempo && activeConfig.current.beats === beats) return;
    const timer = window.setTimeout(() => {
      // The native status event updates the visual clock after playback actually starts.
      void startMetronomeCommand({ bpm: tempo, beats, volume: volumePercentToGain(volume) }).catch((error) => {
        message(String(error), true);
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [playing, validTempo, tempo, beats, volume, message]);

  async function toggle() {
    setBusy(true);
    try {
      if (playing) {
        await stopMetronomeCommand();
        releaseAndroidAudio("metronome");
        startedAt.current = 0;
        setActiveBeat(0);
      } else {
        await acquireAndroidAudio("metronome");
        activeConfig.current = { bpm: tempo, beats };
        startedAt.current = performance.now();
        setActiveBeat(0);
        await startMetronomeCommand({ bpm: tempo, beats, volume: volumePercentToGain(volume) });
      }
      setPlaying(!playing);
    } catch (error) {
      if (!playing) releaseAndroidAudio("metronome");
      message(String(error), true);
    } finally {
      setBusy(false);
    }
  }

  const displayedBpm = validTempo ? tempo : activeConfig.current.bpm;
  const meterLabel = beats === 6 ? "6/8" : `${beats}/4`;
  const isDefaultFallback = normalizedScoreBpm === undefined && displayedBpm === 80;
  const isTemporaryBpm = normalizedScoreBpm === undefined || displayedBpm !== normalizedScoreBpm;
  const buttonTooltip = normalizedScoreBpm === undefined
    ? `独立节拍器（曲谱未设 BPM，当前使用${isDefaultFallback ? "默认" : "临时"}速度 ${displayedBpm} BPM · ${meterLabel}）`
    : isTemporaryBpm
      ? `独立节拍器（曲谱 ${normalizedScoreBpm} BPM，当前临时速度 ${displayedBpm} BPM · ${meterLabel}）`
      : `独立节拍器（与曲谱同步 ${displayedBpm} BPM · ${meterLabel}）`;
  const idleBpmLabel = compact
    ? String(displayedBpm)
    : normalizedScoreBpm === undefined
      ? (isDefaultFallback ? `默认 ${displayedBpm}` : `临时 ${displayedBpm}`)
      : isTemporaryBpm
        ? `临时 ${displayedBpm}`
        : String(displayedBpm);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div ref={anchorRef} className="inline-flex items-center gap-0.5">
          <Button type="button" className="practice-dock-button" aria-pressed={playing} variant="outline"
            disabled={busy || (!playing && !validTempo)} onClick={() => void toggle()}
            title={buttonTooltip}>
            {playing ? (
              <>
                <Square aria-hidden="true" />
                <span className="tabular-nums">{compact ? displayedBpm : `${isTemporaryBpm ? "临时 " : ""}${displayedBpm} BPM`}</span>
                <BeatStrip active={activeBeat} beats={beats} />
              </>
            ) : (
              <><Play aria-hidden="true" />{compact ? "拍·" : "节拍器 · "}<span className="tabular-nums">{idleBpmLabel}</span></>
            )}
          </Button>
          <Button type="button" size="icon-xs" variant="outline" className="practice-dock-button practice-dock-chevron"
            aria-label="节拍器设置" aria-expanded={open} disabled={busy}
            onClick={() => setOpen((prev) => !prev)}>
            <ChevronDown aria-hidden="true" />
          </Button>
        </div>
      </PopoverAnchor>
      <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
        onPointerDownOutside={(event) => { if (anchorRef.current?.contains(event.target as Node)) event.preventDefault(); }}
        className="grid w-[min(264px,calc(100vw-24px))] gap-2.5 rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <strong className="text-xs font-semibold">练琴节拍器（临时速度）</strong>
          <span className="text-[11px] text-muted-foreground">
            {normalizedScoreBpm !== undefined ? `曲谱 ${normalizedScoreBpm}` : "曲谱未设"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <span className="shrink-0">BPM</span>
          <Button type="button" size="xs" variant="outline" disabled={busy || displayedBpm <= 30}
            onClick={() => setBpm(String(Math.max(30, displayedBpm - 5)))}>−5</Button>
          <Input aria-label="节拍器 BPM" className="h-8 flex-1 text-center text-xs tabular-nums"
            type="number" min={30} max={240} step={1} value={bpm}
            disabled={busy} onChange={(event) => setBpm(event.target.value)} />
          <Button type="button" size="xs" variant="outline" disabled={busy || displayedBpm >= 240}
            onClick={() => setBpm(String(Math.min(240, displayedBpm + 5)))}>+5</Button>
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>
            {normalizedScoreBpm === undefined
              ? "曲谱未设 BPM，此处调速不会改写原谱。"
              : isTemporaryBpm
                ? `临时调速，原谱仍为 ${normalizedScoreBpm} BPM。`
                : "当前与曲谱 BPM 一致。"}
          </span>
          {onSyncScoreBpm && validTempo && isTemporaryBpm && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              className="h-6 shrink-0 px-2 text-[11px]"
              onClick={() => onSyncScoreBpm(tempo)}
            >
              写入曲谱
            </Button>
          )}
        </div>
        <label className="flex items-center justify-between gap-2 text-xs">
          <span>拍号</span>
          <NativeSelect size="sm" value={beats} disabled={busy}
            onChange={(event) => setBeats(Number(event.target.value))}>
            <NativeSelectOption value={2}>2/4</NativeSelectOption>
            <NativeSelectOption value={3}>3/4</NativeSelectOption>
            <NativeSelectOption value={4}>4/4</NativeSelectOption>
            <NativeSelectOption value={6}>6/8</NativeSelectOption>
          </NativeSelect>
        </label>
      </PopoverContent>
    </Popover>
  );
}

export function BeatStrip({ active, beats }: { active: number; beats: number }) {
  return <span className="beat-strip" aria-label={active < 0 ? "等待首拍" : "第 " + (active + 1) + " 拍"}>
    {Array.from({ length: beats }, (_, index) =>
      <span key={index} data-active={index === active || undefined}>{index + 1}</span>)}
  </span>;
}
