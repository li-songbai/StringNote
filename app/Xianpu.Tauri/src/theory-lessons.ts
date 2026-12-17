import rawLessons from "./theory-lessons.json";
import { MAX_FRET, pitchClass, scales, type ScaleId } from "./theory";
import { guitarTunings } from "./tunings";

export type LessonTier = "beginner" | "intermediate" | "advanced" | "master";

export type LessonFrets = [number | null, number | null, number | null, number | null, number | null, number | null];
export type LessonProgression = { label: string; frets: LessonFrets[] };
export type LessonDisplay = "scale" | "chord" | "caged" | "3nps";

export type LessonCompare = {
  label: string;
  hint: string;
  chord?: string;
  root?: number;
  scale?: string;
  frets?: LessonFrets;
  progression?: LessonProgression;
  retainLayer?: boolean;
};

export type LessonQuiz = {
  prompt: string;
  targetPitchClass: number;
  requiredString?: number;
  minFret?: number;
  maxFret?: number;
  success: string;
};

export type LessonFocus = {
  strings?: number[];
  minFret?: number;
  maxFret?: number;
  hint?: string;
};

export type LessonStep = {
  title: string;
  body: string;
  root: number;
  scale: string;
  showCaged: boolean;
  cagedFilter: string;
  highlightChord: string;
  tuningId: string;
  keyFormula: string;
  showThreeNps: boolean;
  threeNpsPos: number;
  capo?: number;
  display?: "scale" | "chord";
  showChordTones?: boolean;
  frets?: LessonFrets;
  progression?: LessonProgression;
  compare?: LessonCompare[];
  quiz?: LessonQuiz;
  focus?: LessonFocus;
};

export type LessonGlossary = { cn: string; en: string; meaning: string };

export type TheoryLesson = {
  id: string;
  unit: string;
  code: string;
  title: string;
  summary: string;
  tier: LessonTier;
  steps: LessonStep[];
  glossary: LessonGlossary[];
};

export const theoryLessons = rawLessons as TheoryLesson[];

export const tierLabels: Record<LessonTier, string> = {
  beginner: "初级 · 零基础入门",
  intermediate: "中级 · 弹唱进阶与扒歌",
  advanced: "进阶 · 指板贯通与即兴",
  master: "高级 · 编曲离调与速弹",
};

const PROGRESS_KEY = "stringnote:lesson-progress:v1";

export function loadCompletedLessons(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(PROGRESS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === "string" && theoryLessons.some(lesson => lesson.id === item)))] : [];
  } catch {
    return [];
  }
}

export function saveCompletedLessons(ids: string[]): void {
  try {
    globalThis.localStorage?.setItem(PROGRESS_KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    // Ignore storage failures.
  }
}

export function normalizeScaleId(id: string): ScaleId {
  return (id in scales ? id : "major") as ScaleId;
}

export function checkLessonQuiz(
  quiz: LessonQuiz,
  stringIdx: number,
  fret: number,
  tuning: number[],
): boolean {
  const midi = tuning[stringIdx] + fret;
  if (pitchClass(midi) !== pitchClass(quiz.targetPitchClass)) return false;
  if (quiz.requiredString !== undefined && stringIdx !== quiz.requiredString) return false;
  if (quiz.minFret !== undefined && fret < quiz.minFret) return false;
  if (quiz.maxFret !== undefined && fret > quiz.maxFret) return false;
  return true;
}

/** Lesson presets never inherit tuning or capo from free exploration. */
export function lessonView(step: LessonStep, compare?: LessonCompare) {
  const tuningId = Object.hasOwn(guitarTunings, step.tuningId) ? step.tuningId as keyof typeof guitarTunings : "standard";
  const capo = step.capo ?? 0;
  const chord = compare ? compare.chord || undefined : step.highlightChord || undefined;
  const baseMode = step.display ?? (step.showThreeNps ? "3nps" : step.showCaged ? "caged" : chord ? "chord" : "scale");
  const mode: LessonDisplay = compare && !compare.retainLayer ? (compare.chord ? "chord" : "scale") : baseMode;
  return {
    root: compare?.root ?? step.root, scale: normalizeScaleId(compare?.scale ?? step.scale), tuningId, capo,
    chord, showChordTones: !!step.showChordTones, frets: compare ? compare.frets : step.frets, mode, focus: step.focus, quiz: step.quiz,
    position: mode === "caged" ? (step.cagedFilter === "ALL" ? "" : step.cagedFilter)
      : mode === "3nps" && step.threeNpsPos ? String(step.threeNpsPos - 1) : "",
  };
}

export type LessonPick = { string: number; fret: number; stepKey?: string };
export function gradeLessonPick(stepKey: string, quiz: LessonQuiz | undefined, pick: LessonPick | undefined, tuning: number[]) {
  if (!quiz || !pick || pick.stepKey !== stepKey) return "idle";
  return checkLessonQuiz(quiz, pick.string, pick.fret, tuning) ? "pass" : "miss";
}

/** Give narrow screens at least one reachable answer without exposing it.
 * A correct hit anywhere still counts unless the authored quiz narrows it. */
export function lessonQuizWindow(quiz: LessonQuiz | undefined, tuning: number[], preferred?: number[]) {
  if (!quiz) return preferred;
  const points = tuning.flatMap((_, string) => Array.from({ length: MAX_FRET + 1 }, (_, fret) =>
    checkLessonQuiz(quiz, string, fret, tuning) ? fret : -1).filter(fret => fret >= 0));
  const view = preferred?.length ? preferred : [0, 5];
  if (!points.length || points.some(fret => fret >= Math.min(...view) && fret <= Math.max(...view))) return preferred;
  const anchor = [...points].sort((a, b) => Math.abs(a - view[0]) - Math.abs(b - view[0]))[0];
  const start = Math.max(0, Math.min(MAX_FRET - 5, Math.floor(anchor / 6) * 6));
  return [start, start + 5];
}
