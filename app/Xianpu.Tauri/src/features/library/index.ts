/**
 * P1-5 Batch 1 · Library & Shell feature domain barrel.
 *
 * Groups library catalog queries, maintenance/backup operations, item actions,
 * and workspace shell navigation/shortcut hooks while keeping existing `@/hooks/*`
 * exports as transitional facades.
 */

export { useLibraryCatalog, type UseLibraryCatalogOptions } from "./use-library-catalog";
export { useLibraryMaintenance, type UseLibraryMaintenanceOptions } from "./use-library-maintenance";
export { useLibraryActions, type UseLibraryActionsOptions } from "./use-library-actions";
export { useWorkspaceNavigation } from "@/hooks/use-workspace-navigation";
export { useWorkspaceShortcuts } from "@/hooks/use-workspace-shortcuts";
export { createScoreActivation, type ActivationReason, type ScoreActivation } from "@/services/score-activation";
export * from "@/services/workspace-controller";
export {
  formatLegacyMigrationSummary,
  lyricStructureEditFeedback,
  quickMoveLibraryDialogCategory,
  resolveWorkspaceVisibility,
  submitLibraryDialogEdit,
  type LibraryDialogEditPorts,
  type WorkspaceVisibility,
  type WorkspaceVisibilityInput,
} from "./workspace-actions";
