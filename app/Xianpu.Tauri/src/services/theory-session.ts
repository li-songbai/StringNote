/**
 * Pure, React-free and WebView-free Theory & Drill session, progress, and quiz engine.
 *
 * Separates question generation, grading, drill progress aggregation, and
 * monotonic async-task invalidation from React views (`theory-drill.tsx`,
 * `theory-studio.tsx`, `ear-trainer.tsx`, `theory-lessons.tsx`).
 */

import {
  buildEarQuestion,
  buildLibraryClipQuestion,
  matchesProgression,
  recordEarAnswer,
  type EarDifficulty,
  type EarQuestion,
  type EarStage,
  type EarStatsState,
  type LibraryBlindClip,
} from "../ear-trainer";
import { drillPresets, isLickPreset } from "../theory-drill";
import type { DrillRecord } from "../theory-drill-log";
import type { LegacyDrillLog } from "../legacy-drill-log";

export type DrillPreset = (typeof drillPresets)[number];

export interface DrillPartProgressSummary {
  group: string;
  drills: DrillPreset[];
  licks: DrillPreset[];
  doneDrills: number;
  lickDone: boolean;
  completed: boolean;
  nextUnpracticed?: DrillPreset;
}

export interface DrillProgressOverview {
  bestBpms: Record<string, number>;
  practicedIds: Set<string>;
  partMetaByGroup: Map<string, DrillPartProgressSummary>;
}

/**
 * Pure progress aggregator compatible with both current drill session records
 * and imported legacy drill logs (`legacy.bests` / `legacy.speeds`).
 */
export function summarizeDrillProgress(
  records: readonly DrillRecord[],
  legacy: LegacyDrillLog | null | undefined,
  presets: readonly DrillPreset[],
): DrillProgressOverview {
  const bestBpms: Record<string, number> = {};
  const practicedIds = new Set<string>();

  for (const item of legacy?.bests ?? []) {
    bestBpms[item.presetId] = Math.max(bestBpms[item.presetId] ?? 0, item.bpm);
    practicedIds.add(item.presetId.toLowerCase());
  }
  for (const item of legacy?.speeds ?? []) {
    bestBpms[item.presetId] = Math.max(bestBpms[item.presetId] ?? 0, item.bpm);
    practicedIds.add(item.presetId.toLowerCase());
  }
  for (const item of records) {
    bestBpms[item.presetId] = Math.max(bestBpms[item.presetId] ?? 0, item.bpm);
    practicedIds.add(item.presetId.toLowerCase());
  }

  const groups = [...new Set(presets.map((entry) => entry.group))];
  const partMetaByGroup = new Map<string, DrillPartProgressSummary>();
  for (const group of groups) {
    const items = presets.filter((entry) => entry.group === group);
    const drills = items.filter((entry) => !isLickPreset(entry));
    const licks = items.filter((entry) => isLickPreset(entry));
    const doneDrills = drills.filter((entry) => practicedIds.has(entry.id.toLowerCase())).length;
    const lickDone = licks.length > 0 && licks.every((entry) => practicedIds.has(entry.id.toLowerCase()));
    const nextUnpracticed = drills.find((entry) => !practicedIds.has(entry.id.toLowerCase()));
    partMetaByGroup.set(group, {
      group,
      drills,
      licks,
      doneDrills,
      lickDone,
      completed: doneDrills === drills.length && lickDone,
      nextUnpracticed,
    });
  }

  return { bestBpms, practicedIds, partMetaByGroup };
}

export const EAR_WARMUP_STAGES: readonly EarStage[] = [
  "key_find",
  "degree",
  "interval",
  "chord_color",
  "non_diatonic",
  "progression",
];

export interface EarGradeOutcome {
  correct: boolean;
  pickedId: string;
}

export function generateEarQuizQuestion(params: {
  stage: EarStage;
  root: number;
  minor: boolean;
  difficulty: EarDifficulty;
  libraryClips?: readonly LibraryBlindClip[] | null;
  rng?: () => number;
}): EarQuestion {
  const { stage, root, minor, difficulty, libraryClips, rng = Math.random } = params;
  if (stage === "progression" && libraryClips && libraryClips.length > 0) {
    const idx = Math.min(libraryClips.length - 1, Math.floor(rng() * libraryClips.length));
    return buildLibraryClipQuestion(libraryClips[idx]);
  }
  return buildEarQuestion(stage, root, minor, difficulty);
}

export function gradeEarOption(question: EarQuestion, optionId: string): EarGradeOutcome {
  return {
    correct: optionId === question.answerId,
    pickedId: optionId,
  };
}

export function gradeEarSlotSubmission(
  question: EarQuestion,
  slotPicks: readonly string[],
): EarGradeOutcome | null {
  if (!question.progressionBars?.length) return null;
  const correct = matchesProgression(question.progressionBars, [...slotPicks]);
  return {
    correct,
    pickedId: correct ? question.answerId : "slot-wrong",
  };
}

export function gradeEarFretPick(
  question: EarQuestion,
  pitchClass: number,
): EarGradeOutcome | null {
  if (question.stage !== "degree" || question.targetPitchClass === undefined) return null;
  const correct = pitchClass === question.targetPitchClass;
  return {
    correct,
    pickedId: correct ? question.answerId : `fret:${pitchClass}`,
  };
}

export function applyEarQuizOutcome(
  stats: EarStatsState,
  question: EarQuestion,
  outcome: EarGradeOutcome,
): EarStatsState {
  return recordEarAnswer(stats, question.stage, outcome.correct);
}

/**
 * Monotonic async-task gate for course / lesson / quiz switches.
 * Switching course or stage bumps the generation so any stale async result
 * (chord shape lookup, chord identification, library clip load, sample load)
 * is cleanly discarded and never mutates the newly active lesson or question.
 */
export function createTheoryTaskGate() {
  let generation = 0;
  return {
    get generation() {
      return generation;
    },
    invalidate(): number {
      generation += 1;
      return generation;
    },
    async run<T>(task: () => Promise<T>): Promise<{ stale: true } | { stale: false; ok: true; value: T } | { stale: false; ok: false; error: unknown }> {
      const token = ++generation;
      try {
        const value = await task();
        if (token !== generation) return { stale: true };
        return { stale: false, ok: true, value };
      } catch (error) {
        if (token !== generation) return { stale: true };
        return { stale: false, ok: false, error };
      }
    },
    isCurrent(token: number): boolean {
      return token === generation;
    },
  };
}

export type TheoryTaskGate = ReturnType<typeof createTheoryTaskGate>;
