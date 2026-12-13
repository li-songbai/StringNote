import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Slider } from "@/components/ui/slider";
import { savePracticeVolume, usePracticeVolumes, type Message } from "@/session";

export function Metronome({ scoreBpm, message, meterPortal, volumePortal }: {
  scoreBpm?: number;
  message: Message;
  meterPortal?: HTMLElement | null;
  volumePortal?: HTMLElement | null;
}) {
  const [bpm, setBpm] = useState(String(scoreBpm && scoreBpm >= 30 && scoreBpm <= 240 ? Math.round(scoreBpm) : 80));
  const [beats, setBeats] = useState(4);
  const volume = usePracticeVolumes((value) => value.metronome);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const tempo = Number(bpm);
  const validTempo = Number.isInteger(tempo) && tempo >= 30 && tempo <= 240;
  useEffect(() => {
    type Status = { playing: boolean; bpm: number; beats: number; volume: number; tray_preset?: boolean };
    let cancelled = false;
    let dispose: (() => void) | undefined;
    function apply(status: Status) {
      if (cancelled) return;
      setPlaying(status.playing);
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
      void invoke("release_score_metronome").catch(() => undefined);
    };
  }, []);

  async function toggle() {
    setBusy(true);
    try {
      if (playing) await invoke("stop_metronome");
      else await invoke("start_metronome", { bpm: tempo, beats, volume: volume / 100 });
      setPlaying(!playing);
    } catch (error) {
      message(String(error), true);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Button type="button" className="practice-dock-button" aria-pressed={playing} variant="outline"
      disabled={busy || (!playing && !validTempo)} onClick={() => void toggle()}>
      {playing ? <><Square aria-hidden="true" />节拍器 · {tempo} BPM</> : <><Play aria-hidden="true" />节拍器</>}
    </Button>
    {meterPortal && createPortal(<>
    <label>BPM <Input type="number" min={30} max={240} step={1} value={bpm}
      disabled={playing || busy} onChange={(event) => setBpm(event.target.value)} /></label>
    <label>拍号<NativeSelect value={beats} disabled={playing || busy}
      onChange={(event) => setBeats(Number(event.target.value))}>
      <option value={2}>2/4</option>
      <option value={3}>3/4</option>
      <option value={4}>4/4</option>
      <option value={6}>6/8</option>
    </NativeSelect></label>
    </>, meterPortal)}
    {volumePortal && createPortal(
      <label className="flex items-center gap-2 text-xs">
        <span className="shrink-0">节拍器音量</span>
        <Slider className="w-24" min={0} max={100} value={[volume]}
          onValueChange={([next]) => savePracticeVolume("metronome", next)} />
        <span className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{volume}%</span>
      </label>,
      volumePortal,
    )}
  </>;
}
