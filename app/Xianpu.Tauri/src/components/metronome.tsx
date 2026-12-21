import { acquireAndroidAudio, releaseAndroidAudio } from "@/platform/android";
import { invoke } from "@tauri-apps/api/core";
import { metronomeBeatIndex } from "@/audio-output-clock";
import { listen } from "@tauri-apps/api/event";
import { Play, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Slider } from "@/components/ui/slider";
import { practiceVolumeDefaults, savePracticeVolume, usePracticeVolumes, volumePercentToGain, type Message } from "@/session";

export function Metronome({ scoreBpm, message, meterPortal, volumePortal }: {
  scoreBpm?: number;
  message: Message;
  meterPortal?: HTMLElement | null;
  volumePortal?: HTMLElement | null;
}) {
  const [bpm, setBpm] = useState(String(scoreBpm && scoreBpm >= 30 && scoreBpm <= 240 ? Math.round(scoreBpm) : 80));
  const [beats, setBeats] = useState(4);
  const volume = usePracticeVolumes((value) => value.metronome);
  const prevVolume = useRef<number>(practiceVolumeDefaults.metronome);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeBeat, setActiveBeat] = useState(0);
  const startedAt = useRef<number>(0);
  const activeConfig = useRef<{ bpm: number; beats: number }>({ bpm: 80, beats: 4 });
  const tempo = Number(bpm);
  const validTempo = Number.isInteger(tempo) && tempo >= 30 && tempo <= 240;

  useEffect(() => {
    type Status = { playing: boolean; bpm: number; beats: number; volume: number; tray_preset?: boolean };
    let cancelled = false;
    let dispose: (() => void) | undefined;
    function apply(status: Status) {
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
    void listen<Status>("stringnote-metronome-changed", ({ payload }) => apply(payload)).then(async (unlisten) => {
      if (cancelled) { unlisten(); return; }
      dispose = unlisten;
      apply(await invoke<Status>("metronome_status"));
    }).catch(() => { void invoke<Status>("metronome_status").then(apply).catch(() => undefined); });
    return () => {
      cancelled = true;
      dispose?.();
      void invoke("release_score_metronome").catch(() => undefined).finally(() => releaseAndroidAudio("metronome"));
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
      void invoke("start_metronome", { bpm: tempo, beats, volume: volumePercentToGain(volume) }).catch((error) => {
        message(String(error), true);
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [playing, validTempo, tempo, beats, volume, message]);

  async function toggle() {
    setBusy(true);
    try {
      if (playing) {
        await invoke("stop_metronome");
        releaseAndroidAudio("metronome");
        startedAt.current = 0;
        setActiveBeat(0);
      } else {
        await acquireAndroidAudio("metronome");
        activeConfig.current = { bpm: tempo, beats };
        startedAt.current = performance.now();
        setActiveBeat(0);
        await invoke("start_metronome", { bpm: tempo, beats, volume: volumePercentToGain(volume) });
      }
      setPlaying(!playing);
    } catch (error) {
      if (!playing) releaseAndroidAudio("metronome");
      message(String(error), true);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Button type="button" className="practice-dock-button" aria-pressed={playing} variant="outline"
      disabled={busy || (!playing && !validTempo)} onClick={() => void toggle()}>
      {playing ? (
        <>
          <Square aria-hidden="true" />
          <span>节拍器 · {validTempo ? tempo : activeConfig.current.bpm}</span>
          <BeatStrip active={activeBeat} beats={beats} />
        </>
      ) : (
        <><Play aria-hidden="true" />节拍器</>
      )}
    </Button>
    {meterPortal && createPortal(<>
    <label>BPM <Input type="number" min={30} max={240} step={1} value={bpm}
      disabled={busy} onChange={(event) => setBpm(event.target.value)} /></label>
    <label>拍号<NativeSelect value={beats} disabled={busy}
      onChange={(event) => setBeats(Number(event.target.value))}>
      <option value={2}>2/4</option>
      <option value={3}>3/4</option>
      <option value={4}>4/4</option>
      <option value={6}>6/8</option>
    </NativeSelect></label>
    </>, meterPortal)}
    {volumePortal && createPortal(
      <div className="flex items-center gap-2 text-xs">
        <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
          aria-label={volume === 0 ? "取消节拍器静音" : "静音节拍器"}
          onClick={() => {
            if (volume > 0) {
              prevVolume.current = volume;
              savePracticeVolume("metronome", 0);
            } else {
              savePracticeVolume("metronome", prevVolume.current || practiceVolumeDefaults.metronome);
            }
          }}>
          {volume === 0 ? <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
        </Button>
        <span className="w-10 shrink-0">节拍器</span>
        <Slider className="flex-1" aria-label="节拍器音量" min={0} max={100} value={[volume]}
          onValueChange={([next]) => {
            if (typeof next === "number") {
              if (next > 0) prevVolume.current = next;
              savePracticeVolume("metronome", next);
            }
          }} />
        <span className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{volume}%</span>
      </div>,
      volumePortal,
    )}
  </>;
}

export function BeatStrip({ active, beats }: { active: number; beats: number }) {
  return <span className="beat-strip" aria-label={active < 0 ? "等待首拍" : "第 " + (active + 1) + " 拍"}>
    {Array.from({ length: beats }, (_, index) =>
      <span key={index} data-active={index === active || undefined}>{index + 1}</span>)}
  </span>;
}
