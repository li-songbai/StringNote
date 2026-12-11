import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  diatonicChords, groovePlaybackSteps, groovePresets, grooveScore, progressionTemplates, resolveTemplate,
  type ProgressionStep, type Shape,
} from "@/theory-groove";
import { midiFrequency } from "@/tunings";
import type { Score } from "@/score";
import type { Message } from "@/session";

type Running = { audio: AudioContext; interval?: number };
const categories = [...new Set(groovePresets.map((preset) => preset.category))];

export function TheoryGroove({ root, minor, tuning, onShape, save, message }: {
  root: number;
  minor: boolean;
  tuning: number[];
  onShape: (shape: Shape | null) => void;
  save: (score: Score) => void;
  message: Message;
}) {
  const [templateId, setTemplateId] = useState(progressionTemplates[0].id);
  const [steps, setSteps] = useState<ProgressionStep[]>(() => resolveTemplate(progressionTemplates[0], root));
  const [sevenths, setSevenths] = useState(false);
  const [grooveId, setGrooveId] = useState(groovePresets[0].id);
  const preset = groovePresets.find((item) => item.id === grooveId) ?? groovePresets[0];
  const [bpm, setBpm] = useState(preset.bpm);
  const [loop, setLoop] = useState(true);
  const [shapes, setShapes] = useState<Record<string, Shape>>({});
  const [running, setRunning] = useState(false);
  const [activeBar, setActiveBar] = useState(-1);
  const player = useRef<Running | null>(null);
  const diatonic = useMemo(() => diatonicChords(root, minor), [root, minor]);
  const validBpm = Number.isInteger(bpm) && bpm >= 40 && bpm <= 220;

  useEffect(() => {
    const template = progressionTemplates.find((item) => item.id === templateId) ?? progressionTemplates[0];
    setSteps(resolveTemplate(template, root));
  }, [root, templateId]);

  useEffect(() => {
    let active = true;
    const unique = [...new Set(steps.map((step) => step.chord))];
    void Promise.all(unique.map(async (chord) => {
      try {
        const candidates = await invoke<Shape[]>("theory_chord_shapes", { name: chord, tuning });
        return [chord, candidates[0]] as const;
      } catch {
        return [chord, undefined] as const;
      }
    })).then((entries) => {
      if (!active) return;
      const next: Record<string, Shape> = {};
      for (const [chord, shape] of entries) if (shape) next[chord] = shape;
      setShapes(next);
    });
    return () => { active = false; };
  }, [steps, tuning]);

  function stop() {
    const active = player.current;
    player.current = null;
    if (active) {
      window.clearInterval(active.interval);
      void active.audio.close().catch(() => {});
    }
    setRunning(false);
    setActiveBar(-1);
    onShape(null);
  }

  useEffect(() => () => {
    const active = player.current;
    player.current = null;
    if (active) {
      window.clearInterval(active.interval);
      void active.audio.close().catch(() => {});
    }
    onShape(null);
  }, [onShape]);

  async function start() {
    if (!validBpm || !steps.length) return;
    stop();
    let active: Running | undefined;
    try {
      const audio = new AudioContext();
      active = { audio };
      player.current = active;
      setRunning(true);
      await audio.resume();
      if (player.current !== active) return;

      const events = groovePlaybackSteps(preset, steps, shapes, tuning, bpm);
      const stepSec = preset.timeSignature === "6/8"
        ? 60 / bpm / 2
        : (60 / bpm) * (preset.timeSignature === "3/4" ? 3 : 4) / preset.columnsPerBar;
      const totalCols = steps.length * preset.columnsPerBar;
      const byCol = new Map<number, typeof events>();
      for (const item of events) {
        const key = item.barIndex * preset.columnsPerBar + item.column;
        const list = byCol.get(key) ?? [];
        list.push(item);
        byCol.set(key, list);
      }

      const origin = audio.currentTime + 0.05;
      let scheduled = 0;

      const playNote = (midi: number, time: number, volume: number, length: number) => {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(midiFrequency(midi, 440), time);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(volume, time + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.001, time + Math.max(0.06, length));
        osc.connect(gain).connect(audio.destination);
        osc.start(time);
        osc.stop(time + Math.max(0.07, length + 0.01));
      };

      const playSlap = (time: number, accent?: boolean) => {
        const buffer = audio.createBuffer(1, Math.floor(audio.sampleRate * 0.045), audio.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (data.length * 0.25));
        const source = audio.createBufferSource();
        source.buffer = buffer;
        const filter = audio.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 1100;
        const gain = audio.createGain();
        gain.gain.value = accent ? 0.18 : 0.11;
        source.connect(filter).connect(gain).connect(audio.destination);
        source.start(time);
      };

      active.interval = window.setInterval(() => {
        const elapsed = Math.floor((audio.currentTime - origin) / stepSec);
        if (!loop && elapsed >= totalCols) { stop(); return; }
        if (elapsed >= 0) {
          const bar = Math.floor((elapsed % totalCols) / preset.columnsPerBar);
          setActiveBar(bar);
          const chord = steps[bar]?.chord;
          onShape(chord ? shapes[chord] ?? null : null);
        }
        scheduled = Math.max(scheduled, elapsed + 1);
        while (origin + scheduled * stepSec <= audio.currentTime + 0.14 && (loop || scheduled < totalCols)) {
          const time = origin + scheduled * stepSec;
          const colEvents = byCol.get(scheduled % totalCols);
          if (colEvents) {
            for (const item of colEvents) {
              if (item.percussive) {
                playSlap(time, item.accent);
              } else {
                const vol = (item.accent ? 0.13 : 0.09) / Math.max(1, Math.sqrt(item.midi.length));
                item.midi.forEach((midi, idx) => playNote(midi, time + idx * item.stagger, vol, item.durationSec));
              }
            }
          }
          scheduled++;
        }
      }, 25);
    } catch (error) {
      if (active && player.current !== active) return;
      stop();
      message(`律动试听失败：${String(error)}`, true);
    }
  }

  return <section className="theory-drill" aria-label="和弦进行与伴奏律动">
    <div className="theory-controls">
      <label>经典进行 <NativeSelect value={templateId} disabled={running} onChange={(event) => setTemplateId(event.target.value)}>
        {progressionTemplates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </NativeSelect></label>
      <label>右手律动 <NativeSelect value={grooveId} disabled={running} onChange={(event) => {
        const next = groovePresets.find((item) => item.id === event.target.value);
        if (next) { setGrooveId(next.id); setBpm(next.bpm); }
      }}>
        {categories.map((category) => <optgroup key={category} label={category}>
          {groovePresets.filter((item) => item.category === category).map((item) =>
            <option key={item.id} value={item.id}>{item.name}</option>)}
        </optgroup>)}
      </NativeSelect></label>
      <label>BPM<Input type="number" min={40} max={220} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
        onChange={(event) => setBpm(event.target.valueAsNumber)} /></label>
      <label><Input type="checkbox" checked={loop} disabled={running} onChange={(event) => setLoop(event.target.checked)} />循环</label>
      <Button type="button" disabled={!running && (!validBpm || !steps.length)} onClick={() => running ? stop() : void start()}>
        {running ? "停止律动" : "试听律动"}
      </Button>
      <Button type="button" variant="outline" disabled={!validBpm || !steps.length}
        onClick={() => save(grooveScore(preset, steps, shapes, root, tuning, bpm))}>生成律动六线谱</Button>
    </div>
    <div className="theory-controls">
      <Button type="button" variant="outline" aria-pressed={sevenths} onClick={() => setSevenths(!sevenths)}>
        {sevenths ? "顺阶七和弦" : "顺阶三和弦"}
      </Button>
      {diatonic.map((item) => {
        const chord = sevenths ? item.seventh : item.triad;
        return <Button key={item.degree} type="button" variant="outline" disabled={running || steps.length >= 16}
          onClick={() => setSteps((prev) => [...prev, { chord, roman: item.roman, beats: 4 }])}>
          {item.roman} · {chord}
        </Button>;
      })}
      <Button type="button" variant="ghost" disabled={running || !steps.length} onClick={() => setSteps([])}>清空</Button>
    </div>
    <div className="theory-controls">
      {steps.map((step, index) => <Button key={`${step.chord}-${index}`} type="button"
        variant={activeBar === index ? "default" : "outline"}
        disabled={running}
        title="点击移除该小节和弦"
        onClick={() => setSteps((prev) => prev.filter((_, i) => i !== index))}>
        {index + 1}. {step.chord} ({step.roman}) ×
      </Button>)}
    </div>
    <p>{preset.timeSignature} · {preset.formula} — {preset.tip}</p>
  </section>;
}
