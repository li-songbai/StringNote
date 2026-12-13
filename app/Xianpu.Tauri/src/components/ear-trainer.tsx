import { webAudioOutput } from "@/web-audio-output";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { buildEarQuestion, type EarDifficulty, type EarQuestion, type EarStage } from "@/ear-trainer";
import { midiFrequency } from "@/tunings";
import type { Message } from "@/session";

const stageOptions: { id: EarStage; label: string }[] = [
  { id: "key_find", label: "听音定调" },
  { id: "degree", label: "音级倾向" },
  { id: "interval", label: "音程盲听" },
  { id: "chord_color", label: "和弦色彩" },
  { id: "progression", label: "进行盲扒" },
];

const diffOptions: { id: EarDifficulty; label: string }[] = [
  { id: "beginner", label: "入门" },
  { id: "intermediate", label: "进阶" },
  { id: "advanced", label: "大师" },
];

export function EarTrainer({ root, minor, message, warmupRequest = 0 }: {
  warmupRequest?: number;
  root: number; minor: boolean; message: Message;
}) {
  const [stage, setStage] = useState<EarStage>("degree");
  const [difficulty, setDifficulty] = useState<EarDifficulty>("beginner");
  const [question, setQuestion] = useState<EarQuestion>(() => buildEarQuestion("degree", root, minor, "beginner"));
  const [warmup, setWarmup] = useState<{ index: number; right: number; done: boolean } | null>(null);
  const lastWarmupRequest = useRef(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [stats, setStats] = useState({ right: 0, total: 0, streak: 0 });
  const [droneOn, setDroneOn] = useState(false);
  const audioRef = useRef<AudioContext | null>(null);
  const droneRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);

  const stopDrone = useCallback(() => {
    const active = droneRef.current;
    droneRef.current = null;
    if (active) {
      try { active.osc.stop(); active.osc.disconnect(); active.gain.disconnect(); } catch { /* noop */ }
    }
    setDroneOn(false);
  }, []);

  useEffect(() => () => {
    stopDrone();
    const ctx = audioRef.current;
    audioRef.current = null;
    if (ctx) void ctx.close().catch(() => {});
  }, [stopDrone]);

  const ensureAudio = useCallback(async () => {
    const ctx = audioRef.current ?? new AudioContext();
    audioRef.current = ctx;
    await ctx.resume();
    return ctx;
  }, []);

  const playGroups = useCallback(async (groups: number[][], stepSec = 0.62) => {
    try {
      const ctx = await ensureAudio();
      groups.forEach((notes, groupIdx) => {
        const start = ctx.currentTime + 0.04 + groupIdx * stepSec;
        const vol = 0.14 / Math.max(1, Math.sqrt(notes.length));
        notes.forEach((midi, noteIdx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const t = start + noteIdx * 0.018;
          osc.type = "triangle";
          osc.frequency.setValueAtTime(midiFrequency(midi, 440), t);
          gain.gain.setValueAtTime(0.001, t);
          gain.gain.exponentialRampToValueAtTime(vol, t + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.001, t + stepSec * 0.92);
          osc.connect(gain).connect(webAudioOutput(ctx));
          osc.start(t);
          osc.stop(t + stepSec * 0.95);
        });
      });
    } catch (error) {
      message(`练耳音频播放失败：${String(error)}`, true);
    }
  }, [ensureAudio, message]);

  const toggleDrone = useCallback(async () => {
    if (droneOn) { stopDrone(); return; }
    try {
      const ctx = await ensureAudio();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(midiFrequency(36 + root, 440), ctx.currentTime);
      gain.gain.setValueAtTime(0.055, ctx.currentTime);
      osc.connect(gain).connect(webAudioOutput(ctx));
      osc.start();
      droneRef.current = { osc, gain };
      setDroneOn(true);
    } catch (error) {
      message(`持续音启动失败：${String(error)}`, true);
    }
  }, [droneOn, ensureAudio, message, root, stopDrone]);

  const nextQuestion = useCallback((nextStage = stage, nextDiff = difficulty) => {
    const q = buildEarQuestion(nextStage, root, minor, nextDiff);
    setQuestion(q);
    setPicked(null);
    void playGroups(q.sequence, nextStage === "interval" ? 0.55 : 0.68);
  }, [difficulty, minor, playGroups, root, stage]);

  useEffect(() => {
    setQuestion(buildEarQuestion(stage, root, minor, difficulty));
    setPicked(null);
  }, [stage, root, minor, difficulty]);

  const warmupStages: EarStage[] = ["key_find", "degree", "interval", "chord_color", "progression", "degree", "interval", "progression"];

  function startWarmup() {
    setWarmup({ index: 0, right: 0, done: false });
    nextQuestion("key_find", difficulty);
  }
  useEffect(() => {
    if (warmupRequest <= 0 || lastWarmupRequest.current === warmupRequest) return;
    lastWarmupRequest.current = warmupRequest;
    setWarmup({ index: 0, right: 0, done: false });
    nextQuestion("key_find", difficulty);
  }, [difficulty, nextQuestion, warmupRequest]);

  function advance() {
    if (!warmup || warmup.done) { nextQuestion(); return; }
    if (picked === null) return;
    const index = warmup.index + 1;
    if (index >= warmupStages.length) { setWarmup({ ...warmup, done: true }); return; }
    setWarmup({ ...warmup, index });
    nextQuestion(warmupStages[index], difficulty);
  }

  function answer(optionId: string) {
    if (picked !== null) return;
    setPicked(optionId);
    const correct = optionId === question.answerId;
    if (correct) setWarmup((previous) => previous && !previous.done ? { ...previous, right: previous.right + 1 } : previous);
    setStats((prev) => ({
      right: prev.right + (correct ? 1 : 0),
      total: prev.total + 1,
      streak: correct ? prev.streak + 1 : 0,
    }));
  }

  const accuracy = stats.total ? Math.round((stats.right / stats.total) * 100) : 0;

  return (
    <section className="grid gap-3.5" aria-label="五阶练耳训练">
      {/* Top Stage + Difficulty + Accuracy Strip (10-daily-gym-ear.png) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" size="sm" className="studio-segmented" aria-label="练耳阶段" value={stage}
            onValueChange={(id) => { const next = stageOptions.find((item) => item.id === id); if (next) { setWarmup(null); setStage(next.id); } }}>
            {stageOptions.map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <ToggleGroup type="single" size="sm" className="studio-segmented" aria-label="练耳难度" value={difficulty}
            onValueChange={(id) => { const next = diffOptions.find((item) => item.id === id); if (next) { setWarmup(null); setDifficulty(next.id); } }}>
            {diffOptions.map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <Button type="button" size="sm" variant="outline" onClick={startWarmup}>5 分钟练耳热身</Button>
        </div>
        <span className="rounded-full border border-[#C5E0CF] bg-[#EEF6F1] px-3 py-1 text-xs font-semibold text-[#236B46]">
          连对 {stats.streak} · 总正确率 {accuracy}% ({stats.right}/{stats.total})
        </span>
      </div>
      {/* Main Question Stage Card */}
      <div className="grid gap-3.5 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4">
        {warmup && <div role="status" className="text-xs font-semibold text-[#236B46]">
          {warmup.done ? `热身完成 · 答对 ${warmup.right}/${warmupStages.length} 题` : `综合热身 · 第 ${warmup.index + 1}/${warmupStages.length} 题 · ${stageOptions.find((item) => item.id === warmupStages[warmup.index])?.label}`}
          {warmup.done && <Button type="button" size="sm" variant="ghost" onClick={() => { setWarmup(null); nextQuestion(); }}>回到常规练耳</Button>}
        </div>}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="m-0 text-sm font-bold text-zinc-900">{question.prompt}</h3>
            <p className="mt-1 text-xs text-zinc-500">{question.hint}</p>
          </div>
          <Button type="button" size="sm" className="rounded-full px-4" disabled={!!warmup && (warmup.done || picked === null)} onClick={advance}>{warmup && warmup.index === warmupStages.length - 1 ? "完成热身" : "下一题 →"}</Button>
        </div>

        <div className="studio-mini-transport" aria-label="练耳试听">
          <Button type="button" size="sm" className="rounded-lg bg-[#236B46] px-4 text-white hover:bg-[#1B5437]"
            onClick={() => void playGroups(question.sequence, stage === "interval" ? 0.55 : 0.68)}>
            ▶ 播放题目
          </Button>
          <Button type="button" size="sm" variant="outline"
            onClick={() => void playGroups([[question.tonicMidi]], 0.7)}>主音锚定</Button>
          {question.resolution && (
            <Button type="button" size="sm" variant="outline" disabled={picked === null}
              onClick={() => void playGroups(question.resolution!.map((midi) => [midi]), 0.34)}>听倾向解决</Button>
          )}
          <Button type="button" size="sm" variant={droneOn ? "secondary" : "outline"}
            className={droneOn ? "border-[#C5E0CF] bg-[#EEF6F1] text-[#236B46]" : ""}
            onClick={() => void toggleDrone()}>
            {droneOn ? "● 关闭主音 Drone" : "开启主音 Drone"}
          </Button>
        </div>

        {/* Tactile Answer Grid */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
          {question.options.map((opt) => {
            const isCorrect = picked !== null && opt.id === question.answerId;
            const isWrong = picked === opt.id && opt.id !== question.answerId;
            return (
              <button key={opt.id} type="button" onClick={() => answer(opt.id)}
                className={`cursor-pointer rounded-xl border px-3 py-3 text-center text-xs font-semibold transition ${
                  isCorrect
                    ? "border-[#236B46] bg-[#236B46] text-white shadow-xs"
                    : isWrong
                      ? "border-red-300 bg-red-50 text-red-700"
                      : "border-zinc-200 bg-white text-zinc-800 hover:border-[#C5E0CF] hover:bg-[#EEF6F1]/50"
                }`}>
                {opt.label}
              </button>
            );
          })}
        </div>

        {picked !== null && (
          <div role="status" className={`rounded-lg px-3 py-2 text-xs font-medium ${
            picked === question.answerId
              ? "bg-[#EEF6F1] text-[#236B46]"
              : "bg-red-50 text-red-700"
          }`}>
            {picked === question.answerId
              ? `✓ 回答正确：${question.answerLabel}！`
              : `× 正确答案是：${question.answerLabel}。可再次播放或点击「下一题 →」。`}
          </div>
        )}
      </div>
    </section>
  );
}
