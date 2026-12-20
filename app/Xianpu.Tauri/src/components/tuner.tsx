import { usePlatform } from "@/platform";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { isAndroidUi, requestAndroidMicrophone, subscribeAndroidInterruption } from "@/platform/android";
import { webAudioOutput } from "@/web-audio-output";
import { loadGuitarSamples } from "@/guitar-sample-bank";
import { readPracticeGain, readPracticeVolume } from "@/session";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, Lock, Mic, RotateCcw, Volume2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { detectPitch, medianNumber, recentSignalRms, signalLevel, targetPitch } from "@/pitch";
import { guitarTunings, midiFrequency, noteName } from "@/tunings";

type Preset = keyof typeof guitarTunings | "chromatic";
type Reading = { frequency: number; midi: number; detectedMidi: number; cents: number; string: number | null };
type Capture = {
  context: AudioContext;
  stream?: MediaStream;
  analyser?: AnalyserNode;
  samples?: Float32Array<ArrayBuffer>;
};

const PRESET_KEY = "stringnote.tuner.preset";
const A4_KEY = "stringnote.tuner.a4";
const GAUGE_TICKS = [-50, -30, -15, -5, 0, 5, 15, 30, 50] as const;
const MAX_NEEDLE_DEG = 52;

function centsToNeedleAngle(cents: number): number {
  const clamped = Math.max(-50, Math.min(50, cents));
  return (clamped / 50) * MAX_NEEDLE_DEG;
}

function readSavedPreset(): Preset {
  try {
    const saved = localStorage.getItem(PRESET_KEY);
    if (saved === "chromatic" || (saved && saved in guitarTunings)) return saved as Preset;
  } catch { /* ignore storage errors */ }
  return "standard";
}

function readSavedA4(): string {
  try {
    const saved = localStorage.getItem(A4_KEY);
    const num = Number(saved);
    if (saved && Number.isFinite(num) && num >= 410 && num <= 470) return saved;
  } catch { /* ignore storage errors */ }
  return "440";
}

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
  const [preset, setPreset] = useState<Preset>(readSavedPreset);
  const [a4, setA4] = useState<string>(readSavedA4);
  const [locked, setLocked] = useState<number | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [status, setStatus] = useState<"stopped" | "starting" | "listening">("stopped");
  const [referencePlaying, setReferencePlaying] = useState(false);
  const [error, setError] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [tunedStrings, setTunedStrings] = useState<number[]>([]);
  const capture = useRef<Capture | null>(null);
  const reference = useRef<AudioContext | null>(null);
  const skipUntil = useRef(0);
  const needleRef = useRef<SVGGElement>(null);
  const levelBarRef = useRef<HTMLDivElement>(null);
  const targetAngleRef = useRef(0);
  const displayedAngleRef = useRef(0);
  const targetLevelRef = useRef(0);
  const displayedLevelRef = useRef(0);
  const envelope = useRef<{
    prevRms: number;
    prev2Rms: number;
    peakRms: number;
    attackBlankUntil: number;
    muteBlankUntil: number;
  }>({
    prevRms: 0,
    prev2Rms: 0,
    peakRms: 0,
    attackBlankUntil: 0,
    muteBlankUntil: 0,
  });
  const stability = useRef<{
    reading: Reading | null;
    misses: number;
    tunedString: number | null;
    tunedFrames: number;
    recentCents: number[];
    recentFreq: number[];
    pending: { midi: number; string: number | null; cents: number[]; freqs: number[] } | null;
  }>({
    reading: null,
    misses: 0,
    tunedString: null,
    tunedFrames: 0,
    recentCents: [],
    recentFreq: [],
    pending: null,
  });
  const strings = preset === "chromatic" ? undefined : guitarTunings[preset].midi;
  const calibration = Number(a4);
  const validCalibration = Number.isFinite(calibration) && calibration >= 410 && calibration <= 470;

  useEffect(() => {
    try { localStorage.setItem(PRESET_KEY, preset); } catch { /* ignore */ }
  }, [preset]);

  useEffect(() => {
    if (!validCalibration) return;
    try { localStorage.setItem(A4_KEY, a4); } catch { /* ignore */ }
  }, [a4, validCalibration]);

  function resetReading() {
    stability.current = {
      reading: null,
      misses: 0,
      tunedString: null,
      tunedFrames: 0,
      recentCents: [],
      recentFreq: [],
      pending: null,
    };
    targetAngleRef.current = 0;
    setReading(null);
  }

  function stop() {
    const active = capture.current;
    capture.current = null;
    if (active) release(active);
    envelope.current = { prevRms: 0, prev2Rms: 0, peakRms: 0, attackBlankUntil: 0, muteBlankUntil: 0 };
    targetLevelRef.current = 0;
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
    if (status !== "stopped") stop();
    const tone = reference.current;
    reference.current = null;
    if (tone && tone.state !== "closed") void tone.close().catch(() => {});
    setReferencePlaying(false);
  });
  useEffect(() => subscribeAndroidInterruption(() => stopOnAndroidInterruption()), []);

  async function start(selectedDevice = deviceId) {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("当前运行环境未提供麦克风访问。");
      return;
    }
    const existing = capture.current;
    if (existing) {
      capture.current = null;
      release(existing);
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
          ...(selectedDevice ? { deviceId: { exact: selectedDevice } } : {}),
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
      analyser.fftSize = next.context.sampleRate > 48_000 ? 16_384 : 8192;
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
    if (!active?.analyser || !active.samples || !validCalibration) return;
    const now = performance.now();
    if (now < skipUntil.current) {
      targetLevelRef.current = 0;
      envelope.current = { prevRms: 0, prev2Rms: 0, peakRms: 0, attackBlankUntil: 0, muteBlankUntil: 0 };
      return;
    }
    if (referencePlaying) setReferencePlaying(false);

    const sampleRate = active.context.sampleRate;
    active.analyser.getFloatTimeDomainData(active.samples);
    const curRms = recentSignalRms(active.samples, sampleRate, 0.035);
    targetLevelRef.current = signalLevel(active.samples, sampleRate);

    const env = envelope.current;
    const prevRms = env.prevRms;
    const prev2Rms = env.prev2Rms;
    env.prev2Rms = prevRms;
    env.prevRms = curRms;

    // 1. Left-hand mute gate: abrupt RMS cliff (>58% drop in 35ms or >72% in 70ms) indicates
    // intentional string damping; clear immediately and ignore residual body/touch harmonics for 180ms.
    const muted = (prevRms > 0.01 && curRms < prevRms * 0.42)
      || (prev2Rms > 0.014 && curRms < prev2Rms * 0.28);
    if (muted) {
      env.peakRms = 0;
      env.attackBlankUntil = 0;
      env.muteBlankUntil = now + 180;
      if (stability.current.reading || stability.current.pending) resetReading();
      return;
    }

    // 2. Pluck-attack blanking: sudden sharp RMS climb indicates pick/finger attack transient
    // (especially wound bass strings like 5th string A2 where pitch starts +10..25 cents sharp
    // and the buffer holds half-silence). Skip ~125ms so the needle lands on the settled pitch.
    if (curRms > Math.max(prevRms, 0.004) * 2.1 && curRms > 0.012) {
      env.peakRms = curRms;
      env.muteBlankUntil = 0;
      env.attackBlankUntil = now + 125;
      stability.current.pending = null;
      return;
    }

    env.peakRms = Math.max(curRms, env.peakRms * 0.982);
    if (now < env.muteBlankUntil || now < env.attackBlankUntil) return;

    // 3. Relative decay floor: once sustain falls >21 dB below the pluck's peak, stop tracking
    // weak residual body/sympathetic overtones.
    if (env.peakRms > 0.015 && curRms < env.peakRms * 0.09) {
      if (++stability.current.misses >= 6 && stability.current.reading) resetReading();
      return;
    }

    const bounds = strings && locked === null
      ? { minMidi: Math.min(...strings) - 4, maxMidi: Math.max(...strings) + 4 }
      : undefined;
    const pitch = detectPitch(
      active.samples,
      sampleRate,
      calibration,
      locked === null ? undefined : strings?.[locked],
      bounds,
    );
    if (!pitch) {
      if (++stability.current.misses >= 8 && stability.current.reading) resetReading();
      return;
    }

    const previous = stability.current.reading;
    const target = targetPitch(pitch, strings, locked, previous?.string ?? null);
    const isBass = target.midi < 50;
    const lockSpread = isBass ? 14 : 12;

    // Require 3 steady frames (~105ms after attack blank) before initial lock or switching strings,
    // so residual transients or single-frame reflections never jerk the needle.
    if (!previous) {
      const pending = stability.current.pending;
      if (
        pending
        && pending.midi === target.midi
        && pending.string === target.string
        && Math.abs(pending.cents[pending.cents.length - 1] - target.cents) <= lockSpread
      ) {
        const nextCents = [...pending.cents, target.cents];
        const nextFreqs = [...pending.freqs, pitch.frequency];
        if (nextCents.length >= 3) {
          const initCents = medianNumber(nextCents);
          const initFreq = medianNumber(nextFreqs);
          const result: Reading = { ...target, frequency: initFreq, cents: initCents };
          stability.current = {
            reading: result,
            misses: 0,
            tunedString: Math.abs(initCents) <= 5 && result.string !== null ? result.string : null,
            tunedFrames: Math.abs(initCents) <= 5 && result.string !== null ? 1 : 0,
            recentCents: nextCents,
            recentFreq: nextFreqs,
            pending: null,
          };
          targetAngleRef.current = centsToNeedleAngle(result.cents);
          setReading(result);
        } else {
          stability.current.pending = { midi: target.midi, string: target.string, cents: nextCents, freqs: nextFreqs };
        }
      } else {
        stability.current.pending = { midi: target.midi, string: target.string, cents: [target.cents], freqs: [pitch.frequency] };
      }
      return;
    }

    const sameStream = previous.midi === target.midi
      && previous.string === target.string
      && Math.abs(previous.cents - target.cents) <= 45;

    if (!sameStream) {
      const pending = stability.current.pending;
      if (
        pending
        && pending.midi === target.midi
        && pending.string === target.string
        && Math.abs(pending.cents[pending.cents.length - 1] - target.cents) <= 22
      ) {
        const nextCents = [...pending.cents, target.cents];
        const nextFreqs = [...pending.freqs, pitch.frequency];
        if (nextCents.length >= 3) {
          const initCents = medianNumber(nextCents);
          const initFreq = medianNumber(nextFreqs);
          const result: Reading = { ...target, frequency: initFreq, cents: initCents };
          stability.current = {
            reading: result,
            misses: 0,
            tunedString: Math.abs(initCents) <= 5 && result.string !== null ? result.string : null,
            tunedFrames: Math.abs(initCents) <= 5 && result.string !== null ? 1 : 0,
            recentCents: nextCents,
            recentFreq: nextFreqs,
            pending: null,
          };
          targetAngleRef.current = centsToNeedleAngle(result.cents);
          setReading(result);
        } else {
          stability.current.pending = { midi: target.midi, string: target.string, cents: nextCents, freqs: nextFreqs };
        }
      } else {
        stability.current.pending = { midi: target.midi, string: target.string, cents: [target.cents], freqs: [pitch.frequency] };
      }
      return;
    }

    const windowCap = isBass ? 8 : 6;
    const recentCents = [...stability.current.recentCents.slice(-windowCap), target.cents];
    const recentFreq = [...stability.current.recentFreq.slice(-windowCap), pitch.frequency];
    const medianCents = medianNumber(recentCents);
    const medianFreq = medianNumber(recentFreq);
    const delta = Math.abs(medianCents - previous.cents);
    // Heavy damping on small acoustic micro-flutter (extra calm on bass strings near A0 body mode);
    // faster tracking when actively turning a tuning peg.
    const alpha = isBass
      ? (delta <= 8 ? 0.12 : delta <= 20 ? 0.22 : 0.34)
      : (delta <= 6 ? 0.16 : delta <= 18 ? 0.26 : 0.38);
    const result: Reading = {
      ...target,
      frequency: previous.frequency + (medianFreq - previous.frequency) * alpha,
      cents: previous.cents + (medianCents - previous.cents) * alpha,
    };

    const inTune = Math.abs(result.cents) <= 5 && result.string !== null;
    const sameString = inTune && stability.current.tunedString === result.string;
    const nextFrames = inTune ? (sameString ? stability.current.tunedFrames + 1 : 1) : 0;
    stability.current = {
      reading: result,
      misses: 0,
      tunedString: inTune ? result.string : null,
      tunedFrames: nextFrames,
      recentCents,
      recentFreq,
      pending: null,
    };
    targetAngleRef.current = centsToNeedleAngle(result.cents);
    if (inTune && result.string !== null && nextFrames >= 14) {
      const idx = result.string;
      setTunedStrings((prev) => (prev.includes(idx) ? prev : [...prev, idx]));
    }
    setReading(result);
  });

  useEffect(() => {
    if (status !== "listening") return;
    const timer = window.setInterval(() => sampleLive(), 35);
    return () => window.clearInterval(timer);
  }, [status]);

  // 60 FPS damped animation for the needle and mic level meter without triggering React re-renders.
  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    const animate = (now: number) => {
      const dt = Math.min(0.08, Math.max(0.001, (now - last) / 1000));
      last = now;
      const needleAlpha = 1 - Math.exp(-dt * 8.5);
      displayedAngleRef.current += (targetAngleRef.current - displayedAngleRef.current) * needleAlpha;
      if (Math.abs(targetAngleRef.current - displayedAngleRef.current) < 0.05) {
        displayedAngleRef.current = targetAngleRef.current;
      }
      needleRef.current?.setAttribute("transform", `rotate(${displayedAngleRef.current.toFixed(2)} 130 124)`);

      const levelAlpha = targetLevelRef.current > displayedLevelRef.current
        ? 1 - Math.exp(-dt * 24)
        : 1 - Math.exp(-dt * 9);
      displayedLevelRef.current += (targetLevelRef.current - displayedLevelRef.current) * levelAlpha;
      if (displayedLevelRef.current < 0.004 && targetLevelRef.current === 0) displayedLevelRef.current = 0;
      if (levelBarRef.current) {
        levelBarRef.current.style.width = `${(displayedLevelRef.current * 100).toFixed(1)}%`;
      }
      frame = window.requestAnimationFrame(animate);
    };
    frame = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  async function playReference(midi: number) {
    setError("");
    if (readPracticeVolume("audition") === 0) {
      setError("吉他音量当前为静音，请在设置或练琴音量中调高「吉他」后再试听基准音。");
      return;
    }
    const auditionGain = readPracticeGain("audition");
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
      setReferencePlaying(true);
      resetReading();
      const now = context.currentTime + 0.01;
      const buf = samples.get(midi);
      if (buf) {
        const source = context.createBufferSource();
        const gain = context.createGain();
        source.buffer = buf;
        source.playbackRate.value = calibration / 440;
        const duration = Math.min(1.12, buf.duration / Math.max(0.5, source.playbackRate.value));
        const peakGain = 0.92 * auditionGain;
        gain.gain.setValueAtTime(peakGain, now);
        gain.gain.setValueAtTime(peakGain, Math.max(now + 0.05, now + duration - 0.06));
        gain.gain.linearRampToValueAtTime(0.0005, now + duration);
        source.connect(gain).connect(webAudioOutput(context));
        source.onended = () => {
          if (reference.current === context) {
            reference.current = null;
            setReferencePlaying(false);
          }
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
        gain.gain.exponentialRampToValueAtTime(Math.max(0.002, 0.22 * auditionGain), now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
        oscillator.connect(gain).connect(webAudioOutput(context));
        oscillator.onended = () => {
          if (reference.current === context) {
            reference.current = null;
            setReferencePlaying(false);
          }
          if (context?.state !== "closed") void context?.close().catch(() => {});
        };
        oscillator.start(now);
        oscillator.stop(now + 0.65);
      }
    } catch (reason) {
      if (context && reference.current !== context) return;
      reference.current = null;
      setReferencePlaying(false);
      if (context) void context.close().catch(() => {});
      setError(`无法播放参考音：${String(reason)}`);
    }
  }

  const cents = reading?.cents ?? 0;
  const absCents = Math.abs(cents);
  const tuned = !!reading && absCents <= 5;
  const close = !!reading && absCents > 5 && absCents <= 18;
  const farOffNote = !!reading && reading.detectedMidi !== reading.midi && absCents >= 65;
  const needleColor = !reading
    ? "var(--muted)"
    : tuned ? "var(--brand)" : close ? "#d97706" : "#dc2626";
  const allTuned = !!strings && tunedStrings.length === strings.length;

  const guidance = referencePlaying
    ? "正在播放基准音，稍后自动恢复监听..."
    : !reading
      ? (locked !== null && strings ? `请拨响第 ${6 - locked} 弦（${noteName(strings[locked])}）...` : "请拨响任意琴弦...")
      : tuned
        ? "音准已对准！"
        : close
          ? (cents < 0 ? "略偏低，微调拧紧" : "略偏高，微调拧松")
          : (cents < 0 ? "偏低，请拧紧弦钮" : "偏高，请拧松弦钮");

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
          <label className="flex items-center gap-1.5 text-muted-foreground">基准 A4
            <Input className="h-8 w-20 text-xs" type="number" min={410} max={470} step={1} value={a4}
              onChange={(event) => { setA4(event.target.value); resetReading(); }} />
            <span>Hz</span>
            {a4 !== "440" && (
              <Button type="button" size="xs" variant="ghost" className="h-6 px-1.5 text-[11px] text-primary"
                onClick={() => { setA4("440"); resetReading(); }}>440</Button>
            )}
          </label>
          <label className="flex items-center gap-2 text-muted-foreground">输入
            <NativeSelect value={deviceId} disabled={status === "starting"} onChange={(event) => {
              const nextId = event.target.value;
              setDeviceId(nextId);
              if (status === "listening") void start(nextId);
            }}>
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
            {!compactAndroid && <p className="mt-0.5 text-xs text-muted-foreground">选择调弦方式，自动识弦或点击单弦锁定并试听基准音。</p>}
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
          <svg viewBox="0 0 260 142" className="tuner-arc w-full max-w-[300px]" aria-hidden="true">
            <path d="M 52.8 63.7 A 98 98 0 0 1 207.2 63.7" fill="none" stroke="var(--border)" strokeWidth="10" strokeLinecap="round" />
            <path d="M 121.1 26.4 A 98 98 0 0 1 138.9 26.4" fill="none" stroke="var(--brand)" strokeWidth="10" strokeLinecap="round" opacity={tuned ? "1" : "0.7"} />
            {GAUGE_TICKS.map((tick) => {
              const deg = (tick / 50) * MAX_NEEDLE_DEG;
              const rad = ((deg - 90) * Math.PI) / 180;
              const major = tick === 0 || Math.abs(tick) === 50 || Math.abs(tick) === 15;
              const inner = major ? 81 : 85;
              const outer = 91;
              return (
                <line key={tick}
                  x1={130 + Math.cos(rad) * inner} y1={124 + Math.sin(rad) * inner}
                  x2={130 + Math.cos(rad) * outer} y2={124 + Math.sin(rad) * outer}
                  stroke={tick === 0 ? "var(--brand)" : "var(--muted)"}
                  strokeWidth={tick === 0 ? 2.2 : major ? 1.4 : 1}
                  opacity={tick === 0 ? 0.95 : 0.55}
                  strokeLinecap="round" />
              );
            })}
            <text x="34" y="76" fontSize="11" fill="var(--muted)" fontWeight="600">-50</text>
            <text x="126" y="15" fontSize="11" fill="var(--brand)" fontWeight="700">0</text>
            <text x="208" y="76" fontSize="11" fill="var(--muted)" fontWeight="600">+50</text>
            <g ref={needleRef} transform="rotate(0 130 124)">
              <line x1="130" y1="124" x2="130" y2="33" stroke={needleColor} strokeWidth="3.2" strokeLinecap="round" />
              <circle cx="130" cy="124" r="6" fill={needleColor} />
            </g>
          </svg>
          <div className="mt-1 flex flex-wrap items-baseline justify-center gap-2">
            {reading?.string !== null && reading !== null && (
              <span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
                {6 - reading.string}弦
              </span>
            )}
            <span className={`text-3xl font-bold tabular-nums ${
              !reading ? "text-foreground" : tuned ? "text-primary" : close ? "text-amber-600 dark:text-amber-400" : "text-destructive"
            }`}>
              {reading ? noteName(reading.midi) : "— —"}
            </span>
            {farOffNote && reading && (
              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">
                实际听到 {noteName(reading.detectedMidi)}
              </span>
            )}
          </div>
          <div className={`mt-1 text-xs font-medium ${
            tuned ? "text-primary" : close ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
          }`}>
            {status === "listening" ? guidance : status === "starting" ? "正在启动麦克风..." : compactAndroid ? "开启麦克风后拨弦" : "点击左下角「开启麦克风」，或点击下方琴弦听基准音"}
          </div>
          <div className="mt-0.5 min-h-[16px] text-[11px] tabular-nums text-muted-foreground">
            {reading
              ? `${reading.frequency.toFixed(1)} Hz · ${cents > 0 ? "+" : ""}${cents.toFixed(1)} 音分`
              : status === "listening" ? `A4 = ${calibration} Hz` : "\u00A0"}
          </div>
          {status === "listening" && (
            <div className="mt-2 flex w-full max-w-[220px] items-center gap-2" aria-hidden="true">
              <span className="text-[10px] text-muted-foreground">收音</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                <div ref={levelBarRef} className="h-full rounded-full bg-primary/75" style={{ width: "0%" }} />
              </div>
            </div>
          )}
        </div>

        {/* 6-String Clickable Cards */}
        {strings && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span>
                  {compactAndroid ? "点弦锁定／再点解锁" : "点击卡片锁定并听基准音，再点取消锁定"} · 已调准 <strong className="text-primary">{tunedStrings.length}/{strings.length}</strong>
                </span>
                {allTuned && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
                    <Check className="size-3" aria-hidden="true" />全部调准
                  </span>
                )}
              </span>
              <div className="flex items-center gap-1">
                {locked !== null && validCalibration && (
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs text-muted-foreground"
                    onClick={() => void playReference(strings[locked])}>
                    <Volume2 className="size-3" />重播基准音
                  </Button>
                )}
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
                      const nextLocked = locked === index ? null : index;
                      setLocked(nextLocked);
                      resetReading();
                      if (nextLocked !== null && validCalibration) void playReference(midi);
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
