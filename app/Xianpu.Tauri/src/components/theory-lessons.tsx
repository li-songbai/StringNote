import { AndroidDisclosure } from "@/platform/android-disclosure";
import { useAndroidLayout } from "@/platform/android-layout";
import { useEffect, useState } from "react";
import { AudioLines, ArrowRight, Play } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  checkLessonQuiz, loadCompletedLessons, normalizeScaleId, saveCompletedLessons, theoryLessons,
  type LessonCompare, type LessonFocus, type LessonStep, type LessonTier,
} from "@/theory-lessons";
import type { ScaleId } from "@/theory";

export type LessonSync = {
  root: number;
  scale: ScaleId;
  chord?: string;
  caged?: string;
  threeNps?: boolean;
  threeNpsPos?: number;
  tuningId?: string;
  focus?: LessonFocus;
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
      threeNpsPos: step.showThreeNps ? step.threeNpsPos : undefined,
      tuningId: step.tuningId || undefined,
      focus: step.focus,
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
      focus: step.focus,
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
  const currentLessonIdx = visible.findIndex((item) => item.id === lesson.id);
  const nextLesson = currentLessonIdx >= 0 ? visible[currentLessonIdx + 1] : undefined;
  const sizeClass = useAndroidLayout();
  const compactAndroid = sizeClass === "phone" || sizeClass === "short";
  const masteryPct = Math.round((completed.length / Math.max(1, theoryLessons.length)) * 100);

  return (
    <div className="theory-lesson-layout min-h-0 flex-1" aria-label="四阶 28 节乐理课">
      {/* Left Column: Tier Filter + 28 Lessons List */}
      <Card className="theory-lesson-index flex min-h-0 flex-col gap-0 overflow-hidden p-0">
        <AndroidDisclosure compact={compactAndroid} label="课程目录" hint={"第 " + lesson.code + " 课"}>
        <div className="border-b border-border p-3">
          <ToggleGroup type="single" size="sm" className="studio-segmented theory-lesson-tiers w-full justify-between" aria-label="课程难度" value={tier}
            onValueChange={(id) => {
              const next = tierTabs.find((item) => item.id === id);
              if (!next) return;
              setTier(next.id);
              const list = next.id === "all" ? theoryLessons : theoryLessons.filter((lesson) => lesson.tier === next.id);
              if (list[0]) setLessonId(list[0].id);
            }}>
            {tierTabs.map((item) => <ToggleGroupItem key={item.id} value={item.id} className="flex-1">{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <div className="mt-2.5 flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>已掌握 <strong className="font-semibold text-primary">{completed.length}</strong> / {theoryLessons.length} 课</span>
            <span>共 {visible.length} 课</span>
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5">
          {visible.map((item) => {
            const active = item.id === lesson.id;
            const isDone = completed.includes(item.id);
            return (
              <button key={item.id} type="button" aria-current={active ? "true" : undefined} onClick={() => setLessonId(item.id)}
                className={`flex w-full cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] transition ${
                  active ? "bg-accent font-semibold text-accent-foreground shadow-2xs ring-1 ring-[var(--tint-border)]" : "text-foreground/85 hover:bg-secondary"
                }`}>
                <span className={`mt-0.5 inline-flex h-5 w-6 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-semibold ${
                  isDone ? "bg-primary text-primary-foreground" : active ? "bg-card text-primary" : "bg-secondary text-muted-foreground"
                }`}>{isDone ? "✓" : item.code}</span>
                <span className="line-clamp-2 leading-snug">{item.title}</span>
              </button>
            );
          })}
        </div>
        </AndroidDisclosure>
      </Card>

      {/* Center Column: Lesson Content, Step Tabs, Formula Box, Interactive Compare, Quiz */}
      <Card className="flex min-h-0 flex-col gap-0 overflow-hidden p-0">
        <div className="theory-lesson-header space-y-2.5 border-b border-border">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="theory-lesson-kicker">{lesson.unit} · 第 {lesson.code} 课</span>
            <div className="flex items-center gap-2.5">
              {!compactAndroid && <span className="text-xs font-medium tabular-nums text-muted-foreground">步骤 {stepIndex + 1} / {lesson.steps.length}</span>}
              <Button type="button" size="sm" variant={done ? "default" : "outline"} className="h-7.5 rounded-full px-3.5 text-xs font-semibold"
                onClick={toggleCompleted}>
                {done ? "✓ 已掌握" : "标记已掌握"}
              </Button>
            </div>
          </div>

          <div>
            <h3 className="m-0 text-xl font-bold tracking-[-0.015em] text-foreground">{lesson.code}. {lesson.title}</h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{lesson.summary}</p>
          </div>

          {/* Step Underline Tabs */}
          {compactAndroid && <div className="android-lesson-step" aria-label="当前课程步骤">
            <span>步骤 {Math.min(stepIndex + 1, lesson.steps.length)} / {lesson.steps.length}</span>
            <strong>{step.title}</strong>
          </div>}
          <div className="theory-lesson-steps" hidden={compactAndroid} role="group" aria-label="课程步骤">
            {lesson.steps.map((s, idx) => (
              <button key={s.title} type="button" onClick={() => setStepIndex(idx)} aria-current={idx === stepIndex ? "step" : undefined} title={s.title}
                className={`theory-lesson-step cursor-pointer border-b-2 text-[13px] ${
                  idx === stepIndex
                    ? "border-primary font-semibold text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}>
                <span aria-hidden="true">{String(idx + 1).padStart(2, "0")}</span><span>{s.title}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="theory-lesson-body min-h-0 flex-1 space-y-3 overflow-y-auto">
          {!compactAndroid && step.focus?.hint && (
            <div className="rounded-xl border border-[var(--tint-border)] bg-accent/80 px-3.5 py-2 text-[13px] font-medium text-accent-foreground">
              {step.focus.hint}
            </div>
          )}

          <div className="max-w-[68ch] space-y-2.5 text-[14.5px] leading-7 text-foreground/90" style={{ whiteSpace: "pre-line" }}>
            <h4 className="m-0 text-base font-bold text-foreground">{stepIndex + 1}. {step.title}</h4>
            <p className="m-0">{step.body}</p>
          </div>

          {step.keyFormula && (
            <div className="rounded-xl border border-[var(--tint-border)] border-l-4 border-l-primary bg-accent/65 px-4 py-3 text-[13px]">
              <div className="font-semibold text-accent-foreground">核心口诀与推导公式</div>
              <div className="mt-1.5 font-medium leading-relaxed text-foreground">{step.keyFormula}</div>
            </div>
          )}

          {step.compare && step.compare.length > 0 && (
            <div className="space-y-2.5 rounded-xl border border-border bg-secondary/55 p-3.5">
              <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
                <span>互动对比实验 · 点击切换并观察上方指板</span>
                <span>共 {step.compare.length} 组对照</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {step.compare.map((item, idx) => (
                  <Button key={item.label} type="button" size="sm"
                    variant={compareIdx === idx ? "default" : "outline"}
                    onClick={() => applyCompare(item, idx)}>
                    {item.label}
                  </Button>
                ))}
              </div>
              {compareIdx !== null && step.compare[compareIdx] && (
                <div className="rounded-lg border border-[var(--tint-border)] bg-card px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground">
                  <strong className="mr-1.5 text-primary">{step.compare[compareIdx].label}：</strong>
                  {step.compare[compareIdx].hint}
                </div>
              )}
            </div>
          )}

          {step.quiz && (
            <div role="status" className={`rounded-xl border px-4 py-3 text-[13px] leading-relaxed ${
              quizState === "pass"
                ? "border-[var(--tint-border)] bg-accent font-semibold text-accent-foreground"
                : quizState === "miss"
                  ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  : "border-border bg-secondary/70 text-foreground/90"
            }`}>
              {step.quiz.prompt}
              {quizState === "pass" ? ` — ✓ ${step.quiz.success}` : quizState === "miss" ? " — 还没命中目标音，再点上方指板试试！" : "（直接点击上方指板作答）"}
            </div>
          )}
        </div>

        {/* Bottom Step Nav */}
        <div className="theory-lesson-footer border-t border-border bg-secondary/40 px-6 py-3.5">
          <div className="theory-lesson-audition" role="group" aria-label="随课试听">
            {onPlayScale && <Button type="button" size="sm" variant="outline" onClick={onPlayScale}><Play aria-hidden="true" />动画弹音阶</Button>}
            {onPlayChord && <Button type="button" size="sm" variant="outline" onClick={onPlayChord}><AudioLines aria-hidden="true" />听核心和弦</Button>}
            {onOpenTuner && <Button type="button" size="sm" variant="ghost" onClick={onOpenTuner}>打开调音器<ArrowRight aria-hidden="true" /></Button>}
          </div>
          <div className="theory-lesson-pages">
            <Button type="button" size="sm" variant="outline" disabled={stepIndex <= 0}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}>← 上一步</Button>
            {stepIndex < lesson.steps.length - 1 ? (
              <Button type="button" size="sm" className="rounded-full bg-foreground px-4 text-background hover:bg-foreground/90"
                onClick={() => setStepIndex((i) => Math.min(lesson.steps.length - 1, i + 1))}>下一步 →</Button>
            ) : nextLesson ? (
              <Button type="button" size="sm" className="rounded-full bg-primary px-4 text-primary-foreground hover:bg-primary/90"
                onClick={() => setLessonId(nextLesson.id)}>下一课：{nextLesson.code} →</Button>
            ) : (
              <Button type="button" size="sm" variant="outline" disabled>已达末步</Button>
            )}
          </div>
        </div>
      </Card>

      {/* Right Column: Glossary + Study Progress & Step Roadmap */}
      <Card className="flex min-h-0 flex-col gap-0 overflow-hidden p-0">
        <AndroidDisclosure compact={compactAndroid} label="术语和学习进度">
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
          <div className="text-[11.5px] font-semibold tracking-wider text-muted-foreground">本课必知专业术语 · GLOSSARY</div>
          {lesson.glossary.length > 0 ? lesson.glossary.map((term) => (
            <div key={term.cn} className="theory-glossary-term py-2.5">
              <div className="text-[13px] font-bold text-foreground">
                {term.cn} <span className="font-medium text-primary">{term.en}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{term.meaning}</p>
            </div>
          )) : (
            <p className="text-xs text-muted-foreground">本课暂无附加术语卡。</p>
          )}
        </div>

        <div className="space-y-3 border-t border-border bg-secondary/45 p-4 text-xs">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-foreground">全课程掌握进度</span>
              <span className="font-mono font-semibold text-primary">{completed.length}/{theoryLessons.length} ({masteryPct}%)</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-border">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${masteryPct}%` }} />
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-semibold text-muted-foreground">本课步骤导览</div>
            {lesson.steps.map((s, idx) => (
              <button
                key={s.title}
                type="button"
                onClick={() => setStepIndex(idx)} aria-current={idx === stepIndex ? "step" : undefined}
                className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  idx === stepIndex
                    ? "bg-accent font-semibold text-accent-foreground"
                    : "text-muted-foreground hover:bg-card hover:text-foreground"
                }`}
              >
                <span className="font-mono text-[11px]">0{idx + 1}</span>
                <span className="truncate">{s.title}</span>
              </button>
            ))}
          </div>

          {nextLesson && (
            <Button type="button" size="sm" variant="outline" className="h-8 w-full justify-between rounded-lg text-xs"
              onClick={() => setLessonId(nextLesson.id)}>
              <span className="truncate">下一课：{nextLesson.code}. {nextLesson.title}</span>
              <ArrowRight className="size-3.5 shrink-0" />
            </Button>
          )}
        </div>
        </AndroidDisclosure>
      </Card>
    </div>
  );
}
