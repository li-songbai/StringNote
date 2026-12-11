import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { detectPitch, targetPitch } from "@/pitch";
import { guitarTunings, midiFrequency, noteName } from "@/tunings";

type Preset = keyof typeof guitarTunings | "chromatic";
type Reading = { frequency: number; midi: number; cents: number; string: number | null };
type Capture = {
  context: AudioContext;
  stream?: MediaStream;
  analyser?: AnalyserNode;
  samples?: Float32Array<ArrayBuffer>;
};

function release(capture: Capture) {
  capture.stream?.getTracks().forEach((track) => track.stop());
  if (capture.context.state !== "closed") void capture.context.close().catch(() => {});
}

function captureError(error: unknown) {
  switch (error instanceof DOMException ? error.name : "") {
    case "NotAllowedError": return "麦克风权限被拒绝，请在系统或应用权限中允许麦克风访问。";
    case "NotFoundError": return "没有找到可用的麦克风。";
    case "NotReadableError": return "无法读取麦克风，设备可能正被其他程序占用。";
    case "OverconstrainedError": return "所选麦克风已不可用，请改用系统默认设备。";
    default: return `无法启动麦克风：${String(error)}`;
  }
}

export function Tuner({ onClose }: { onClose: () => void }) {
  const [preset, setPreset] = useState<Preset>("standard");
  const [a4, setA4] = useState("440");
  const [locked, setLocked] = useState<number | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [status, setStatus] = useState<"stopped" | "starting" | "listening">("stopped");
  const [error, setError] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const capture = useRef<Capture | null>(null);
  const reference = useRef<AudioContext | null>(null);
  const skipUntil = useRef(0);
  const stability = useRef<{ reading: Reading | null; misses: number }>({ reading: null, misses: 0 });
  const strings = preset === "chromatic" ? undefined : guitarTunings[preset].midi;
  const calibration = Number(a4);
  const validCalibration = calibration >= 410 && calibration <= 470;

  function resetReading() {
    stability.current = { reading: null, misses: 0 };
    setReading(null);
  }

  function stop() {
    const active = capture.current;
    capture.current = null;
    if (active) release(active);
    setStatus("stopped");
    resetReading();
  }

  useEffect(() => {
    let active = true;
    const media = navigator.mediaDevices;
    async function refreshDevices() {
      try {
        const inputs = (await media?.enumerateDevices() ?? []).filter((item) => item.kind === "audioinput" && item.deviceId);
        if (active) {
          setDevices(inputs);
          setDeviceId((selected) => inputs.some((item) => item.deviceId === selected) ? selected : "");
        }
      } catch {
        if (active) setDevices([]);
      }
    }
    void refreshDevices();
    media?.addEventListener("devicechange", refreshDevices);
    return () => {
      active = false;
      media?.removeEventListener("devicechange", refreshDevices);
      const current = capture.current;
      capture.current = null;
      if (current) release(current);
      const tone = reference.current;
      reference.current = null;
      if (tone) void tone.close().catch(() => {});
    };
  }, []);

  async function start() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("当前运行环境未提供麦克风访问。");
      return;
    }
    let next: Capture | undefined;
    try {
      next = { context: new AudioContext() };
      capture.current = next;
      setStatus("starting");
      void next.context.resume().catch(() => {});
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        },
        video: false,
      });
      next.stream = stream;
      if (capture.current !== next) {
        release(next);
        return;
      }
      await next.context.resume();
      if (capture.current !== next) return;
      const analyser = next.context.createAnalyser();
      analyser.fftSize = next.context.sampleRate > 48_000 ? 8192 : 4096;
      next.context.createMediaStreamSource(stream).connect(analyser);
      next.analyser = analyser;
      next.samples = new Float32Array(analyser.fftSize);
      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", () => {
          if (capture.current !== next) return;
          stop();
          setError("麦克风连接已断开。");
        }, { once: true });
      }
      setStatus("listening");
      void navigator.mediaDevices.enumerateDevices().then((items) => {
        if (capture.current === next) setDevices(items.filter((item) => item.kind === "audioinput" && item.deviceId));
      }).catch(() => {});
    } catch (reason) {
      if (next && capture.current !== next) return;
      stop();
      setError(captureError(reason));
    }
  }

  const sampleLive = useEffectEvent(() => {
    const active = capture.current;
    if (!active?.analyser || !active.samples || !validCalibration || performance.now() < skipUntil.current) return;
    active.analyser.getFloatTimeDomainData(active.samples);
    const pitch = detectPitch(active.samples, active.context.sampleRate, calibration,
      locked === null ? undefined : strings?.[locked]);
    if (!pitch) {
      if (++stability.current.misses >= 5 && stability.current.reading) resetReading();
      return;
    }
    const target = targetPitch(pitch, strings, locked);
    const previous = stability.current.reading;
    const smooth = previous?.midi === target.midi && Math.abs(previous.cents - target.cents) < 70;
    const result = {
      ...target,
      frequency: smooth ? 0.62 * previous.frequency + 0.38 * pitch.frequency : pitch.frequency,
      cents: smooth ? 0.62 * previous.cents + 0.38 * target.cents : target.cents,
    };
    stability.current = { reading: result, misses: 0 };
    setReading(result);
  });

  useEffect(() => {
    if (status !== "listening") return;
    const timer = window.setInterval(() => sampleLive(), 75);
    return () => window.clearInterval(timer);
  }, [status]);

  async function playReference(midi: number) {
    setError("");
    const previous = reference.current;
    if (previous) void previous.close().catch(() => {});
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      reference.current = context;
      await context.resume();
      if (reference.current !== context) return;
      skipUntil.current = performance.now() + 850;
      resetReading();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const now = context.currentTime;
      oscillator.type = "triangle";
      oscillator.frequency.value = midiFrequency(midi, calibration);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.16, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      oscillator.connect(gain).connect(context.destination);
      oscillator.onended = () => {
        if (reference.current === context) reference.current = null;
        if (context?.state !== "closed") void context?.close().catch(() => {});
      };
      oscillator.start();
      oscillator.stop(now + 0.65);
    } catch (reason) {
      if (context && reference.current !== context) return;
      reference.current = null;
      if (context) void context.close().catch(() => {});
      setError(`无法播放参考音：${String(reason)}`);
    }
  }

  const cents = reading?.cents ?? 0;
  const guidance = !reading ? "等待琴弦发声" : Math.abs(cents) <= 5 ? "已对准" : cents < 0 ? "偏低，拧紧弦钮" : "偏高，拧松弦钮";
  return <section className="tuner-panel" aria-label="调音器">
    <div className="flex flex-wrap items-center gap-2">
      <label>调弦 <NativeSelect value={preset} onChange={(event) => {
        setPreset(event.target.value as Preset);
        setLocked(null);
        resetReading();
      }}>
        {Object.entries(guitarTunings).map(([id, tuning]) => <option key={id} value={id}>{tuning.label}</option>)}
        <option value="chromatic">半音阶</option>
      </NativeSelect></label>
      <label>A4（Hz） <Input className="!w-20" type="number" min={410} max={470} step={1} value={a4}
        onChange={(event) => { setA4(event.target.value); resetReading(); }} /></label>
      <label>麦克风 <NativeSelect value={deviceId} disabled={status !== "stopped"} onChange={(event) => setDeviceId(event.target.value)}>
        <option value="">系统默认</option>
        {devices.filter((device) => device.deviceId !== "default").map((device, index) =>
          <option key={device.deviceId} value={device.deviceId}>{device.label || `麦克风 ${index + 1}`}</option>)}
      </NativeSelect></label>
      <Button type="button" disabled={status === "stopped" && !validCalibration}
        onClick={() => status === "stopped" ? void start() : stop()}>
        {status === "starting" ? "取消启动" : status === "listening" ? "停止监听" : "开启麦克风"}
      </Button>
      <Button type="button" variant="ghost" onClick={onClose}>关闭</Button>
    </div>
    <div className="tuner-reading">
      <strong>{reading ? noteName(reading.midi) : "—"}</strong>
      {reading && <span>{reading.frequency.toFixed(1)} Hz · {cents > 0 ? "+" : ""}{cents.toFixed(1)} 音分</span>}
      <span>{status === "listening" ? guidance : status === "starting" ? "正在启动麦克风" : "麦克风已关闭"}</span>
      <div className="tuner-scale" aria-hidden="true">
        <span className="tuner-needle" data-tuned={!!reading && Math.abs(cents) <= 5}
          style={{ left: `${50 + Math.max(-50, Math.min(50, cents))}%` }} />
      </div>
      <div className="tuner-scale-labels" aria-hidden="true"><span>−50</span><span>0</span><span>+50</span></div>
    </div>
    {strings && <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" aria-pressed={locked === null} onClick={() => {
        setLocked(null);
        resetReading();
      }}>自动识弦</Button>
      {strings.map((midi, index) => <div key={index} className="flex gap-1">
        <Button type="button" size="sm" variant={reading?.string === index ? "default" : "outline"}
          aria-pressed={locked === index} onClick={() => { setLocked(index); resetReading(); }}>
          {6 - index} 弦 {noteName(midi)}
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" disabled={!validCalibration}
          aria-label={`试听 ${6 - index} 弦 ${noteName(midi)}`} onClick={() => void playReference(midi)}>
          <Volume2 aria-hidden="true" />
        </Button>
      </div>)}
    </div>}
    {error && <p className="tuner-error" role="alert">{error}</p>}
  </section>;
}
