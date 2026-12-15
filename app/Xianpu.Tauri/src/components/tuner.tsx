import { usePlatform } from "@/platform";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { isAndroidUi, requestAndroidMicrophone, subscribeAndroidInterruption } from "@/platform/android";
import { webAudioOutput } from "@/web-audio-output";
import { loadGuitarSamples } from "@/guitar-sample-bank";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, Lock, Mic, RotateCcw, Volume2, X } from "lucide-react";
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

function captureError(error: unknown, macosShell: boolean) {
  switch (error instanceof DOMException ? error.name : "") {
    case "NotAllowedError": return macosShell
      ? "请在 macOS「系统设置 → 隐私与安全性 → 麦克风」允许弦笺访问，然后重试。"
      : "麦克风权限被拒绝，请在系统或应用权限中允许麦克风访问。";
    case "NotFoundError": return "没有找到可用的麦克风。";
    case "NotReadableError": return "无法读取麦克风，设备可能正被其他程序占用。";
    case "OverconstrainedError": return "所选麦克风已不可用，请改用系统默认设备。";
    default: return `无法启动麦克风：${String(error)}`;
  }
}

export function Tuner({ onClose, compactAndroid = false }: { onClose: () => void; compactAndroid?: boolean }) {
  const { macosShell } = usePlatform();
  const [preset, setPreset] = useState<Preset>("standard");
  const [a4, setA4] = useState("440");
  const [locked, setLocked] = useState<number | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [status, setStatus] = useState<"stopped" | "starting" | "listening">("stopped");
  const [error, setError] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [tunedStrings, setTunedStrings] = useState<number[]>([]);
  const capture = useRef<Capture | null>(null);
  const reference = useRef<AudioContext | null>(null);
  const skipUntil = useRef(0);
  const stability = useRef<{ reading: Reading | null; misses: number; tunedString: number | null; tunedFrames: number }>({
    reading: null, misses: 0, tunedString: null, tunedFrames: 0,
  });
  const strings = preset === "chromatic" ? undefined : guitarTunings[preset].midi;
  const calibration = Number(a4);
  const validCalibration = calibration >= 410 && calibration <= 470;

  function resetReading() {
    stability.current = { reading: null, misses: 0, tunedString: null, tunedFrames: 0 };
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

  const stopOnAndroidInterruption = useEffectEvent(() => {
    if (status === "listening") stop();
    const tone = reference.current;
    reference.current = null;
    if (tone && tone.state !== "closed") void tone.close().catch(() => {});
  });
  useEffect(() => subscribeAndroidInterruption(() => stopOnAndroidInterruption()), []);

  async function start() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("当前运行环境未提供麦克风访问。");
      return;
    }
    let next: Capture | undefined;
    let systemGranted = false;
    try {
      next = { context: new AudioContext() };
      capture.current = next;
      setStatus("starting");
      void next.context.resume().catch(() => {});
      if (!await requestAndroidMicrophone()) {
        if (capture.current === next) {
          stop();
          setError("未允许麦克风。可到系统设置 → 弦笺 → 权限打开麦克风。");
        }
        return;
      }
      if (capture.current !== next) return;
      systemGranted = true;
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
      setError(isAndroidUi() && systemGranted && reason instanceof DOMException && reason.name === "NotAllowedError"
        ? "系统已授权，但网页音频无法打开麦克风。请检查快捷设置里的「麦克风访问」是否打开，然后重试。"
        : captureError(reason, macosShell));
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
    const inTune = Math.abs(result.cents) <= 5 && result.string !== null;
    const sameString = inTune && stability.current.tunedString === result.string;
    const nextFrames = inTune ? (sameString ? stability.current.tunedFrames + 1 : 1) : 0;
    stability.current = {
      reading: result,
      misses: 0,
      tunedString: inTune ? result.string : null,
      tunedFrames: nextFrames,
    };
    if (inTune && result.string !== null && nextFrames >= 7) {
      const idx = result.string;
      setTunedStrings((prev) => (prev.includes(idx) ? prev : [...prev, idx]));
    }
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
      const samples = await loadGuitarSamples(context, [midi], "steel");
      if (reference.current !== context) return;
      skipUntil.current = performance.now() + 1250;
      resetReading();
      const now = context.currentTime + 0.01;
      const buf = samples.get(midi);
      if (buf) {
        const source = context.createBufferSource();
        const gain = context.createGain();
        source.buffer = buf;
        source.playbackRate.value = calibration / 440;
        const duration = Math.min(1.12, buf.duration / Math.max(0.5, source.playbackRate.value));
        gain.gain.setValueAtTime(0.85, now);
        gain.gain.setValueAtTime(0.85, Math.max(now + 0.05, now + duration - 0.06));
        gain.gain.linearRampToValueAtTime(0.0005, now + duration);
        source.connect(gain).connect(webAudioOutput(context));
        source.onended = () => {
          if (reference.current === context) reference.current = null;
          if (context?.state !== "closed") void context?.close().catch(() => {});
        };
        source.start(now);
        source.stop(now + duration + 0.02);
      } else {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "triangle";
        oscillator.frequency.value = midiFrequency(midi, calibration);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.16, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
        oscillator.connect(gain).connect(webAudioOutput(context));
        oscillator.onended = () => {
          if (reference.current === context) reference.current = null;
          if (context?.state !== "closed") void context?.close().catch(() => {});
        };
        oscillator.start(now);
        oscillator.stop(now + 0.65);
      }
    } catch (reason) {
      if (context && reference.current !== context) return;
      reference.current = null;
      if (context) void context.close().catch(() => {});
      setError(`无法播放参考音：${String(reason)}`);
    }
  }

  const cents = reading?.cents ?? 0;
  const clampedCents = Math.max(-50, Math.min(50, cents));
  const tuned = !!reading && Math.abs(cents) <= 5;
  const angle = (clampedCents / 50) * 62; // -62deg .. +62deg
  const guidance = !reading
    ? "请拨响任意琴弦..."
    : tuned ? "音准已对准！" : cents < 0 ? "偏低，请拧紧弦钮" : "偏高，请拧松弦钮";

  const tuningOptions = (<div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-xs">
          <label className="flex items-center gap-2 text-muted-foreground">调弦
            <NativeSelect value={preset} onChange={(event) => {
              setPreset(event.target.value as Preset);
              setLocked(null);
              setTunedStrings([]);
              resetReading();
            }}>
              {Object.entries(guitarTunings).map(([id, tuning]) => <option key={id} value={id}>{tuning.label}</option>)}
              <option value="chromatic">半音阶</option>
            </NativeSelect>
          </label>
          <label className="flex items-center gap-2 text-muted-foreground">基准 A4
            <Input className="h-8 w-20 text-xs" type="number" min={410} max={470} step={1} value={a4}
              onChange={(event) => { setA4(event.target.value); resetReading(); }} />
            <span>Hz</span>
          </label>
          <label className="flex items-center gap-2 text-muted-foreground">输入
            <NativeSelect value={deviceId} disabled={status !== "stopped"} onChange={(event) => setDeviceId(event.target.value)}>
              <option value="">系统默认麦克风 / 声卡</option>
              {devices.filter((device) => device.deviceId !== "default").map((device, index) =>
                <option key={device.deviceId} value={device.deviceId}>{device.label || `麦克风 ${index + 1}`}</option>)}
            </NativeSelect>
          </label>
        </div>);

  return (
    <section data-android-compact-tuner={compactAndroid || undefined} className="flex max-h-[calc(100dvh-26px)] flex-col overflow-hidden bg-card" aria-label="吉他实时调音器">
      {/* Header (15-tuner-dialog.png) */}
      <div className="tool-dialog-head">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--tint-border)] bg-accent text-accent-foreground">
            <Mic className="size-4" />
          </div>
          <div>
            <h2 className="m-0 text-sm font-bold text-foreground">吉他调音器</h2>
            {!compactAndroid && <p className="mt-0.5 text-xs text-muted-foreground">选择调弦方式，点击琴弦试听基准音并锁定该弦。</p>}
          </div>
        </div>
        <Button type="button" size="sm" variant="ghost" aria-label="关闭弹窗" className="h-8 w-8 shrink-0 p-0 text-muted-foreground" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>

      {/* Body */}
      <div className="tuner-body space-y-4 overflow-y-auto bg-secondary/60 p-5">
        {!compactAndroid && tuningOptions}

        {/* Semicircular SVG Arc Gauge */}
        <div className="tuner-gauge flex flex-col items-center rounded-2xl border border-border bg-card px-6 py-5">
          <svg viewBox="0 0 260 140" className="tuner-arc w-full max-w-[300px]" aria-hidden="true">
            <path d="M 32 124 A 98 98 0 0 1 228 124" fill="none" stroke="var(--border)" strokeWidth="10" strokeLinecap="round" />
            <path d="M 116 27 A 98 98 0 0 1 144 27" fill="none" stroke="var(--brand)" strokeWidth="10" strokeLinecap="round" opacity="0.75" />
            <text x="18" y="136" fontSize="11" fill="var(--muted)" fontWeight="600">-50</text>
            <text x="126" y="16" fontSize="11" fill="var(--brand)" fontWeight="700">0</text>
            <text x="228" y="136" fontSize="11" fill="var(--muted)" fontWeight="600">+50</text>
            <g transform={`rotate(${reading ? angle : 0} 130 124)`}>
              <line x1="130" y1="124" x2="130" y2="32" stroke={tuned ? "var(--brand)" : "var(--muted)"} strokeWidth="3" strokeLinecap="round" />
              <circle cx="130" cy="124" r="6" fill={tuned ? "var(--brand)" : "var(--muted)"} />
            </g>
          </svg>
          <div className={`mt-1 text-3xl font-bold tabular-nums ${tuned ? "text-primary" : "text-foreground"}`}>
            {reading ? noteName(reading.midi) : "— —"}
          </div>
          <div className="mt-1 text-xs font-medium text-muted-foreground">
            {status === "listening" ? guidance : status === "starting" ? "正在启动麦克风..." : compactAndroid ? "开启麦克风后拨弦" : "点击左下角「开启麦克风」，或点击下方琴弦听基准音"}
          </div>
          {reading && (
            <div className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
              {reading.frequency.toFixed(1)} Hz · {cents > 0 ? "+" : ""}{cents.toFixed(1)} 音分
            </div>
          )}
        </div>

        {/* 6-String Clickable Cards */}
        {strings && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {compactAndroid ? "点弦试听／锁定" : "点击卡片锁定单弦并听基准音"} · 已调准 <strong className="text-primary">{tunedStrings.length}/{strings.length}</strong>
              </span>
              <div className="flex items-center gap-1">
                {tunedStrings.length > 0 && (
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs text-muted-foreground"
                    onClick={() => setTunedStrings([])}>
                    <RotateCcw className="size-3" />重置标记
                  </Button>
                )}
                {locked !== null && (
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs text-primary"
                    onClick={() => { setLocked(null); resetReading(); }}>恢复自动识弦</Button>
                )}
              </div>
            </div>
            <div className="tuner-strings grid grid-cols-3 gap-2 sm:grid-cols-6">
              {strings.map((midi, index) => {
                const isLocked = locked === index;
                const isActive = reading?.string === index || isLocked;
                const isDone = tunedStrings.includes(index);
                return (
                  <button key={index} type="button" aria-pressed={isLocked}
                    onClick={() => {
                      setLocked((prev) => prev === index ? null : index);
                      resetReading();
                      if (validCalibration) void playReference(midi);
                    }}
                    className={`relative flex cursor-pointer flex-col items-center rounded-xl border py-2.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      isLocked
                        ? "border-primary bg-accent text-accent-foreground ring-1 ring-primary/40 shadow-xs"
                        : isActive
                          ? "border-primary/80 bg-accent/70 text-accent-foreground shadow-xs"
                          : isDone
                            ? "border-primary/40 bg-accent/45 text-foreground"
                            : "border-border bg-card text-foreground hover:border-primary/40"
                    }`}>
                    {isLocked && (
                      <span className="absolute left-1.5 top-1.5 inline-flex size-4 items-center justify-center rounded-full bg-primary/15 text-primary" title="已锁定单弦">
                        <Lock className="size-2.5" aria-hidden="true" />
                      </span>
                    )}
                    {isDone && (
                      <span className="absolute right-1.5 top-1.5 inline-flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground" title="已稳定调准">
                        <Check className="size-2.5" aria-hidden="true" />
                      </span>
                    )}
                    <span className="text-sm font-bold">{noteName(midi)}</span>
                    <span className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-muted-foreground">
                      {isLocked ? "已锁定" : `${6 - index}弦`} <Volume2 className="size-3" aria-hidden="true" />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {compactAndroid && <AndroidDisclosure compact label="调音设置"
          hint={(preset === "chromatic" ? "半音阶" : guitarTunings[preset].label) + " · A4 " + (a4 || "440") + " Hz"}>{tuningOptions}</AndroidDisclosure>}
        {error && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
            {error}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="tuner-actions flex items-center justify-between border-t border-border bg-card px-5 py-3">
        <Button type="button" size="sm" variant="outline"
          className="rounded-lg border-[var(--tint-border)] bg-accent px-4 text-xs font-semibold text-accent-foreground hover:brightness-95"
          disabled={status === "stopped" && !validCalibration}
          onClick={() => status === "stopped" ? void start() : stop()}>
          <Mic className="size-3.5" />
          {status === "starting" ? "取消启动" : status === "listening" ? "停止监听" : "开启麦克风"}
        </Button>
        <Button type="button" size="sm" className="rounded-lg px-5" onClick={onClose}>
          完成
        </Button>
      </div>
    </section>
  );
}
