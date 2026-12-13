import { webAudioOutput } from "@/web-audio-output";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { Input } from "@/components/ui/input";
import {
  diatonicChords, groovePlaybackSteps, groovePresets, grooveScore, progressionTemplates, progressionVoicing, resolveTemplate,
  type GrooveCategory, type ProgressionStep, type Shape,
} from "@/theory-groove";
import { midiFrequency } from "@/tunings";
import type { Score } from "@/score";
import type { Message } from "@/session";
import type { TabSection } from "@/tab";

type Running = { audio: AudioContext; interval?: number };
const categoryFilters: (GrooveCategory | "全部")[] = ["全部", "分解指弹", "扫弦律动", "R&B与切分"];

export function TheoryGroove({ root, minor, tuning, onShape, save, message, initialSteps, initialBpm, insert, canInsertInterlude, active = true, addedChord }: {
  root: number;
  minor: boolean;
  tuning: number[];
  onShape: (shape: Shape | null) => void;
  save: (score: Score) => void;
  message: Message;
  initialSteps?: ProgressionStep[];
  initialBpm?: number;
  insert?: (section: TabSection, placement: "intro" | "interlude" | "outro") => Promise<void>;
  canInsertInterlude?: boolean;
  active?: boolean;
  addedChord?: { id: number; step: ProgressionStep };
}) {
  const [templateId, setTemplateId] = useState(initialSteps ? "" : progressionTemplates[0].id);
  const [steps, setSteps] = useState<ProgressionStep[]>(() => initialSteps ?? resolveTemplate(progressionTemplates[0], root));
  const [sevenths, setSevenths] = useState(false);
  const [catFilter, setCatFilter] = useState<GrooveCategory | "全部">("全部");
  const [grooveId, setGrooveId] = useState(groovePresets[0].id);
  const preset = groovePresets.find((item) => item.id === grooveId) ?? groovePresets[0];
  const [bpm, setBpm] = useState(initialBpm ?? preset.bpm);
  const [inserting, setInserting] = useState(false);
  const [loop, setLoop] = useState(true);
  const [shapes, setShapes] = useState<Record<string, Shape>>({});
  const [running, setRunning] = useState(false);
  const [activeBar, setActiveBar] = useState(-1);
  const player = useRef<Running | null>(null);
  const addedId = useRef(0);
  const diatonic = useMemo(() => diatonicChords(root, minor), [root, minor]);
  const validBpm = Number.isInteger(bpm) && bpm >= 40 && bpm <= 220;

  useEffect(() => {
    const template = progressionTemplates.find((item) => item.id === templateId);
    if (template) setSteps(resolveTemplate(template, root));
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

  const suspend = useEffectEvent(stop);
  useEffect(() => { if (!active && player.current) suspend(); }, [active]);
  useEffect(() => {
    if (!addedChord || addedChord.id <= addedId.current) return;
    addedId.current = addedChord.id;
    setTemplateId("");
    setSteps((previous) => [...previous, addedChord.step]);
  }, [addedChord]);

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
        osc.connect(gain).connect(webAudioOutput(audio));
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
        source.connect(filter).connect(gain).connect(webAudioOutput(audio));
        source.start(time);
      };

      active.interval = window.setInterval(() => {
        const elapsed = Math.floor((audio.currentTime - origin) / stepSec);
        if (!loop && elapsed >= totalCols) { stop(); return; }
        if (elapsed >= 0) {
          const bar = Math.floor((elapsed % totalCols) / preset.columnsPerBar);
          setActiveBar(bar);
          const step = steps[bar];
          onShape(step ? progressionVoicing(step, shapes, tuning) ?? null : null);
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

  const visibleGrooves = catFilter === "全部" ? groovePresets : groovePresets.filter((item) => item.category === catFilter);

  return (
    <section className="grid gap-3.5" aria-label="和弦进行与伴奏律动">
      <div className="studio-mini-transport" aria-label="律动试听控制">
        <Button type="button" disabled={!running && (!validBpm || !steps.length)}
          className="rounded-full bg-zinc-900 px-5 text-white hover:bg-zinc-800"
          onClick={() => running ? stop() : void start()}>
          {running ? "■ 停止播放" : "▶ 播放进行"}
        </Button>
        <Toggle type="button" size="sm" variant="outline" className="studio-loop-toggle"
          pressed={loop} disabled={running} onPressedChange={setLoop}>↻ 循环</Toggle>
        <div className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5">
          <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm <= 40}
            onClick={() => setBpm((v) => Math.max(40, v - 4))}>-</Button>
          <Input type="number" min={40} max={220} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
            className="h-6 w-12 border-0 bg-transparent p-0 text-center text-xs font-semibold shadow-none"
            onChange={(event) => setBpm(event.target.valueAsNumber)} />
          <span className="text-[11px] text-zinc-400">BPM</span>
          <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm >= 220}
            onClick={() => setBpm((v) => Math.min(220, v + 4))}>+</Button>
        </div>
        <Button type="button" size="sm" variant="outline" className="ml-auto rounded-full border-[#C5E0CF] bg-[#EEF6F1] px-3.5 text-xs font-semibold text-[#236B46]"
          disabled={!validBpm || !steps.length}
          onClick={() => save(grooveScore(preset, steps, shapes, root, tuning, bpm))}>
          ↓ 生成律动六线谱写入曲库
        </Button>
      </div>
      {insert && <div className="flex flex-wrap gap-2">
        {([["intro", "前奏"], ["interlude", "间奏"], ["outro", "尾奏"]] as const).map(([placement, label]) =>
          <Button key={placement} type="button" size="sm" variant="outline"
            disabled={inserting || !validBpm || !steps.length || steps.some((step) => !progressionVoicing(step, shapes, tuning))
              || (placement === "interlude" && !canInsertInterlude)}
            onClick={async () => {
              setInserting(true);
              try {
                await insert(grooveScore(preset, steps, shapes, root, tuning, bpm).TabSections[0], placement);
              } finally {
                setInserting(false);
              }
            }}>插入{label}</Button>)}
      </div>}

      {/* Classic Templates Pill Strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-zinc-400">经典套路：</span>
        {progressionTemplates.map((tpl) => {
          const active = tpl.id === templateId;
          return (
            <button key={tpl.id} type="button" disabled={running} onClick={() => setTemplateId(tpl.id)}
              className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs transition ${
                active
                  ? "border-[#236B46] bg-[#EEF6F1] font-semibold text-[#236B46]"
                  : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
              }`}>
              {tpl.name.split(" (")[0]}
            </button>
          );
        })}
      </div>

      {/* Quick Diatonic Chord Add Strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-zinc-400">快拼本调和弦：</span>
        <button type="button" onClick={() => setSevenths((v) => !v)}
          className="cursor-pointer rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-700">
          {sevenths ? "七和弦" : "三和弦"}
        </button>
        {diatonic.map((item) => {
          const chord = sevenths ? item.seventh : item.triad;
          return (
            <button key={item.degree} type="button" disabled={running || steps.length >= 16}
              onClick={() => setSteps((prev) => [...prev, { chord, roman: item.roman, beats: 4 }])}
              className="cursor-pointer rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-xs text-zinc-700 hover:border-[#C5E0CF] hover:bg-[#EEF6F1]">
              + {item.roman} {chord}
            </button>
          );
        })}
        <Button type="button" size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs text-zinc-400"
          disabled={running || !steps.length} onClick={() => setSteps([])}>清空</Button>
      </div>

      {/* Visual Chord Measure Cards (14-theory-progression-groove.png) */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {steps.map((step, index) => {
          const playing = activeBar === index;
          return (
            <div key={`${step.chord}-${index}`}
              className={`relative flex flex-col justify-between rounded-xl border p-3 transition ${
                playing
                  ? "border-[#236B46] bg-[#EEF6F1] shadow-xs"
                  : "border-zinc-200 bg-white hover:border-zinc-300"
              }`}>
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span className="font-mono font-semibold">{step.roman}</span>
                <button type="button" disabled={running} title="移除该小节"
                  onClick={() => setSteps((prev) => prev.filter((_, i) => i !== index))}
                  className="cursor-pointer text-zinc-300 hover:text-zinc-600">×</button>
              </div>
              <div className={`my-1.5 text-lg font-bold ${playing ? "text-[#236B46]" : "text-zinc-900"}`}>{step.chord}{step.voicing && progressionVoicing(step, {}, tuning) && <span className="ml-1 align-middle text-[10px] font-medium text-[#236B46]">已选把位</span>}</div>
              <div className="flex items-center justify-between">
                <span className="tracking-widest text-zinc-300">••••</span>
                <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500">{step.beats}拍</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* 16 Groove Pattern Workshop */}
      <div className="space-y-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-xs text-[#236B46]">右手伴奏律动工坊 · 16 套织体</strong>
          <div className="flex flex-wrap gap-1">
            {categoryFilters.map((cat) => (
              <button key={cat} type="button" onClick={() => setCatFilter(cat)}
                className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                  catFilter === cat
                    ? "border-[#236B46] bg-[#EEF6F1] font-semibold text-[#236B46]"
                    : "border-zinc-200 bg-white text-zinc-500 hover:text-zinc-800"
                }`}>
                {cat === "全部" ? "全部 16 套" : cat}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {visibleGrooves.map((item) => {
            const active = item.id === preset.id;
            return (
              <button key={item.id} type="button" disabled={running}
                onClick={() => { setGrooveId(item.id); setBpm(item.bpm); }}
                className={`cursor-pointer rounded-full border px-3 py-1 text-xs transition ${
                  active
                    ? "border-[#236B46] bg-[#236B46] font-semibold text-white"
                    : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
                }`}>
                {item.name}
              </button>
            );
          })}
        </div>
        <p className="m-0 text-xs text-zinc-500">
          <strong className="text-zinc-700">{preset.timeSignature} · {preset.formula}</strong> — {preset.tip}
        </p>
      </div>
    </section>
  );
}
