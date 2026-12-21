import { webAudioOutput } from "@/web-audio-output";
import { androidWebAudioMayStart, subscribeAndroidWebAudioPause } from "@/platform/android";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Play, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  buildEarQuestion,
  buildLibraryClipQuestion,
  extractLibraryBlindClips,
  loadEarStats,
  matchesProgression,
  progressionChoices,
  recordEarAnswer,
  saveEarStats,
  type BassFilterMode,
  type EarDifficulty,
  type EarQuestion,
  type EarStage,
  type EarStatsState,
  type LibraryBlindClip,
} from "@/ear-trainer";
import { loadGuitarSamples, playGuitarSample } from "@/guitar-sample-bank";
import { midiFrequency } from "@/tunings";
import type { Score } from "@/score";
import { readPracticeGain, usePracticeVolumes, volumePercentToGain, type GuitarTone, type Message } from "@/session";
import type { ProgressionStep } from "@/theory-groove";

const stageOptions: { id: EarStage; label: string }[] = [
  { id: "key_find", label: "听音定调" },
  { id: "degree", label: "音级倾向" },
  { id: "interval", label: "音程盲听" },
  { id: "chord_color", label: "和弦色彩" },
  { id: "non_diatonic", label: "离调雷达" },
  { id: "progression", label: "进行盲扒" },
];

const diffOptions: { id: EarDifficulty; label: string }[] = [
  { id: "beginner", label: "入门" },
  { id: "intermediate", label: "进阶" },
  { id: "advanced", label: "大师" },
];

const bassOptions: { id: BassFilterMode; label: string }[] = [
  { id: "full", label: "全频" },
  { id: "bass_boost", label: "增强贝斯" },
  { id: "bass_only", label: "仅听低音" },
];

export function EarTrainer({
  root,
  minor,
  tone = "steel",
  message,
  warmupRequest = 0,
  fretPick,
  onExportToGroove,
}: {
  warmupRequest?: number;
  root: number;
  minor: boolean;
  tone?: GuitarTone;
  message: Message;
  fretPick?: { pc: number; seq: number };
  onExportToGroove?: (steps: ProgressionStep[], keyRoot: number, keyMinor: boolean) => void;
}) {
  const [difficulty, setDifficulty] = useState<EarDifficulty>("beginner");
  const [bassFilter, setBassFilter] = useState<BassFilterMode>("full");
  const [useLibraryClips, setUseLibraryClips] = useState(false);
  const [slotMode, setSlotMode] = useState(false);
  const [libraryClips, setLibraryClips] = useState<LibraryBlindClip[]>([]);
  const loadingClips = useLibraryClips && libraryClips.length === 0;
  const [question, setQuestion] = useState<EarQuestion>(() => buildEarQuestion("degree", root, minor, "beginner"));
  const stage = question.stage;
  const [warmup, setWarmup] = useState<{ index: number; right: number; done: boolean } | null>(null);
  const lastWarmupRequest = useRef(0);
  const lastFretSeq = useRef(fretPick?.seq ?? 0);
  const [picked, setPicked] = useState<string | null>(null);
  const [slotPicks, setSlotPicks] = useState<string[]>(["", "", "", ""]);
  const [activeSlot, setActiveSlot] = useState(0);
  const [stats, setStats] = useState<EarStatsState>(() => loadEarStats());
  const [droneOn, setDroneOn] = useState(false);
  const audioRef = useRef<AudioContext | null>(null);
  const droneRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const droneRequest = useRef(0);

  // Cancel both pending sample loads and already scheduled notes on question changes.
  const playback = useRef<{ output?: GainNode } | null>(null);
  const stopQuestionAudio = useCallback(() => {
    playback.current?.output?.disconnect();
    playback.current = null;
  }, []);

  const stopDrone = useCallback(() => {
    droneRequest.current++;
    const active = droneRef.current;
    droneRef.current = null;
    if (active) {
      try { active.osc.stop(); active.osc.disconnect(); active.gain.disconnect(); } catch { /* noop */ }
    }
    setDroneOn(false);
  }, []);

  useEffect(() => () => {
    stopQuestionAudio();
    stopDrone();
    const ctx = audioRef.current;
    audioRef.current = null;
    if (ctx) void ctx.close().catch(() => {});
  }, [stopDrone, stopQuestionAudio]);

  useEffect(() => subscribeAndroidWebAudioPause(() => {
    stopQuestionAudio();
    stopDrone();
  }), [stopDrone, stopQuestionAudio]);

  const ensureAudio = useCallback(async () => {
    const ctx = audioRef.current ?? new AudioContext();
    audioRef.current = ctx;
    await ctx.resume();
    return ctx;
  }, []);

  const playGroups = useCallback(async (groups: number[][], stepSec = 0.62) => {
    if (!androidWebAudioMayStart()) return;
    stopQuestionAudio();
    const request: { output?: GainNode } = {};
    playback.current = request;
    try {
      const ctx = await ensureAudio();
      if (playback.current !== request || !androidWebAudioMayStart()) return;
      const sampleMap = await loadGuitarSamples(ctx, groups.flat(), tone);
      if (playback.current !== request || !androidWebAudioMayStart()) return;
      request.output = ctx.createGain();
      request.output.gain.value = readPracticeGain("audition");
      request.output.connect(webAudioOutput(ctx));
      let destination: AudioNode = request.output;
      if (bassFilter === "bass_boost") {
        const shelf = ctx.createBiquadFilter();
        shelf.type = "lowshelf";
        shelf.frequency.value = 240;
        shelf.gain.value = 10;
        shelf.connect(destination);
        destination = shelf;
      } else if (bassFilter === "bass_only") {
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 280;
        lp.Q.value = 1.1;
        lp.connect(destination);
        destination = lp;
      }

      const baseStart = ctx.currentTime + 0.04;
      groups.forEach((rawNotes, groupIdx) => {
        const notes = bassFilter === "bass_only" && rawNotes.length > 1
          ? [Math.min(...rawNotes)]
          : rawNotes;
        const start = baseStart + groupIdx * stepSec;
        const vol = 0.78 / Math.max(1, Math.sqrt(notes.length));
        notes.forEach((midi, noteIdx) => {
          const t = start + noteIdx * 0.018;
          playGuitarSample(ctx, destination, sampleMap.get(midi), midi, t, vol, stepSec * 0.96);
        });
      });
    } catch (error) {
      if (playback.current !== request) return;
      stopQuestionAudio();
      message(`练耳音频播放失败：${String(error)}`, true);
    }
  }, [bassFilter, ensureAudio, message, stopQuestionAudio, tone]);

  const toggleDrone = useCallback(async () => {
    if (droneOn) { stopDrone(); return; }
    if (!androidWebAudioMayStart()) return;
    const request = ++droneRequest.current;
    try {
      const ctx = await ensureAudio();
      if (request !== droneRequest.current || !androidWebAudioMayStart()) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(midiFrequency(36 + root, 440), ctx.currentTime);
      gain.gain.setValueAtTime(0.055 * readPracticeGain("audition"), ctx.currentTime);
      osc.connect(gain).connect(webAudioOutput(ctx));
      osc.start();
      droneRef.current = { osc, gain };
      setDroneOn(true);
    } catch (error) {
      if (request === droneRequest.current) message(`持续音启动失败：${String(error)}`, true);
    }
  }, [droneOn, ensureAudio, message, root, stopDrone]);

  const auditionVolume = usePracticeVolumes((value) => value.audition);
  useEffect(() => {
    const gain = volumePercentToGain(auditionVolume);
    const activeOutput = playback.current?.output;
    if (activeOutput) {
      activeOutput.gain.setTargetAtTime(gain, activeOutput.context.currentTime, 0.008);
    }
    const activeDrone = droneRef.current?.gain;
    if (activeDrone) {
      activeDrone.gain.setTargetAtTime(0.055 * gain, activeDrone.context.currentTime, 0.008);
    }
  }, [auditionVolume]);

  // Load real songs from user SQLite library when toggled on
  useEffect(() => {
    if (!loadingClips) return;
    let cancelled = false;
    void (async () => {
      try {
        const scores = await invoke<Score[]>("peek_library_scores", { limit: 16 });
        if (cancelled) return;
        const clips = extractLibraryBlindClips(scores);
        setLibraryClips(clips);
        if (!clips.length) {
          message("当前曲库暂无带 4 个以上和弦的曲谱，已回退内置经典进行。", true);
          setUseLibraryClips(false);
        }
      } catch (err) {
        if (!cancelled) {
          message(`读取曲库真歌失败：${String(err)}`, true);
          setUseLibraryClips(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [loadingClips, message]);

  // The stage is owned by the question. Generating a second random question
  // in a stage effect would grade a different sequence than the one played.
  const clips = useLibraryClips && libraryClips.length ? libraryClips : null;
  function nextQuestion(nextStage = stage, autoplay = true) {
    const q = nextStage === "progression" && clips
      ? buildLibraryClipQuestion(clips[Math.floor(Math.random() * clips.length)])
      : buildEarQuestion(nextStage, root, minor, difficulty);
    setQuestion(q);
    setPicked(null);
    setSlotPicks(["", "", "", ""]);
    setActiveSlot(0);
    if (autoplay) void playGroups(q.sequence, q.stage === "interval" ? 0.55 : 0.68);
    else stopQuestionAudio();
  }

  const refreshQuestion = useEffectEvent(() => nextQuestion(stage, false));
  const source = useRef({ root, minor, difficulty, clips });
  useEffect(() => {
    const prev = source.current;
    source.current = { root, minor, difficulty, clips };
    if (root !== prev.root || minor !== prev.minor || difficulty !== prev.difficulty ||
      (stage === "progression" && clips !== prev.clips)) refreshQuestion();
  }, [root, minor, difficulty, clips, stage]);

  const warmupStages: EarStage[] = ["key_find", "degree", "interval", "chord_color", "non_diatonic", "progression"];

  function startWarmup() {
    setWarmup({ index: 0, right: 0, done: false });
    nextQuestion("key_find");
  }

  const requestWarmup = useEffectEvent(startWarmup);
  useEffect(() => {
    if (warmupRequest <= 0 || lastWarmupRequest.current === warmupRequest) return;
    lastWarmupRequest.current = warmupRequest;
    requestWarmup();
  }, [warmupRequest]);

  const recordOutcome = useCallback((correct: boolean, outcomeId: string) => {
    setPicked(outcomeId);
    if (correct) {
      setWarmup((previous) => previous && !previous.done ? { ...previous, right: previous.right + 1 } : previous);
    }
    setStats((prev) => {
      const next = recordEarAnswer(prev, question.stage, correct);
      saveEarStats(next);
      return next;
    });
  }, [question.stage]);

  // Degree stage fretboard click answering
  useEffect(() => {
    if (!fretPick || fretPick.seq === lastFretSeq.current) return;
    lastFretSeq.current = fretPick.seq;
    if (question.stage !== "degree" || picked !== null || question.targetPitchClass === undefined) return;
    const correct = fretPick.pc === question.targetPitchClass;
    recordOutcome(correct, correct ? question.answerId : `fret:${fretPick.pc}`);
  }, [fretPick, picked, question.answerId, question.stage, question.targetPitchClass, recordOutcome]);

  function advance() {
    if (!warmup || warmup.done) { nextQuestion(); return; }
    if (picked === null) return;
    const index = warmup.index + 1;
    if (index >= warmupStages.length) { setWarmup({ ...warmup, done: true }); return; }
    setWarmup({ ...warmup, index });
    nextQuestion(warmupStages[index]);
  }

  function answer(optionId: string) {
    if (picked !== null) return;
    recordOutcome(optionId === question.answerId, optionId);
  }

  function submitSlots() {
    if (picked !== null || !question.progressionBars?.length) return;
    const allCorrect = matchesProgression(question.progressionBars, slotPicks);
    recordOutcome(allCorrect, allCorrect ? question.answerId : "slot-wrong");
  }

  const accuracy = stats.total ? Math.round((stats.right / stats.total) * 100) : 0;
  const isSlotTranscriber = question.stage === "progression" && (slotMode || useLibraryClips) && Boolean(question.progressionBars?.length);
  const romanChoices = isSlotTranscriber ? progressionChoices(question) : [];

  const handleEarKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, button, a, [contenteditable], [role=menuitem], [role=tab], [role=option], dialog[open]")) return;
    if (document.querySelector("dialog[open], [role=dialog], [role=menu], [role=listbox], [data-slot=popover-content]")) return;
    if (event.key === " ") {
      event.preventDefault();
      void playGroups(question.sequence, stage === "interval" ? 0.55 : 0.68);
      return;
    }
    if (event.key === "Enter" && picked !== null) {
      event.preventDefault();
      advance();
      return;
    }
    if (picked === null && !isSlotTranscriber && question.options.length > 0 && /^[1-6]$/.test(event.key)) {
      const option = question.options[Number(event.key) - 1];
      if (option) {
        event.preventDefault();
        answer(option.id);
      }
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", handleEarKey);
    return () => window.removeEventListener("keydown", handleEarKey);
  }, []);

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3.5" aria-label="六阶练耳训练">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" size="sm" className="studio-segmented" aria-label="练耳阶段" value={stage}
            onValueChange={(id) => { const next = stageOptions.find((item) => item.id === id); if (next) { setWarmup(null); nextQuestion(next.id, false); } }}>
            {stageOptions.map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <ToggleGroup type="single" size="sm" className="studio-segmented" aria-label="练耳难度" value={difficulty}
            onValueChange={(id) => { const next = diffOptions.find((item) => item.id === id); if (next) { setWarmup(null); setDifficulty(next.id); } }}>
            {diffOptions.map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <Button type="button" size="sm" variant="outline" onClick={startWarmup}>5 分钟热身</Button>
        </div>
        <span className="rounded-full border border-[var(--tint-border)] bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground">
          连对 {stats.streak}（最高 {stats.bestStreak}）· 正确率 {accuracy}% ({stats.right}/{stats.total})
        </span>
      </div>

      {/* Main Question Stage Card */}
      <div className="flex min-h-0 flex-1 flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-5" style={{ boxShadow: "var(--shadow-card)" }}>
        {warmup && (
          <div role="status" className="text-xs font-semibold text-primary">
            {warmup.done
              ? `热身完成 · 答对 ${warmup.right}/${warmupStages.length} 题`
              : `综合热身 · 第 ${warmup.index + 1}/${warmupStages.length} 题 · ${stageOptions.find((item) => item.id === warmupStages[warmup.index])?.label}`}
            {warmup.done && <Button type="button" size="sm" variant="ghost" onClick={() => { setWarmup(null); nextQuestion(); }}>回到常规练耳</Button>}
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="m-0 text-base font-bold tracking-[-0.01em] text-foreground">{question.prompt}</h3>
            <p className="mt-1 text-[13px] text-muted-foreground">{question.hint}</p>
          </div>
          <Button type="button" size="sm" className="rounded-full px-4" disabled={!!warmup && (warmup.done || picked === null)} onClick={advance}>
            {warmup && warmup.index === warmupStages.length - 1 ? "完成热身" : "下一题 →"}
          </Button>
        </div>

        <div className="studio-mini-transport" aria-label="练耳试听">
          <Button type="button" size="sm" className="rounded-lg px-4"
            title="重播题目（空格）"
            onClick={() => void playGroups(question.sequence, stage === "interval" ? 0.55 : 0.68)}>
            <Play className="size-3.5" aria-hidden="true" />播放题目
          </Button>
          <Button type="button" size="sm" variant="outline"
            onClick={() => void playGroups([[question.tonicMidi]], 0.7)}>主音锚定</Button>
          {question.resolution && (
            <Button type="button" size="sm" variant="outline" disabled={picked === null}
              onClick={() => void playGroups(question.resolution!.map((midi) => [midi]), 0.34)}>听倾向解决</Button>
          )}
          {question.abCompare && (
            <>
              <Button type="button" size="sm" variant="outline"
                onClick={() => void playGroups(question.abCompare!.diatonic, 0.68)}>A 顺阶原版</Button>
              <Button type="button" size="sm" variant="outline"
                onClick={() => void playGroups(question.abCompare!.colored, 0.68)}>B 离调色彩</Button>
            </>
          )}
          <Button type="button" size="sm" variant={droneOn ? "secondary" : "outline"}
            className={droneOn ? "border-[var(--tint-border)] bg-accent text-accent-foreground" : ""}
            onClick={() => void toggleDrone()}>
            <Radio className="size-3.5" aria-hidden="true" />
            {droneOn ? "关闭主音 Drone" : "开启主音 Drone"}
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">贝斯滤镜</span>
            <ToggleGroup type="single" size="sm" variant="outline" aria-label="贝斯滤镜" value={bassFilter}
              onValueChange={(v) => { if (v) setBassFilter(v as BassFilterMode); }}>
              {bassOptions.map((item) => <ToggleGroupItem key={item.id} value={item.id} className="h-7 text-[11px]">{item.label}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
        </div>

        {/* Progression stage source & 4-slot transcriber toggles */}
        {stage === "progression" && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button type="button" size="xs" variant={!useLibraryClips ? "default" : "outline"}
              onClick={() => setUseLibraryClips(false)}>内置经典走向</Button>
            <Button type="button" size="xs" variant={useLibraryClips ? "default" : "outline"} disabled={loadingClips}
              onClick={() => { setUseLibraryClips(true); setSlotMode(true); }}>
              {loadingClips ? "正在扫描曲库…" : `曲库真歌盲扒${libraryClips.length ? ` (${libraryClips.length}首)` : ""}`}
            </Button>
            {!useLibraryClips && (
              <Button type="button" size="xs" variant={slotMode ? "secondary" : "outline"}
                onClick={() => setSlotMode((v) => !v)}>
                {slotMode ? "✓ 4 格逐格盲扒模式" : "切换 4 格逐格盲扒"}
              </Button>
            )}
          </div>
        )}

        {/* Answer Area: either 4-bar slot transcriber or multiple-choice grid */}
        {isSlotTranscriber && question.progressionBars ? (
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {question.progressionBars.map((bar, idx) => {
                const userVal = slotPicks[idx];
                const revealed = picked !== null;
                const match = userVal === bar.roman;
                return (
                  <button key={idx} type="button" onClick={() => {
                    setActiveSlot(idx);
                    void playGroups([bar.midis], 0.7);
                  }}
                    className={`grid cursor-pointer gap-1 rounded-xl border p-3 text-left transition ${
                      revealed
                        ? (match ? "border-primary bg-accent text-accent-foreground" : "border-destructive/40 bg-destructive/10 text-destructive")
                        : (activeSlot === idx ? "border-primary bg-accent/50" : "border-border bg-card")
                    }`}>
                    <span className="text-[11px] text-muted-foreground">第 {idx + 1} 小节（点击单听）</span>
                    <strong className="text-base">{userVal || "— 待填 —"}</strong>
                    {revealed && <span className="font-mono text-xs">正解：{bar.roman} · {bar.chord}</span>}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">填入第 {activeSlot + 1} 小节：</span>
              {romanChoices.map((roman) => (
                <Button key={roman} type="button" size="xs" variant="outline" disabled={picked !== null}
                  onClick={() => {
                    setSlotPicks((prev) => prev.map((v, i) => i === activeSlot ? roman : v));
                    setActiveSlot((prev) => Math.min(3, prev + 1));
                  }}>{roman}</Button>
              ))}
              <Button type="button" size="xs" className="ml-auto" disabled={picked !== null || slotPicks.some((s) => !s)}
                onClick={submitSlots}>核对 4 小节</Button>
              {picked !== null && onExportToGroove && (
                <Button type="button" size="xs" variant="outline"
                  onClick={() => onExportToGroove(
                    question.progressionBars!.map((b) => ({ chord: b.chord, roman: b.roman, beats: 4 })),
                    question.tonicMidi % 12,
                    question.progressionMinor ?? minor,
                  )}>一键导入和弦进行 →</Button>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
            {question.options.map((opt) => {
              const isCorrect = picked !== null && opt.id === question.answerId;
              const isWrong = picked === opt.id && opt.id !== question.answerId;
              return (
                <button key={opt.id} type="button" onClick={() => answer(opt.id)}
                  className={`cursor-pointer rounded-xl border px-3 py-3 text-center text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isCorrect
                      ? "border-primary bg-primary text-primary-foreground shadow-xs"
                      : isWrong
                        ? "border-destructive/40 bg-destructive/10 text-destructive"
                        : "border-border bg-card text-foreground hover:border-[var(--tint-border)] hover:bg-accent/60"
                  }`}>
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}

        {picked !== null && (
          <div role="status" className={`rounded-lg px-3 py-2 text-xs font-medium ${
            picked === question.answerId
              ? "bg-accent text-accent-foreground"
              : "bg-destructive/10 text-destructive"
          }`}>
            {picked === question.answerId
              ? `✓ 回答正确：${question.answerLabel}！`
              : `× 正确答案是：${question.answerLabel}。可再次播放或点击「下一题 →」。`}
          </div>
        )}
      </div>

      {/* Persisted Per-Stage Skill Radar */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-card p-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="分模式练耳能力雷达">
        {stageOptions.map((item) => {
          const s = stats.byStage[item.id] ?? { right: 0, total: 0 };
          const pct = s.total ? Math.round((s.right / s.total) * 100) : 0;
          return (
            <div key={item.id} className="grid gap-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">{item.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{s.total ? `${pct}%` : "—"}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
