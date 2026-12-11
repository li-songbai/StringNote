import { invoke } from "@tauri-apps/api/core";
import { Pause, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { usePlaybackClock, type BackingInfo, type Message } from "@/session";

function formatTime(value: number) {
  const centiseconds = Math.max(0, Math.round(value * 100));
  return `${Math.floor(centiseconds / 6000)}:${((centiseconds % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

function Progress({ canSeek, seek, loopRange }: {
  canSeek: boolean;
  seek: (seconds: number) => Promise<void>;
  loopRange: [number, number] | null;
}) {
  const seconds = usePlaybackClock((clock) => clock.seconds);
  const duration = usePlaybackClock((clock) => clock.duration);
  const [target, setTarget] = useState<number | null>(null);
  const min = loopRange?.[0] ?? 0;
  const max = Math.max(min, (loopRange?.[1] ?? duration) - 0.01);
  useEffect(() => { if (!canSeek) setTarget(null); }, [canSeek]);
  if (seconds === null) return null;
  return <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
    event.preventDefault();
    if (target !== null) {
      void seek(target);
      setTarget(null);
    }
  }}>
    <input aria-label={loopRange ? "循环内跳转位置" : "跳转位置"} type="range" step="any" min={min} max={max}
      value={Math.max(min, Math.min(target ?? seconds, max))} disabled={!canSeek || max === min}
      onChange={(event) => setTarget(event.currentTarget.valueAsNumber)} />
    <output id="backing-position" aria-label="伴奏进度">
      {formatTime(target ?? seconds)} / {formatTime(duration)}
    </output>
    <Button type="submit" variant="outline" disabled={!canSeek || target === null}>跳转</Button>
  </form>;
}

export function Backing({ info, message, saveSettings, exportPack, exportDisabled }: {
  info: BackingInfo; message: Message; exportPack: () => void; exportDisabled: boolean;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null) => void;
}) {
  const [status, setStatus] = useState<"stopped" | "playing" | "paused">("stopped");
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState("1");
  const [volume, setVolume] = useState(100);
  const [loop, setLoop] = useState(info.loopA !== null && info.loopB !== null && info.loopB > info.loopA);
  const [start, setStart] = useState(String(info.loopA ?? 0));
  const [end, setEnd] = useState(info.loopB === null ? "" : String(info.loopB));
  const [bpm, setBpm] = useState(String(info.bpm));
  const [offset, setOffset] = useState(String(info.syncOffset));
  const [duration, setDuration] = useState<number>();
  const [activeLoop, setActiveLoop] = useState<[number, number] | null>(null);
  const mounted = useRef(false);
  const settingsDisabled = busy || exportDisabled || status !== "stopped";
  const playing = status === "playing";
  const playLabel = playing ? "暂停" : status === "paused" ? "继续播放" : "播放";

  useEffect(() => {
    mounted.current = true;
    usePlaybackClock.setState({ seconds: null, duration: 0 });
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!playing || busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const progress = await invoke<{ position: number; finished: boolean }>("backing_position");
        if (cancelled) return;
        usePlaybackClock.setState({ seconds: progress.position });
        if (progress.finished) setStatus("stopped");
        else timer = setTimeout(poll, 100);
      } catch (error) {
        if (cancelled) return;
        setStatus("stopped");
        message(String(error), true);
      }
    }
    timer = setTimeout(poll, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [playing, busy, message]);

  async function change(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (mounted.current) message(String(error), true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function togglePlayback() {
    void change(async () => {
      if (status === "stopped") {
        const loopRange: [number, number] | null = loop ? [Number(start), Number(end)] : null;
        if (loop && (!start || !end || loopRange?.some((value) => !Number.isFinite(value)))) {
          throw new Error("请填写 A 点和 B 点。");
        }
        const length = await invoke<number>("start_backing", { speed: Number(speed), loopRange, volume: volume / 100 });
        if (!mounted.current) return;
        setDuration(length);
        setActiveLoop(loopRange);
        usePlaybackClock.setState({ duration: length, seconds: loopRange?.[0] ?? 0 });
        setStatus("playing");
      } else {
        await invoke("pause_backing", { paused: playing });
        if (mounted.current) setStatus(playing ? "paused" : "playing");
      }
    });
  }

  function markLoopPoint(point: "A" | "B") {
    void change(async () => {
      const { position } = await invoke<{ position: number }>("backing_position");
      if (!mounted.current) return;
      const seconds = String(Math.floor(position * 1000) / 1000);
      if (point === "A") setStart(seconds);
      else setEnd(seconds);
      setLoop(true);
      message(`已标记 ${point} 点，重新播放时应用。`);
    });
  }

  function adjustVolume(nextVolume: number) {
    if (status === "stopped") {
      setVolume(nextVolume);
      return;
    }
    void change(async () => {
      await invoke("set_backing_volume", { volume: nextVolume / 100 });
      if (mounted.current) setVolume(nextVolume);
    });
  }

  function persistSettings() {
    if (!bpm || !offset || (loop && (!start || !end))) {
      message("请填写节拍、同步偏移和启用的循环点。", true);
      return;
    }
    saveSettings(Number(bpm), Number(offset), loop ? [Number(start), Number(end)] : null);
  }

  return (
    <section id="backing" aria-label="伴奏">
      <div className="speed-field">
        <label htmlFor="backing-speed">速度</label>
        <NativeSelect id="backing-speed" value={speed} disabled={settingsDisabled}
          onChange={(event) => setSpeed(event.target.value)}>
          {[0.5, 0.75, 1, 1.25, 1.5].map((value) => <option key={value} value={value}>{value}×</option>)}
        </NativeSelect>
      </div>
      <div className="speed-field">
        <label htmlFor="backing-volume">音量</label>
        <NativeSelect id="backing-volume" value={volume} disabled={busy || exportDisabled}
          onChange={(event) => adjustVolume(Number(event.target.value))}>
          {Array.from({ length: 11 }, (_, index) => index * 10).map((value) =>
            <option key={value} value={value}>{value}%</option>)}
        </NativeSelect>
      </div>
      <label><Input id="backing-loop" type="checkbox" checked={loop} disabled={settingsDisabled}
        onChange={(event) => setLoop(event.target.checked)} />A/B 循环</label>
      <label>A（秒）<Input id="backing-a" type="number" step="0.001" min="0" max={duration}
        value={start} disabled={settingsDisabled || !loop} onChange={(event) => setStart(event.target.value)} /></label>
      <label>B（秒）<Input id="backing-b" type="number" step="0.001" min="0" max={duration}
        value={end} disabled={settingsDisabled || !loop} onChange={(event) => setEnd(event.target.value)} /></label>
      <label>节拍（BPM）<Input type="number" min="24" max="240" step="1"
        value={bpm} disabled={settingsDisabled} onChange={(event) => setBpm(event.target.value)} /></label>
      <label>同步偏移（秒）<Input type="number" min="-600" max="36000" step="0.001"
        value={offset} disabled={settingsDisabled} onChange={(event) => setOffset(event.target.value)} /></label>
      <Button variant="outline" type="button" disabled={settingsDisabled} onClick={persistSettings}>保存练琴设置</Button>
      <Button id="backing-play" type="button" disabled={busy || exportDisabled} onClick={togglePlayback}>
        {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{playLabel}
      </Button>
      <Button id="backing-stop" type="button" variant="outline" disabled={busy || status === "stopped"}
        onClick={() => void change(async () => {
          await invoke("stop_backing");
          if (!mounted.current) return;
          setStatus("stopped");
          usePlaybackClock.setState({ seconds: 0 });
        })}><Square aria-hidden="true" />停止</Button>
      <Button variant="outline" type="button" disabled={busy || exportDisabled || status === "stopped"}
        onClick={() => markLoopPoint("A")}>标记 A 点</Button>
      <Button variant="outline" type="button" disabled={busy || exportDisabled || status === "stopped"}
        onClick={() => markLoopPoint("B")}>标记 B 点</Button>
      <Progress canSeek={!busy && !exportDisabled && status !== "stopped"}
        loopRange={status !== "stopped" ? activeLoop : null}
        seek={(seconds) => change(async () => {
          await invoke("seek_backing", { seconds });
          if (mounted.current) usePlaybackClock.setState({ seconds });
        })} />
      <Button variant="outline" type="button" disabled={exportDisabled} onClick={exportPack}>导出练琴包</Button>
    </section>
  );
}
