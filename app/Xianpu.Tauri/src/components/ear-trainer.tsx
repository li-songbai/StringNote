import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { buildEarQuestion, detectKeyFromPcm, type AudioKeyResult, type EarDifficulty, type EarQuestion, type EarStage } from "@/ear-trainer";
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

export function EarTrainer({ root, minor, message, onApplyKey }: {
  root: number; minor: boolean; message: Message; onApplyKey?: (root: number, minor: boolean) => void;
}) {
  const [stage, setStage] = useState<EarStage>("degree");
  const [difficulty, setDifficulty] = useState<EarDifficulty>("beginner");
  const [question, setQuestion] = useState<EarQuestion>(() => buildEarQuestion("degree", root, minor, "beginner"));
  const [picked, setPicked] = useState<string | null>(null);
  const [stats, setStats] = useState({ right: 0, total: 0, streak: 0 });
  const [droneOn, setDroneOn] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [keyResult, setKeyResult] = useState<{ file: string; data: AudioKeyResult } | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const droneRef = useRef<{ osc: OscillatorNode; gain: GainNode } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
          osc.connect(gain).connect(ctx.destination);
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
      osc.connect(gain).connect(ctx.destination);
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

  function answer(optionId: string) {
    if (picked !== null) return;
    setPicked(optionId);
    const correct = optionId === question.answerId;
    setStats((prev) => ({
      right: prev.right + (correct ? 1 : 0),
      total: prev.total + 1,
      streak: correct ? prev.streak + 1 : 0,
    }));
  }

  async function onAudioFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.item(0);
    event.currentTarget.value = "";
    if (!file || detecting) return;
    if (file.size > 64 * 1024 * 1024) { message("音频文件超过 64 MiB。", true); return; }
    setDetecting(true);
    try {
      const ctx = await ensureAudio();
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      const left = buffer.getChannelData(0);
      let mono: Float32Array;
      if (buffer.numberOfChannels > 1) {
        const right = buffer.getChannelData(1);
        mono = new Float32Array(left.length);
        for (let i = 0; i < left.length; i++) mono[i] = 0.5 * (left[i] + right[i]);
      } else {
        mono = left;
      }
      const data = detectKeyFromPcm(mono, buffer.sampleRate);
      setKeyResult({ file: file.name, data });
      message(`音频定调完成：推荐 ${data.candidates[0]?.label ?? "未知"}。`);
    } catch (error) {
      message(`音频定调失败：${String(error)}`, true);
    } finally {
      setDetecting(false);
    }
  }

  const accuracy = stats.total ? Math.round((stats.right / stats.total) * 100) : 0;

  return (
    <section className="grid gap-3.5" aria-label="五阶练耳扒谱室">
      {/* Top Stage + Difficulty + Accuracy Strip (10-daily-gym-ear.png) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-zinc-200 bg-zinc-100 p-0.5">
            {stageOptions.map((item) => (
              <button key={item.id} type="button" onClick={() => setStage(item.id)}
                className={`cursor-pointer rounded-lg px-3 py-1 text-xs transition ${
                  stage === item.id ? "bg-white font-semibold text-[#236B46] shadow-xs" : "text-zinc-500 hover:text-zinc-800"
                }`}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="inline-flex rounded-xl border border-zinc-200 bg-zinc-100 p-0.5">
            {diffOptions.map((item) => (
              <button key={item.id} type="button" onClick={() => setDifficulty(item.id)}
                className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs transition ${
                  difficulty === item.id ? "bg-white font-semibold text-zinc-900 shadow-xs" : "text-zinc-500 hover:text-zinc-800"
                }`}>
                {item.label}
              </button>
            ))}
          </div>
          <Button type="button" size="sm" variant="outline" className="h-8 rounded-xl text-xs"
            disabled={detecting} onClick={() => fileInputRef.current?.click()}>
            {detecting ? "分析调性中..." : "🎧 真歌音频定调"}
          </Button>
          <input ref={fileInputRef} type="file" accept="audio/*" hidden onChange={(event) => void onAudioFile(event)} />
        </div>

        <span className="rounded-full border border-[#C5E0CF] bg-[#EEF6F1] px-3 py-1 text-xs font-semibold text-[#236B46]">
          连对 {stats.streak} · 总正确率 {accuracy}% ({stats.right}/{stats.total})
        </span>
      </div>

      {/* Real-song Key Result Banner */}
      {keyResult && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#C5E0CF] bg-[#EEF6F1]/70 px-4 py-2.5 text-xs">
          <span role="status" className="text-zinc-800">
            <strong>《{keyResult.file}》</strong>({keyResult.data.analyzedSeconds}s) 候选调性：
            {keyResult.data.candidates.map((c) => `${c.label} (${c.confidence}%)`).join(" / ")}
            {keyResult.data.ambiguousRelative ? " · 关系大小调接近，建议用主音 Drone 听感确认" : ""}
          </span>
          {onApplyKey && keyResult.data.candidates[0] && (
            <Button type="button" size="sm" className="h-7 rounded-full px-3 text-xs"
              onClick={() => onApplyKey(keyResult.data.candidates[0].root, keyResult.data.candidates[0].minor)}>
              应用 {keyResult.data.candidates[0].label}
            </Button>
          )}
        </div>
      )}

      {/* Main Question Stage Card */}
      <div className="grid gap-3.5 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="m-0 text-sm font-bold text-zinc-900">{question.prompt}</h3>
            <p className="mt-1 text-xs text-zinc-500">{question.hint}</p>
          </div>
          <Button type="button" size="sm" className="rounded-full px-4" onClick={() => nextQuestion()}>下一题 →</Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
