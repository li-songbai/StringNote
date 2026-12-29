/**
 * P1-5 Batch 2 + A5 · Compose feature domain barrel.
 *
 * Groups lyric/chord/tab editing, chord voicing lookup, draft protection,
 * and shared static/screen score layout rules (reused by Practice, PNG, and PDF).
 */

export { useComposeVoicings, type UseComposeVoicingsOptions } from "./use-compose-voicings";
export { useScoreLayout } from "@/hooks/use-score-layout";
export { useComposePreview } from "@/hooks/use-compose-preview";
export { useWorkspaceDrafts } from "@/hooks/use-workspace-drafts";
export { useScoreIo } from "@/hooks/use-score-io";
export { createScoreEdits, type MutateScore } from "@/services/score-edits";
export { buildExportTarget, createScoreExport, sanitizeExportFilename } from "@/services/score-export";
export { createScoreImport, type ImportPipelineOutcome } from "@/services/score-import";
export * from "./paper-editor-model";
export * from "./use-paper-lyric-draft";
export * from "./use-paper-chord-actions";
export * from "./tab-editor-model";
export * from "./use-tab-editor-preview";
export * from "./use-tab-editor-actions";
