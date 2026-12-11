import { invoke } from "@tauri-apps/api/core";
import { Play, Square } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { Message } from "@/session";

export function Metronome({ scoreBpm, message }: { scoreBpm?: number; message: Message }) {
  const [bpm, setBpm] = useState(String(scoreBpm && scoreBpm >= 30 && scoreBpm <= 240 ? Math.round(scoreBpm) : 80));
  const [beats, setBeats] = useState(4);
  const [volume, setVolume] = useState(60);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const tempo = Number(bpm);
  const validTempo = Number.isInteger(tempo) && tempo >= 30 && tempo <= 240;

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

  return <section id="metronome" aria-label="节拍器">
    <label>BPM<Input type="number" min={30} max={240} step={1} value={bpm}
      disabled={playing || busy} onChange={(event) => setBpm(event.target.value)} /></label>
    <label>拍号<NativeSelect value={beats} disabled={playing || busy}
      onChange={(event) => setBeats(Number(event.target.value))}>
      <option value={2}>2/4</option>
      <option value={3}>3/4</option>
      <option value={4}>4/4</option>
      <option value={6}>6/8</option>
    </NativeSelect></label>
    <label>节拍器音量<Input type="range" min={0} max={100} value={volume} onChange={(event) => {
      const next = event.currentTarget.valueAsNumber;
      setVolume(next);
      if (playing) void invoke("set_metronome_volume", { volume: next / 100 })
        .catch((error) => message(String(error), true));
    }} /></label>
    <Button type="button" variant="outline" disabled={busy || (!playing && !validTempo)}
      onClick={() => void toggle()}>
      {playing ? <><Square aria-hidden="true" />停止节拍器</> : <><Play aria-hidden="true" />启动节拍器</>}
    </Button>
  </section>;
}
