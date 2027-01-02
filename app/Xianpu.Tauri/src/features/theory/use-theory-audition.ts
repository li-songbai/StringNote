import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTheoryTaskGate } from "@/services/theory-session";
import { readPracticeGain, toneCategoryForKey, type GuitarTone, type Message } from "@/session";
import { midiFrequency } from "@/tunings";
import { webAudioOutput } from "@/web-audio-output";

export type AuditionPoint = { string: number; fret: number };

export interface TheoryAuditionPorts {
  invokeNativeAudition: (midis: number[], intervalMs: number, tone: GuitarTone) => Promise<void>;
  stopNativeAudition: () => Promise<void>;
  createAudioContext?: () => AudioContext;
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
  onAnimated: (point: AuditionPoint | undefined) => void;
  onError: (msg: string) => void;
}

/**
 * Pure audition coordinator (zero React) ensuring cancelling audition clears
 * every scheduled highlight timer, stops native audition, closes Web Audio,
 * and drops late async completions cleanly.
 */
export function createTheoryAuditionController(ports: TheoryAuditionPorts) {
  let runId = 0;
  let timers: number[] = [];
  let audio: AudioContext | null = null;
  const setTimer = ports.setTimeoutFn ?? ((fn, ms) => window.setTimeout(fn, ms));
  const clearTimer = ports.clearTimeoutFn ?? ((id) => window.clearTimeout(id));

  function cancel() {
    runId += 1;
    for (const timer of timers) clearTimer(timer);
    timers = [];
    ports.onAnimated(undefined);
    void ports.stopNativeAudition().catch(() => undefined);
    const context = audio;
    audio = null;
    if (context) void context.close().catch(() => {});
  }

  function scheduleVisuals(currentRun: number, midiLength: number, interval: number, points: AuditionPoint[]) {
    if (!points.length || runId !== currentRun) return;
    points.forEach((point, index) => {
      timers.push(setTimer(() => { if (runId === currentRun) ports.onAnimated(point); }, (0.015 + index * interval) * 1000));
    });
    timers.push(setTimer(() => { if (runId === currentRun) ports.onAnimated(undefined); }, (midiLength * interval + 0.18) * 1000));
  }

  async function play(midi: number[], options: { interval?: number; points?: AuditionPoint[]; muted: boolean; tone: GuitarTone }) {
    if (!midi.length || options.muted) return false;
    const currentRun = ++runId;
    const interval = options.interval ?? 0.23;
    const points = options.points ?? [];
    const clamped = midi.map((n) => Math.max(24, Math.min(108, Math.round(n))));
    try {
      await ports.invokeNativeAudition(clamped, Math.max(0, Math.round(interval * 1000)), options.tone);
      if (runId !== currentRun) return false;
      scheduleVisuals(currentRun, midi.length, interval, points);
      return true;
    } catch {
      if (runId !== currentRun) return false;
    }
    try {
      const context = audio ?? (ports.createAudioContext ? ports.createAudioContext() : new AudioContext());
      audio = context;
      await context.resume();
      if (audio !== context || runId !== currentRun) return false;
      scheduleVisuals(currentRun, midi.length, interval, points);
      const cat = toneCategoryForKey(options.tone);
      const wave: OscillatorType = cat === "nylon" ? "sine" : cat === "overdrive" ? "sawtooth" : "triangle";
      const auditionGain = readPracticeGain("audition");
      if (auditionGain <= 0) return true;
      midi.forEach((note, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const time = context.currentTime + 0.015 + index * interval;
        oscillator.type = wave;
        oscillator.frequency.value = midiFrequency(note, 440);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.002, (wave === "sawtooth" ? 0.085 : 0.15) * auditionGain), time + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32);
        oscillator.connect(gain).connect(webAudioOutput(context));
        oscillator.start(time);
        oscillator.stop(time + 0.33);
      });
      return true;
    } catch (error) {
      ports.onError(`指板试听失败：${String(error)}`);
      return false;
    }
  }

  return { play, cancel, getPendingTimerCount: () => timers.length };
}

export function useTheoryAudition(muted: boolean, tone: GuitarTone, message: Message) {
  const [animated, setAnimated] = useState<AuditionPoint>();
  const messageRef = useRef(message);
  messageRef.current = message;
  const ctrlRef = useRef<ReturnType<typeof createTheoryAuditionController> | null>(null);
  if (!ctrlRef.current) {
    ctrlRef.current = createTheoryAuditionController({
      invokeNativeAudition: (midis, intervalMs, activeTone) => invoke("audition_theory_notes", { midis, intervalMs, tone: activeTone }),
      stopNativeAudition: () => invoke("stop_theory_audition"),
      onAnimated: setAnimated,
      onError: (msg) => messageRef.current(msg, true),
    });
  }
  const ctrl = ctrlRef.current;
  useEffect(() => () => ctrl.cancel(), [ctrl]);

  const cancelAudition = useCallback(() => ctrl.cancel(), [ctrl]);
  const audition = useCallback(
    (midi: number[], interval = 0.23, points: AuditionPoint[] = []) => ctrl.play(midi, { interval, points, muted, tone }),
    [ctrl, muted, tone],
  );
  return { animated, audition, cancelAudition };
}

export function useTheoryChordQueries(options: {
  requestedChord?: string;
  pinnedLessonShape?: (number | null)[];
  queryKey: string;
  tuning: number[];
  layer: string;
  picked: (number | null)[];
  message: Message;
}) {
  const { requestedChord, pinnedLessonShape, queryKey, tuning, layer, picked, message } = options;
  const [fetchedShapes, setShapes] = useState<(number | null)[][]>([]);
  const [shapeKey, setShapeKey] = useState("");
  const [shapeIndex, setShapeIndex] = useState(0);
  const [identified, setIdentified] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const pendingShape = useRef(0);
  const chordShapesGate = useMemo(() => createTheoryTaskGate(), []);
  const chordIdentifyGate = useMemo(() => createTheoryTaskGate(), []);

  useEffect(() => {
    if (!requestedChord || pinnedLessonShape) {
      chordShapesGate.invalidate(); setLoading(false); return;
    }
    setShapes([]); setShapeIndex(0); setLoading(true);
    const timer = window.setTimeout(() => {
      void chordShapesGate.run(() => invoke<(number | null)[][]>("theory_chord_shapes", { name: requestedChord, tuning }))
        .then((res) => {
          if (res.stale) return;
          if (res.ok) {
            setShapes(res.value); setShapeKey(queryKey);
            setShapeIndex(Math.min(pendingShape.current, Math.max(0, res.value.length - 1)));
            pendingShape.current = 0;
          } else {
            setShapes([]); setShapeKey(queryKey); message(String(res.error), true);
          }
          setLoading(false);
        });
    }, 140);
    return () => { chordShapesGate.invalidate(); window.clearTimeout(timer); };
  }, [requestedChord, pinnedLessonShape, queryKey, tuning, message, chordShapesGate]);

  useEffect(() => {
    if (layer !== "identify") { chordIdentifyGate.invalidate(); return; }
    setIdentified([]);
    const notes = picked.flatMap((fret, string) => fret === null ? [] : [tuning[string] + fret]);
    void chordIdentifyGate.run(() => invoke<string[]>("theory_identify_chord", { notes }))
      .then((res) => {
        if (res.stale) return;
        if (res.ok) setIdentified(res.value);
        else message(String(res.error), true);
      });
    return () => { chordIdentifyGate.invalidate(); };
  }, [layer, picked, tuning, message, chordIdentifyGate]);

  return {
    shapes: shapeKey === queryKey ? fetchedShapes : [],
    shapeKey, shapeIndex, setShapeIndex, pendingShape, identified, loading,
  };
}
