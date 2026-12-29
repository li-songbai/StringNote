/**
 * P1-5 Batch 4 · Theory & Drill feature domain barrel.
 *
 * Separates quiz/question generation, grading, drill progress aggregation,
 * and course-switch async guards from React view components.
 */

export {
  applyEarQuizOutcome,
  createTheoryTaskGate,
  EAR_WARMUP_STAGES,
  generateEarQuizQuestion,
  gradeEarFretPick,
  gradeEarOption,
  gradeEarSlotSubmission,
  summarizeDrillProgress,
  type DrillPartProgressSummary,
  type DrillProgressOverview,
  type EarGradeOutcome,
  type TheoryTaskGate,
} from "@/services/theory-session";
export * from "@/theory-lessons";
export * from "@/ear-trainer";
export * from "@/theory-drill";
export * from "@/theory-drill-log";
export * from "@/drill-progress-store";
export * from "./drill-model";
export * from "./drill-playback";
export * from "./use-drill-playback";
export * from "./use-drill-export";
export * from "./use-drill-workout";
export * from "./use-theory-audition";
