import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  checkLessonQuiz, loadCompletedLessons, normalizeScaleId, saveCompletedLessons, theoryLessons, tierLabels,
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

export function TheoryLessons({ tuning, lastClick, onSync }: {
  tuning: number[];
  lastClick?: { string: number; fret: number; seq: number };
  onSync: (sync: LessonSync) => void;
}) {
  const [tier, setTier] = useState<LessonTier | "all">("all");
  const visible = tier === "all" ? theoryLessons : theoryLessons.filter((item) => item.tier === tier);
  const [lessonId, setLessonId] = useState(theoryLessons[0].id);
  const lesson = visible.find((item) => item.id === lessonId) ?? visible[0];
  const [stepIndex, setStepIndex] = useState(0);
  const [compareIdx, setCompareIdx] = useState<number | null>(null);
  const [quizState, setQuizState] = useState<"idle" | "pass" | "miss">("idle");
  const [completed, setCompleted] = useState<string[]>(() => loadCompletedLessons());
  const [showGlossary, setShowGlossary] = useState(false);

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

  return <section className="theory-drill" aria-label="四阶 28 节乐理课">
    <div className="theory-controls">
      <label>阶段 <NativeSelect value={tier} onChange={(event) => {
        const nextTier = event.target.value as LessonTier | "all";
        setTier(nextTier);
        const list = nextTier === "all" ? theoryLessons : theoryLessons.filter((item) => item.tier === nextTier);
        if (list[0]) setLessonId(list[0].id);
      }}>
        <option value="all">全部 28 课 ({completed.length}/28)</option>
        {(Object.entries(tierLabels) as [LessonTier, string][]).map(([id, label]) =>
          <option key={id} value={id}>{label}</option>)}
      </NativeSelect></label>
      <label>课程 <NativeSelect value={lesson.id} onChange={(event) => setLessonId(event.target.value)}>
        {visible.map((item) => <option key={item.id} value={item.id}>
          {completed.includes(item.id) ? "✓ " : ""}{item.code} · {item.title}
        </option>)}
      </NativeSelect></label>
      <Button type="button" variant="outline" disabled={stepIndex <= 0} onClick={() => setStepIndex((i) => Math.max(0, i - 1))}>上一步</Button>
      <span>{stepIndex + 1} / {lesson.steps.length}</span>
      <Button type="button" variant="outline" disabled={stepIndex >= lesson.steps.length - 1}
        onClick={() => setStepIndex((i) => Math.min(lesson.steps.length - 1, i + 1))}>下一步</Button>
      <Button type="button" variant={done ? "default" : "outline"} onClick={toggleCompleted}>
        {done ? "已完成本课" : "标记已学"}
      </Button>
      {lesson.glossary.length > 0 && <Button type="button" variant="ghost" aria-expanded={showGlossary}
        onClick={() => setShowGlossary(!showGlossary)}>术语卡 ({lesson.glossary.length})</Button>}
    </div>
    <p><strong>{step.title}</strong> — {lesson.summary}</p>
    {step.focus?.hint && <p role="status">{step.focus.hint}</p>}
    <p style={{ whiteSpace: "pre-line" }}>{step.body}</p>
    {step.keyFormula && <p><strong>核心口诀：</strong>{step.keyFormula}</p>}
    {step.compare && step.compare.length > 0 && <div className="theory-controls">
      {step.compare.map((item, idx) => <Button key={item.label} type="button"
        variant={compareIdx === idx ? "default" : "outline"}
        onClick={() => applyCompare(item, idx)}>
        {item.label}
      </Button>)}
      {compareIdx !== null && step.compare[compareIdx] && <span>{step.compare[compareIdx].hint}</span>}
    </div>}
    {step.quiz && <p role="status">
      {step.quiz.prompt}
      {quizState === "pass" ? ` — ✓ ${step.quiz.success}` : quizState === "miss" ? " — 还没命中目标音，再点指板试试！" : "（直接点击上方指板作答）"}
    </p>}
    {showGlossary && lesson.glossary.length > 0 && <div>
      {lesson.glossary.map((term) => <p key={term.cn}><strong>{term.cn} ({term.en})</strong>：{term.meaning}</p>)}
    </div>}
  </section>;
}
