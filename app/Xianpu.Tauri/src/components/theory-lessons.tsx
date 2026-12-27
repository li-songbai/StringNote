import { AndroidDisclosure } from "@/platform/android-disclosure";
import { useAndroidLayout } from "@/platform/android-layout";
import { useId, useLayoutEffect, useMemo, useState } from "react";
import { AudioLines, ArrowRight, Play, Search, X } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  gradeLessonPick, lessonView, loadCompletedLessons, saveCompletedLessons, theoryLessons,
  type LessonPick, type LessonProgression, type LessonTier,
} from "@/theory-lessons";

export type LessonSync = ReturnType<typeof lessonView> & { stepKey: string };

// The course JSON supports emphasis and short fret/chord tokens, not HTML.
function LessonText({ text }: { text: string }) {
  return <>{text.split(/(\*\*[^*]+\*\*|\x60[^\x60]+\x60)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}><LessonText text={part.slice(2, -2)} /></strong>;
    }
    if (part.charCodeAt(0) === 96 && part.charCodeAt(part.length - 1) === 96 && part.length > 2) {
      return <code key={index} className="font-mono">{part.slice(1, -1)}</code>;
    }
    return part;
  })}</>;
}

const tierTabs: { id: LessonTier | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "beginner", label: "初级" },
  { id: "intermediate", label: "中级" },
  { id: "advanced", label: "进阶" },
  { id: "master", label: "高级" },
];

export function TheoryLessons({ tuning, lastClick, onSync, onPlayScale, onPlayChord, onPlayProgression, onOpenTuner }: {
  tuning: number[];
  lastClick?: LessonPick;
  onSync: (sync: LessonSync) => void;
  onPlayScale?: () => void;
  onPlayChord?: () => void;
  onPlayProgression?: (progression: LessonProgression) => void;
  onOpenTuner?: () => void;
}) {
  const [tier, setTier] = useState<LessonTier | "all">("all");
  const [lessonSearch, setLessonSearch] = useState("");
  const [unmasteredOnly, setUnmasteredOnly] = useState(false);
  const [completed, setCompleted] = useState<string[]>(() => loadCompletedLessons());
  const visible = useMemo(() => {
    const needle = lessonSearch.trim().toLowerCase();
    return theoryLessons.filter((item) => {
      if (tier !== "all" && item.tier !== tier) return false;
      if (unmasteredOnly && completed.includes(item.id)) return false;
      if (!needle) return true;
      const glossaryText = item.glossary.map((g) => `${g.cn} ${g.en}`).join(" ");
      const hay = `${item.code} ${item.title} ${item.unit} ${item.summary} ${glossaryText}`.toLowerCase();
      return hay.includes(needle);
    });
  }, [completed, lessonSearch, tier, unmasteredOnly]);
  const [lessonId, setLessonId] = useState(theoryLessons[0].id);
  const lesson = visible.find((item) => item.id === lessonId) ?? theoryLessons.find((item) => item.id === lessonId) ?? theoryLessons[0];
  const [stepIndex, setStepIndex] = useState(0);
  const [compareIdx, setCompareIdx] = useState<number | null>(null);
  const [visit, setVisit] = useState(0);
  const mountedId = useId();
  const step = lesson.steps[stepIndex] ?? lesson.steps[0];
  const compare = compareIdx === null ? undefined : step.compare?.[compareIdx];
  const stepKey = mountedId + ":" + lesson.id + ":" + stepIndex + ":" + visit;
  const view = useMemo(() => lessonView(step, compare), [step, compare]);
  const quizState = gradeLessonPick(stepKey, step.quiz, lastClick, tuning);
  useLayoutEffect(() => { onSync({ ...view, stepKey }); }, [view, stepKey, onSync]);

  function goTo(id: string, index = 0) {
    if (id === lesson.id && index === stepIndex) return;
    setLessonId(id);
    setStepIndex(index);
    setCompareIdx(null);
    setVisit(n => n + 1);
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
              if (list[0]) goTo(list[0].id);
            }}>
            {tierTabs.map((item) => <ToggleGroupItem key={item.id} value={item.id} className="flex-1">{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <div className="mt-2 flex items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2 top-2 size-3.5 text-muted-foreground" aria-hidden="true" />
              <Input
                type="search"
                aria-label="搜索乐理课程"
                placeholder="搜课名、术语…"
                className="h-7.5 pl-7 pr-6 text-xs"
                value={lessonSearch}
                onChange={(event) => setLessonSearch(event.target.value)}
              />
              {lessonSearch && (
                <button
                  type="button"
                  aria-label="清空课程搜索"
                  onClick={() => setLessonSearch("")}
                  className="absolute right-1.5 top-1.5 inline-flex size-4.5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
            <Button
              type="button"
              size="xs"
              variant={unmasteredOnly ? "secondary" : "outline"}
              aria-pressed={unmasteredOnly}
              className="h-7.5 shrink-0 px-2 text-[11px]"
              onClick={() => setUnmasteredOnly((prev) => !prev)}
            >
              未掌握
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>已掌握 <strong className="font-semibold text-[var(--brand-ink)]">{completed.length}</strong> / {theoryLessons.length} 课</span>
            <span>显示 {visible.length} 课</span>
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5">
          {visible.length === 0 ? (
            <div className="grid justify-items-center gap-2 rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              <span>当前筛选无匹配课程</span>
              <Button type="button" size="xs" variant="outline" onClick={() => { setLessonSearch(""); setUnmasteredOnly(false); setTier("all"); }}>
                显示全部课程
              </Button>
            </div>
          ) : visible.map((item) => {
            const active = item.id === lesson.id;
            const isDone = completed.includes(item.id);
            return (
              <button key={item.id} type="button" aria-current={active ? "true" : undefined} onClick={() => goTo(item.id)}
                className={`flex w-full cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] transition ${
                  active ? "bg-accent font-semibold text-accent-foreground shadow-2xs ring-1 ring-[var(--tint-border)]" : "text-foreground/85 hover:bg-secondary"
                }`}>
                <span className={`mt-0.5 inline-flex h-5 w-6 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-semibold ${
                  isDone ? "bg-primary text-primary-foreground" : active ? "bg-card text-[var(--brand-ink)]" : "bg-secondary text-muted-foreground"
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
              <button key={s.title} type="button" onClick={() => goTo(lesson.id, idx)} aria-current={idx === stepIndex ? "step" : undefined} title={s.title}
                className={`theory-lesson-step cursor-pointer border-b-2 text-[13px] ${
                  idx === stepIndex
                    ? "border-[var(--brand-ink)] font-semibold text-[var(--brand-ink)]"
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
            <p className="m-0"><LessonText text={step.body} /></p>
          </div>

          {step.keyFormula && (
            <div className="rounded-xl border border-[var(--tint-border)] bg-accent/65 px-4 py-3 text-[13px]">
              <div className="font-semibold text-accent-foreground">核心口诀与推导公式</div>
              <div className="mt-1.5 font-medium leading-relaxed text-foreground"><LessonText text={step.keyFormula} /></div>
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
                    aria-pressed={compareIdx === idx}
                    onClick={() => setCompareIdx(idx)}>
                    {item.label}
                  </Button>
                ))}
              </div>
              {compare && <Button type="button" size="sm" variant="outline" onClick={() => setCompareIdx(null)}>回到本步指板</Button>}
              {compareIdx !== null && step.compare[compareIdx] && (
                <div className="rounded-lg border border-[var(--tint-border)] bg-card px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground">
                  <strong className="mr-1.5 text-[var(--brand-ink)]">{step.compare[compareIdx].label}：</strong>
                  <LessonText text={step.compare[compareIdx].hint} />
                </div>
              )}
            </div>
          )}

          {onPlayProgression && (compare?.progression ?? step.progression) && (
            <Button type="button" size="sm" variant="outline" onClick={() => onPlayProgression((compare?.progression ?? step.progression)!)}>
              <AudioLines aria-hidden="true" />{(compare?.progression ?? step.progression)?.label}
            </Button>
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
              onClick={() => goTo(lesson.id, stepIndex - 1)}>← 上一步</Button>
            {stepIndex < lesson.steps.length - 1 ? (
              <Button type="button" size="sm" className="rounded-full px-4"
                onClick={() => goTo(lesson.id, stepIndex + 1)}>下一步 →</Button>
            ) : nextLesson ? (
              <Button type="button" size="sm" className="rounded-full px-4"
                onClick={() => goTo(nextLesson.id)}>下一课：{nextLesson.code} →</Button>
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
                {term.cn} <span className="font-medium text-[var(--brand-ink)]">{term.en}</span>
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
              <span className="font-mono font-semibold text-[var(--brand-ink)]">{completed.length}/{theoryLessons.length} ({masteryPct}%)</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-border">
              <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${masteryPct}%` }} />
            </div>
          </div>
        </div>
        </AndroidDisclosure>
      </Card>
    </div>
  );
}
