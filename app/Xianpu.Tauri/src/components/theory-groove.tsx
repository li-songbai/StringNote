import { webAudioOutput } from "@/web-audio-output";
import { androidWebAudioMayStart, subscribeAndroidWebAudioPause } from "@/platform/android";
import { useForegroundWebPreviews } from "@/platform/web-audio-previews";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Target, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { Input } from "@/components/ui/input";
import {
  diatonicChords, groovePlaybackSteps, groovePresets, grooveScore, progressionTemplates, progressionVoicing, resolveTemplate,
  type GrooveCategory, type ProgressionStep, type Shape,
} from "@/theory-groove";
import { getJamTargetPitchClasses, type JamTargetPitchClasses } from "@/theory-coaches";
import { GrooveCoaches, JamTargetPanel, type GrooveCoachTab } from "@/components/groove-coaches";
import { loadGuitarSamples, playGuitarSample } from "@/guitar-sample-bank";
import type { ScaleId } from "@/theory";
import type { Score } from "@/score";
import { readPracticeGain, usePracticeVolumes, volumePercentToGain, type GuitarTone, type Message } from "@/session";
import type { TabSection } from "@/tab";

type Running = { audio: AudioContext; output?: GainNode; interval?: number };
const categoryFilters: (GrooveCategory | "全部")[] = ["全部", "分解指弹", "扫弦律动", "R&B与切分"];

export function TheoryGroove({ root, minor, scaleId = "major", tuning, tone = "steel", onShape, onJamTarget, onInspectChord, save, message, initialSteps, initialBpm, insert, canInsertInterlude, active = true, addedChord, importedChords }: {
  root: number;
  minor: boolean;
  scaleId?: ScaleId;
  tuning: number[];
  tone?: GuitarTone;
  onShape: (shape: Shape | null) => void;
  onJamTarget?: (target: JamTargetPitchClasses | null) => void;
  onInspectChord?: (chord: string) => void;
  save: (score: Score) => void;
  message: Message;
  initialSteps?: ProgressionStep[];
  initialBpm?: number;
  insert?: (section: TabSection, placement: "intro" | "interlude" | "outro") => Promise<void>;
  canInsertInterlude?: boolean;
  active?: boolean;
  addedChord?: { id: number; step: ProgressionStep };
  importedChords?: { id: number; steps: ProgressionStep[] };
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
  const [selectedBar, setSelectedBar] = useState(0);
  const [coachTab, setCoachTab] = useState<GrooveCoachTab>("none");
  const [jamMode, setJamMode] = useState(false);
  const player = useRef<Running | null>(null);
  const previews = useForegroundWebPreviews();
  const addedId = useRef(0);
  const importedId = useRef(0);
  const diatonic = useMemo(() => diatonicChords(root, minor), [root, minor]);
  const validBpm = Number.isInteger(bpm) && bpm >= 40 && bpm <= 220;
  const focusedBar = activeBar >= 0 ? activeBar : Math.min(selectedBar, Math.max(0, steps.length - 1));
  const focusedChord = steps[focusedBar]?.chord ?? "";

  useEffect(() => {
    if (!importedChords || importedChords.id === importedId.current || !importedChords.steps.length) return;
    importedId.current = importedChords.id;
    setTemplateId("");
    setSteps(importedChords.steps.slice(0, 8));
    setSelectedBar(0);
  }, [importedChords]);

  useEffect(() => {
    if (!onJamTarget) return;
    if (!jamMode || !active || !focusedChord) {
      onJamTarget(null);
      return;
    }
    onJamTarget(getJamTargetPitchClasses(focusedChord, root, scaleId));
  }, [jamMode, active, focusedChord, root, scaleId, onJamTarget]);

  useEffect(() => () => { onJamTarget?.(null); }, [onJamTarget]);

  function previewChordSequence(chords: string[]) {
    void (async () => {
      let audio: AudioContext | null = null;
      try {
        audio = previews.open();
        if (!audio) return;
        await audio.resume();
        const chordMidis: number[][] = [];
        for (const name of chords) {
          let shape = shapes[name];
          if (!shape) {
            try {
              const found = await invoke<Shape[]>("theory_chord_shapes", { name, tuning });
              shape = found[0];
            } catch { /* fallback below */ }
          }
          chordMidis.push(
            shape
              ? shape.flatMap((fret, idx) => fret === null ? [] : [tuning[idx] + fret])
              : [60, 64, 67],
          );
        }
        if (!previews.active(audio)) return;
        const samples = await loadGuitarSamples(audio, chordMidis.flat(), tone);
        if (!previews.active(audio)) return;
        const currentAudio = audio;
        const output = webAudioOutput(audio);
        const auditionGain = readPracticeGain("audition");
        let offset = 0.04;
        for (const midis of chordMidis) {
          const vol = (0.78 / Math.max(1, Math.sqrt(midis.length))) * auditionGain;
          midis.forEach((midi, idx) => {
            playGuitarSample(currentAudio, output, samples.get(midi), midi, currentAudio.currentTime + offset + idx * 0.024, vol, 0.78);
          });
          offset += 0.8;
        }
        previews.closeAfter(audio, Math.ceil((offset + 0.5) * 1000));
      } catch (err) {
        if (audio && !previews.active(audio)) return;
        if (audio) previews.close(audio);
        message(String(err), true);
      }
    })();
  }

  function playSinglePitchClass(pc: number) {
    void (async () => {
      let audio: AudioContext | null = null;
      try {
        audio = previews.open();
        if (!audio) return;
        await audio.resume();
        if (!previews.active(audio)) return;
        const midi = 60 + ((pc % 12) + 12) % 12;
        const samples = await loadGuitarSamples(audio, [midi], tone);
        if (!previews.active(audio)) return;
        playGuitarSample(audio, webAudioOutput(audio), samples.get(midi), midi, audio.currentTime + 0.02, 0.82 * readPracticeGain("audition"), 0.72);
        previews.closeAfter(audio, 900);
      } catch { if (audio) previews.close(audio); }
    })();
  }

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
  useEffect(() => subscribeAndroidWebAudioPause(() => suspend()), []);
  useEffect(() => { if (!active && player.current) suspend(); }, [active]);
  useEffect(() => {
    if (!addedChord || addedChord.id <= addedId.current) return;
    addedId.current = addedChord.id;
    setTemplateId("");
    setSteps((previous) => [...previous, addedChord.step]);
  }, [addedChord]);

  const auditionVolume = usePracticeVolumes((value) => value.audition);
  useEffect(() => {
    const active = player.current;
    if (!active?.output) return;
    active.output.gain.setTargetAtTime(volumePercentToGain(auditionVolume), active.audio.currentTime, 0.008);
  }, [auditionVolume]);

  async function start() {
    if (!validBpm || !steps.length || !androidWebAudioMayStart()) return;
    stop();
    let active: Running | undefined;
    try {
      const audio = new AudioContext();
      active = { audio };
      player.current = active;
      setRunning(true);
      await audio.resume();
      if (player.current !== active) return;
      if (!androidWebAudioMayStart()) { stop(); return; }

      const events = groovePlaybackSteps(preset, steps, shapes, tuning, bpm);
      const sampleMap = await loadGuitarSamples(audio, events.flatMap((item) => item.midi), tone);
      if (player.current !== active) return;
      if (!androidWebAudioMayStart()) { stop(); return; }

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

      const output = audio.createGain();
      output.gain.value = readPracticeGain("audition");
      output.connect(webAudioOutput(audio));
      active.output = output;
      const origin = audio.currentTime + 0.05;
      let scheduled = 0;

      const playNote = (midi: number, time: number, volume: number, length: number) => {
        playGuitarSample(audio, output, sampleMap.get(midi), midi, time, volume, length);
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
        source.connect(filter).connect(gain).connect(output);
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
                const vol = (item.accent ? 0.84 : 0.62) / Math.max(1, Math.sqrt(item.midi.length));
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
          className="rounded-full bg-foreground px-5 text-background hover:bg-foreground/90"
          onClick={() => running ? stop() : void start()}>
          {running ? "■ 停止播放" : "▶ 播放进行"}
        </Button>
        <Toggle type="button" size="sm" variant="outline" className="studio-loop-toggle"
          pressed={loop} disabled={running} onPressedChange={setLoop}>↻ 循环</Toggle>
        <div className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5">
          <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm <= 40}
            onClick={() => setBpm((v) => Math.max(40, v - 4))}>-</Button>
          <Input type="number" min={40} max={220} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
            className="h-6 w-12 border-0 bg-transparent p-0 text-center text-xs font-semibold shadow-none"
            onChange={(event) => setBpm(event.target.valueAsNumber)} />
          <span className="text-[11px] text-muted-foreground">BPM</span>
          <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm >= 220}
            onClick={() => setBpm((v) => Math.min(220, v + 4))}>+</Button>
        </div>
        <Button type="button" size="sm" variant="outline" className="ml-auto rounded-full border-[var(--tint-border)] bg-accent px-3.5 text-xs font-semibold text-accent-foreground"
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
        <span className="text-[11px] font-medium text-muted-foreground">经典套路：</span>
        {progressionTemplates.map((tpl) => {
          const active = tpl.id === templateId;
          return (
            <button key={tpl.id} type="button" disabled={running} onClick={() => setTemplateId(tpl.id)}
              className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs transition ${
                active
                  ? "border-primary bg-accent font-semibold text-accent-foreground"
                  : "border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}>
              {tpl.name.split(" (")[0]}
            </button>
          );
        })}
      </div>

      {/* Quick Diatonic Chord Add Strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-muted-foreground">快拼本调和弦：</span>
        <button type="button" onClick={() => setSevenths((v) => !v)}
          className="cursor-pointer rounded-full border border-border bg-secondary px-2.5 py-0.5 text-[11px] font-semibold text-foreground">
          {sevenths ? "七和弦" : "三和弦"}
        </button>
        {diatonic.map((item) => {
          const chord = sevenths ? item.seventh : item.triad;
          return (
            <button key={item.degree} type="button" disabled={running || steps.length >= 16}
              onClick={() => setSteps((prev) => [...prev, { chord, roman: item.roman, beats: 4 }])}
              className="cursor-pointer rounded-full border border-border bg-card px-2.5 py-0.5 text-xs text-foreground/85 hover:border-[var(--tint-border)] hover:bg-accent hover:text-accent-foreground">
              + {item.roman} {chord}
            </button>
          );
        })}
        <Button type="button" size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs text-muted-foreground"
          disabled={running || !steps.length} onClick={() => setSteps([])}>清空</Button>
      </div>

      {/* Coach Bar: Reharmonization / Voice Leading / Smooth-Rich / 4-Color Jam Targeting */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-muted-foreground">高阶教练：</span>
        <Button type="button" size="xs" variant={coachTab === "reharm" ? "default" : "outline"}
          disabled={running || !steps.length}
          onClick={() => setCoachTab((t) => t === "reharm" ? "none" : "reharm")}>离调编配</Button>
        <Button type="button" size="xs" variant={coachTab === "voicelead" ? "default" : "outline"}
          disabled={running || !steps.length}
          onClick={() => setCoachTab((t) => t === "voicelead" ? "none" : "voicelead")}>同把位连接</Button>
        <Button type="button" size="xs" variant={coachTab === "upgrade" ? "default" : "outline"}
          disabled={running || steps.length < 2}
          onClick={() => setCoachTab((t) => t === "upgrade" ? "none" : "upgrade")}>更顺滑 / 更丰富</Button>
        <Toggle type="button" size="sm" variant="outline" className="h-7 gap-1 px-2.5 text-xs"
          pressed={jamMode} disabled={!steps.length} onPressedChange={setJamMode}>
          <Target className="size-3.5" aria-hidden="true" />四色靶向音
        </Toggle>
        {onInspectChord && focusedChord && (
          <Button type="button" size="xs" variant="ghost" className="ml-auto text-[var(--brand-ink)]"
            title={`在和弦解剖台查看 ${focusedChord} 的全指板把位、三弦组与壳和弦`}
            onClick={() => onInspectChord(focusedChord)}>
            解剖 {focusedChord} 指法 →
          </Button>
        )}
      </div>

      {/* Visual Chord Measure Cards (14-theory-progression-groove.png) */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {steps.map((step, index) => {
          const playing = activeBar === index;
          const selected = selectedBar === index;
          return (
            <div key={`${step.chord}-${index}`}
              className={`relative rounded-xl border transition ${
                playing
                  ? "border-primary bg-accent shadow-xs"
                  : selected && (coachTab !== "none" || jamMode)
                    ? "border-primary/60 bg-accent/40"
                    : "border-border bg-card hover:border-primary/40"
              }`}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setSelectedBar(index);
                  const shape = progressionVoicing(step, shapes, tuning);
                  if (shape) onShape(shape);
                }}
                className="flex w-full cursor-pointer flex-col justify-between rounded-xl p-3 pr-8 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span className="font-mono font-semibold">{step.roman}</span>
                </div>
                <div className={`my-1.5 text-lg font-bold ${playing ? "text-accent-foreground" : "text-foreground"}`}>
                  {step.chord}
                  {step.voicing && progressionVoicing(step, {}, tuning) && (
                    <span className="ml-1 align-middle text-[10px] font-medium text-[var(--brand-ink)]">已选把位</span>
                  )}
                </div>
                <div className="flex items-center justify-between">
                  <span className="tracking-widest text-muted-foreground/50" aria-hidden="true">••••</span>
                  <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">{step.beats}拍</span>
                </div>
              </button>
              <button
                type="button"
                disabled={running}
                aria-label={`移除第 ${index + 1} 小节 ${step.chord}`}
                title="移除该小节"
                onClick={() => setSteps((prev) => prev.filter((_, i) => i !== index))}
                className="absolute right-1.5 top-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      {coachTab !== "none" && (
        <GrooveCoaches
          tab={coachTab}
          steps={steps}
          selectedBar={selectedBar}
          onSelectBar={setSelectedBar}
          root={root}
          minor={minor}
          tuning={tuning}
          onApplySteps={(next, label) => {
            setTemplateId("");
            setSteps(next);
            message(label);
          }}
          onPreviewShape={onShape}
          onPlayChords={previewChordSequence}
          onClose={() => setCoachTab("none")}
        />
      )}

      {jamMode && focusedChord && (
        <JamTargetPanel
          activeChord={focusedChord}
          root={root}
          scaleId={scaleId}
          onPlayPitchClass={playSinglePitchClass}
        />
      )}

      {/* 16 Groove Pattern Workshop */}
      <div className="space-y-2.5 rounded-xl border border-border bg-secondary/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-xs text-[var(--brand-ink)]">右手伴奏律动工坊 · 16 套织体</strong>
          <div className="flex flex-wrap gap-1">
            {categoryFilters.map((cat) => (
              <button key={cat} type="button" onClick={() => setCatFilter(cat)}
                className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                  catFilter === cat
                    ? "border-primary bg-accent font-semibold text-accent-foreground"
                    : "border-border bg-card text-muted-foreground hover:text-foreground"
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
                    ? "border-primary bg-primary font-semibold text-primary-foreground"
                    : "border-border bg-card text-foreground/85 hover:bg-secondary"
                }`}>
                {item.name}
              </button>
            );
          })}
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          <strong className="text-foreground">{preset.timeSignature} · {preset.formula}</strong> — {preset.tip}
        </p>
      </div>
    </section>
  );
}
