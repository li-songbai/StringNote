import { useEffect, useState } from "react";
import { AudioLines, ArrowRight, Play } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  checkLessonQuiz, loadCompletedLessons, normalizeScaleId, saveCompletedLessons, theoryLessons,
  type LessonCompare, type LessonStep, type LessonTier,
} from "@/theory-lessons";
import type { ScaleId } from "@/theory";

export type LessonSync = {
  root: number;
  scale: ScaleId;
  chord?: string;
  caged?: string;
  threeNps?: boolean;
};

const tierTabs: { id: LessonTier | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "beginner", label: "初级" },
  { id: "intermediate", label: "中级" },
  { id: "advanced", label: "进阶" },
  { id: "master", label: "高级" },
];

export function TheoryLessons({ tuning, lastClick, onSync, onPlayScale, onPlayChord, onOpenTuner }: {
  tuning: number[];
  lastClick?: { string: number; fret: number; seq: number };
  onSync: (sync: LessonSync) => void;
  onPlayScale?: () => void;
  onPlayChord?: () => void;
  onOpenTuner?: () => void;
}) {
  const [tier, setTier] = useState<LessonTier | "all">("all");
  const visible = tier === "all" ? theoryLessons : theoryLessons.filter((item) => item.tier === tier);
  const [lessonId, setLessonId] = useState(theoryLessons[0].id);
  const lesson = visible.find((item) => item.id === lessonId) ?? visible[0];
  const [stepIndex, setStepIndex] = useState(0);
  const [compareIdx, setCompareIdx] = useState<number | null>(null);
  const [quizState, setQuizState] = useState<"idle" | "pass" | "miss">("idle");
  const [completed, setCompleted] = useState<string[]>(() => loadCompletedLessons());

  const step: LessonStep = lesson.steps[Math.min(stepIndex, lesson.steps.length - 1)] ?? lesson.steps[0];

  useEffect(() => {
    setStepIndex(0);
    setCompareIdx(null);
    setQuizState("idle");
  }, [lesson.id]);

  useEffect(() => {
    setCompareIdx(null);
    setQuizState("idle");
    onSync({
      root: step.root,
      scale: normalizeScaleId(step.scale),
      chord: step.highlightChord || undefined,
      caged: step.showCaged ? (step.cagedFilter || "ALL") : undefined,
      threeNps: step.showThreeNps || undefined,
    });
  }, [step, onSync]);

  useEffect(() => {
    if (!lastClick || !step.quiz) return;
    const hit = checkLessonQuiz(step.quiz, lastClick.string, lastClick.fret, tuning);
    setQuizState(hit ? "pass" : "miss");
  }, [lastClick, step.quiz, tuning]);

  function applyCompare(item: LessonCompare, index: number) {
    setCompareIdx(index);
    onSync({
      root: item.root ?? step.root,
      scale: normalizeScaleId(item.scale || step.scale),
      chord: item.chord || undefined,
    });
  }

  function toggleCompleted() {
    setCompleted((prev) => {
      const next = prev.includes(lesson.id) ? prev.filter((id) => id !== lesson.id) : [...prev, lesson.id];
      saveCompletedLessons(next);
      return next;
    });
  }

  const done = completed.includes(lesson.id);

  return (
    <div className="theory-lesson-layout grid gap-3 lg:grid-cols-[260px_minmax(0,1fr)_250px]" aria-label="四阶 28 节乐理课">
      {/* Left Column: Tier Filter + 28 Lessons List (12-theory-caged-lessons.png) */}
      <Card className="flex max-h-[540px] flex-col overflow-hidden p-0">
        <div className="border-b border-zinc-100 p-2.5">
          <ToggleGroup type="single" size="sm" className="studio-segmented theory-lesson-tiers" aria-label="课程难度" value={tier}
            onValueChange={(id) => {
              const next = tierTabs.find((item) => item.id === id);
              if (!next) return;
              setTier(next.id);
              const list = next.id === "all" ? theoryLessons : theoryLessons.filter((lesson) => lesson.tier === next.id);
              if (list[0]) setLessonId(list[0].id);
            }}>
            {tierTabs.map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <div className="mt-2 flex items-center justify-between px-1 text-[11px] text-zinc-400">
            <span>已掌握 {completed.length} / {theoryLessons.length} 课</span>
            <span>当前 {visible.length} 课</span>
          </div>
        </div>
        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {visible.map((item) => {
            const active = item.id === lesson.id;
            const isDone = completed.includes(item.id);
            return (
              <button key={item.id} type="button" onClick={() => setLessonId(item.id)}
                className={`flex w-full cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                  active ? "bg-[#EEF6F1] font-semibold text-[#236B46]" : "text-zinc-700 hover:bg-zinc-50"
                }`}>
                <span className="mt-0.5 shrink-0 font-mono text-[11px] text-zinc-400">{isDone ? "✓" : item.code}</span>
                <span className="line-clamp-2 leading-snug">{item.title}</span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Center Column: Lesson Content, Step Tabs, Formula Box, Quiz */}
      <Card className="flex flex-col gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#236B46]">{lesson.unit} / 第 {lesson.code} 课</span>
          <div className="flex items-center gap-2">
            <span className="text-xs text-zinc-400">{stepIndex + 1} / {lesson.steps.length}</span>
            <Button type="button" size="sm" variant={done ? "default" : "outline"} className="h-7 rounded-full px-3 text-xs"
              onClick={toggleCompleted}>
              {done ? "✓ 已掌握" : "标记已掌握"}
            </Button>
          </div>
        </div>

        <div>
          <h3 className="m-0 text-lg font-bold text-zinc-900">{lesson.code}. {lesson.title}</h3>
          <p className="mt-1 text-xs text-zinc-500">{lesson.summary}</p>
        </div>

        {/* Step Underline Tabs */}
        <div className="flex flex-wrap gap-1 border-b border-zinc-200">
          {lesson.steps.map((s, idx) => (
            <button key={s.title} type="button" onClick={() => setStepIndex(idx)}
              className={`cursor-pointer border-b-2 px-2.5 py-1.5 text-xs transition ${
                idx === stepIndex
                  ? "border-[#236B46] font-semibold text-[#236B46]"
                  : "border-transparent text-zinc-500 hover:text-zinc-800"
              }`}>
              0{idx + 1} {s.title.length > 14 ? `${s.title.slice(0, 14)}…` : s.title}
            </button>
          ))}
        </div>

        {step.focus?.hint && (
          <div className="rounded-lg border border-[#C5E0CF] bg-[#EEF6F1] px-3 py-1.5 text-xs font-medium text-[#236B46]">
            {step.focus.hint}
          </div>
        )}

        <div className="space-y-2 text-[13px] leading-relaxed text-zinc-700" style={{ whiteSpace: "pre-line" }}>
          <h4 className="m-0 text-sm font-bold text-zinc-900">{stepIndex + 1}. {step.title}</h4>
          <p className="m-0">{step.body}</p>
        </div>

        {step.keyFormula && (
          <div className="rounded-xl border-l-4 border-[#236B46] bg-[#EEF6F1]/70 px-3.5 py-2.5 text-xs">
            <div className="font-semibold text-[#236B46]">核心口诀与推导公式</div>
            <div className="mt-1 text-zinc-800">{step.keyFormula}</div>
          </div>
        )}

        {step.compare && step.compare.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {step.compare.map((item, idx) => (
              <Button key={item.label} type="button" size="sm"
                variant={compareIdx === idx ? "default" : "outline"}
                onClick={() => applyCompare(item, idx)}>
                {item.label}
              </Button>
            ))}
            {compareIdx !== null && step.compare[compareIdx] && (
              <span className="text-xs text-zinc-500">{step.compare[compareIdx].hint}</span>
            )}
          </div>
        )}

        {step.quiz && (
          <div role="status" className={`rounded-xl border px-3.5 py-2.5 text-xs ${
            quizState === "pass"
              ? "border-[#C5E0CF] bg-[#EEF6F1] font-semibold text-[#236B46]"
              : quizState === "miss"
                ? "border-amber-200 bg-amber-50 text-amber-800"
                : "border-zinc-200 bg-zinc-50 text-zinc-700"
          }`}>
            {step.quiz.prompt}
            {quizState === "pass" ? ` — ✓ ${step.quiz.success}` : quizState === "miss" ? " — 还没命中目标音，再点上方指板试试！" : "（直接点击上方指板作答）"}
          </div>
        )}

        {/* Bottom Step Nav */}
        <div className="theory-lesson-footer">
          <div className="theory-lesson-audition" role="group" aria-label="随课试听">
            {onPlayScale && <Button type="button" size="sm" variant="outline" onClick={onPlayScale}><Play aria-hidden="true" />动画弹音阶</Button>}
            {onPlayChord && <Button type="button" size="sm" variant="outline" onClick={onPlayChord}><AudioLines aria-hidden="true" />听核心和弦</Button>}
            {onOpenTuner && <Button type="button" size="sm" variant="ghost" onClick={onOpenTuner}>打开调音器<ArrowRight aria-hidden="true" /></Button>}
          </div>
          <div className="theory-lesson-pages">
          <Button type="button" size="sm" variant="outline" disabled={stepIndex <= 0}
            onClick={() => setStepIndex((i) => Math.max(0, i - 1))}>← 上一步</Button>
          <Button type="button" size="sm" className="rounded-full bg-zinc-900 px-4 text-white hover:bg-zinc-800"
            disabled={stepIndex >= lesson.steps.length - 1}
            onClick={() => setStepIndex((i) => Math.min(lesson.steps.length - 1, i + 1))}>下一步 →</Button>
          </div>
        </div>
      </Card>

      {/* Right Column: Glossary Card */}
      <Card className="flex max-h-[540px] flex-col gap-2.5 overflow-y-auto p-4">
        <div className="text-[11px] font-semibold tracking-wide text-zinc-400">本课必知专业术语 · GLOSSARY</div>
        {lesson.glossary.length > 0 ? lesson.glossary.map((term) => (
          <div key={term.cn} className="border-b border-zinc-100 pb-2.5 last:border-0 last:pb-0">
            <div className="text-xs font-bold text-zinc-900">
              {term.cn} <span className="font-medium text-[#236B46]">{term.en}</span>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">{term.meaning}</p>
          </div>
        )) : (
          <p className="text-xs text-zinc-400">本课暂无附加术语卡。</p>
        )}
      </Card>
    </div>
  );
}
