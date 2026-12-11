import rawLessons from "./theory-lessons.json";
import { pitchClass, scales, type ScaleId } from "./theory";

export type LessonTier = "beginner" | "intermediate" | "advanced" | "master";

export type LessonCompare = {
  label: string;
  hint: string;
  chord?: string;
  root?: number;
  scale?: string;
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
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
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
