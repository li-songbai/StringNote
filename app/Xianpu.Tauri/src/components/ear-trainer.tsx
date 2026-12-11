import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { buildEarQuestion, detectKeyFromPcm, type AudioKeyResult, type EarDifficulty, type EarQuestion, type EarStage } from "@/ear-trainer";
import { midiFrequency } from "@/tunings";
import type { Message } from "@/session";

const stageOptions: { id: EarStage; label: string }[] = [
  { id: "key_find", label: "一阶 · 听音定调" },
  { id: "degree", label: "二阶 · 音级倾向解决" },
  { id: "interval", label: "三阶 · 音程盲听" },
  { id: "chord_color", label: "四阶 · 和弦色彩" },
  { id: "progression", label: "五阶 · 进行盲扒" },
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

  const accuracy = stats.total ? Math.round((stats.right / stats.total) * 100) : 0;

  return <section className="theory-drill" aria-label="五阶练耳扒谱室">
    <div className="theory-controls">
      <label>训练阶段 <NativeSelect value={stage} onChange={(event) => setStage(event.target.value as EarStage)}>
        {stageOptions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </NativeSelect></label>
      <label>难度 <NativeSelect value={difficulty} onChange={(event) => setDifficulty(event.target.value as EarDifficulty)}>
        <option value="beginner">初级</option>
        <option value="intermediate">中级</option>
        <option value="advanced">进阶</option>
      </NativeSelect></label>
      <Button type="button" onClick={() => void playGroups(question.sequence, stage === "interval" ? 0.55 : 0.68)}>播放题目</Button>
      <Button type="button" variant="outline" onClick={() => void playGroups([[question.tonicMidi]], 0.7)}>主音锚定</Button>
      {question.resolution && <Button type="button" variant="outline" disabled={picked === null}
        onClick={() => void playGroups(question.resolution!.map((midi) => [midi]), 0.34)}>听倾向解决</Button>}
      <Button type="button" variant="outline" aria-pressed={droneOn} onClick={() => void toggleDrone()}>
        {droneOn ? "关闭 Drone" : "开启主音 Drone"}
      </Button>
      <Button type="button" variant="outline" onClick={() => nextQuestion()}>下一题</Button>
      <Button type="button" variant="outline" disabled={detecting} onClick={() => fileInputRef.current?.click()}>
        {detecting ? "分析调性中..." : "真歌音频定调"}
      </Button>
      <input ref={fileInputRef} type="file" accept="audio/*" hidden onChange={(event) => void onAudioFile(event)} />
    </div>
    {keyResult && <div className="theory-controls">
      <span role="status">
        《{keyResult.file}》({keyResult.data.analyzedSeconds}s) 候选调性：
        {keyResult.data.candidates.map((c) => `${c.label} (${c.confidence}%)`).join(" / ")}
        {keyResult.data.ambiguousRelative ? " · 关系大小调接近，建议用主音 Drone 听感确认" : ""}
      </span>
      {onApplyKey && keyResult.data.candidates[0] && <Button type="button" variant="outline"
        onClick={() => onApplyKey(keyResult.data.candidates[0].root, keyResult.data.candidates[0].minor)}>
        应用 {keyResult.data.candidates[0].label}
      </Button>}
    </div>}
    <p>{question.prompt}</p>
    <div className="theory-controls">
      {question.options.map((opt) => {
        const isCorrect = picked !== null && opt.id === question.answerId;
        const isWrong = picked === opt.id && opt.id !== question.answerId;
        return <Button key={opt.id} type="button"
          variant={isCorrect ? "default" : isWrong ? "destructive" : "outline"}
          onClick={() => answer(opt.id)}>
          {opt.label}
        </Button>;
      })}
    </div>
    <p role="status">
      {picked === null
        ? question.hint
        : picked === question.answerId
          ? `回答正确：${question.answerLabel}！`
          : `正确答案是：${question.answerLabel}。可再次播放或点击下一题。`}
      {stats.total > 0 ? ` · 正确率 ${accuracy}% (${stats.right}/${stats.total}) · 连胜 ${stats.streak}` : ""}
    </p>
  </section>;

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
}
